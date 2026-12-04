/**
 * 敌人 AI 候选动作生成与效用评分。
 *
 * 核心原则：
 *  - 所有权重来自 CFG.AI.WEIGHTS；
 *  - 复用 nav.reachable / los / coverQuality / computeHit，不重复造轮子；
 *  - 候选取上限 CFG.AI.MAX_CANDIDATES（480），性能可控；
 *  - 稳定打破平手（按分数 → 移动代价 → 格子下标 → 动作序），保证 100% 确定性。
 *
 * 本文件不依赖 DOM。
 */

import { AI_STATE, CFG, OBJECTIVE } from '../../config.js';
import { chebyshev, idx, cellOf } from '../grid.js';
import { coverQuality } from '../cover.js';
import { computeHit } from '../combat.js';
import { getWeapon, expectedDamage } from '../weapons.js';
import { getSkill } from '../skills.js';
import { hasStatus } from '../units.js';
import { alivePlayers } from './perception.js';

/**
 * 计算某格暴露在指定玩家火力下的期望承伤（越大越危险）。
 *
 * @param {object} ctx { battle, env, los }
 * @param {{x:number,y:number}} cell
 * @param {Array<object>} threatUnits 视为威胁的玩家单位
 * @param {object} unit 被评估的敌方单位（用于护甲/状态读取）
 * @returns {number} 期望承伤分（大致 0..3+）
 */
export function exposure(ctx, cell, threatUnits, unit) {
  if (!threatUnits || threatUnits.length === 0) return 0;
  const dummyTarget = {
    ...unit,
    x: cell.x,
    y: cell.y,
  };
  let total = 0;
  for (const p of threatUnits) {
    if (!p.alive) continue;
    const info = computeHit(ctx, p, dummyTarget, { moved: false });
    if (!info.ok) continue;
    const w = getWeapon(p.weaponId);
    const rawDmg = Math.max(CFG.COMBAT.MIN_DAMAGE, expectedDamage(w, p.dmgBonus ?? 0) - unit.armor);
    total += (info.chance / 100) * rawDmg;
  }
  // 归一化到与 coverQuality / dmg 同量级（每 4 点期望承伤 ≈ 1.0）
  return total / 4;
}

/**
 * 兵种偏好距离得分（0..1，落在 prefRange 内为 1，偏离线性衰减）。
 */
export function rangePreferenceScore(unit, dist) {
  const [lo, hi] = unit.ai?.prefRange ?? [2, 5];
  if (dist >= lo && dist <= hi) return 1;
  const delta = dist < lo ? lo - dist : dist - hi;
  return Math.max(0, 1 - delta * 0.25);
}

/** 计算位置到一组点中的最近切比雪夫距离 */
function minDistTo(cell, points) {
  if (!points || points.length === 0) return 0;
  let best = Infinity;
  for (const p of points) {
    const d = chebyshev(cell, p);
    if (d < best) best = d;
  }
  return best === Infinity ? 0 : best;
}

/**
 * 判定可达格中是否存在比当前更安全的撤退格。
 * 被包围找不到安全格时返回 false，驱动状态机切回 ENGAGE 死战。
 *
 * @param {object} ctx
 * @param {object} unit
 * @param {Map<number, {cost:number, prev:number}>} stoppable 可停留格
 * @param {Array<object>} threats 已知威胁玩家
 * @returns {boolean}
 */
export function hasSafeRetreatCell(ctx, unit, stoppable, threats) {
  if (!threats || threats.length === 0) return false;
  const w = ctx.battle.w;
  const curDist = minDistTo(unit, threats);
  const curExp = exposure(ctx, unit, threats, unit);
  const curCover = coverQuality(ctx.env, unit, threats);

  for (const cellIdx of stoppable.keys()) {
    const cell = cellOf(cellIdx, w);
    if (cell.x === unit.x && cell.y === unit.y) continue;
    const d = minDistTo(cell, threats);
    const exp = exposure(ctx, cell, threats, unit);
    const cov = coverQuality(ctx.env, cell, threats);

    // 明显拉远且不更危险，或暴露度明显下降，或拉远且获得更好掩体
    if ((d > curDist && exp <= curExp + 0.05) || exp < curExp - 0.15 || (d >= curDist && cov > curCover && exp <= curExp)) {
      return true;
    }
  }
  return false;
}

/** 获取单位当前可用的攻击型技能（如重装兵的压制射击） */
function readyAttackSkills(unit, remainingAp) {
  const out = [];
  for (const s of unit.skills) {
    if (s.cd > 0) continue;
    const def = getSkill(s.id);
    if (!def || def.target !== 'enemy') continue;
    if (remainingAp < def.apCost) continue;
    out.push(def);
  }
  return out;
}

/** 确定本回合的目标点（供 OBJ 推进项计算） */
function objectivePoint(ctx, unit, state, percept) {
  const b = ctx.battle;
  const ai = unit.ai;

  if (state === AI_STATE.PATROL) {
    const pts = ai.patrol;
    if (!pts || pts.length === 0) return null;
    const cur = pts[ai.patrolIdx % pts.length];
    if (cur.x === unit.x && cur.y === unit.y && pts.length > 1) {
      return pts[(ai.patrolIdx + 1) % pts.length];
    }
    return cur;
  }

  if (state === AI_STATE.ALERT || state === AI_STATE.SEARCH) {
    if (ai.lastSeen) return ai.lastSeen;
    if (b.alarm.lastKnown) return b.alarm.lastKnown;
    if (b.objective === OBJECTIVE.EXTRACT && b.extraction?.length) {
      return b.extraction[0];
    }
    return null;
  }

  if (state === AI_STATE.ENGAGE) {
    if (percept.closest) return percept.closest;
    if (b.alarm.lastKnown) return b.alarm.lastKnown;
    if (b.objective === OBJECTIVE.EXTRACT && b.extraction?.length) {
      return b.extraction[0];
    }
  }

  return null;
}

/** 计算可达格（保证包含原地） */
export function computeEnemyReach(ctx, unit, budget) {
  const raw = ctx.nav.reachable(ctx.env, { x: unit.x, y: unit.y }, budget, {
    team: unit.team,
    ignoreId: unit.id,
  });
  const stoppable = ctx.nav.stoppable(raw);
  const selfIdx = idx(unit.x, unit.y, ctx.battle.w);
  if (!stoppable.has(selfIdx)) {
    stoppable.set(selfIdx, { cost: 0, prev: -1, stop: true });
  }
  return { raw, stoppable };
}

/**
 * 为单个敌人生成候选动作并选出效用最高的一项。
 *
 * @param {object} ctx { battle, env, nav, los, rng }
 * @param {object} unit
 * @param {string} state AI_STATE
 * @param {{ visible: Array<object>, closest: object|null, closestDist: number }} percept
 * @param {number|null} focusTargetId
 * @returns {object} 最佳动作（含 score 与分项 parts 供 debug 展示）
 */
export function bestAction(ctx, unit, state, percept, focusTargetId) {
  const b = ctx.battle;
  const W = CFG.AI.WEIGHTS;
  const weapon = getWeapon(unit.weaponId);

  const budget = state === AI_STATE.PATROL ? Math.min(unit.ap, CFG.AI.PATROL_MOVE_BUDGET) : unit.ap;
  const { raw, stoppable } = computeEnemyReach(ctx, unit, budget);

  // 已知威胁：优先用单兵看见的玩家；若未看见但拉响警戒，用警戒点做掩体参考
  const visible = percept.visible;
  const allPlayers = alivePlayers(b);
  const threatUnits =
    visible.length > 0
      ? visible
      : state === AI_STATE.RETREAT
        ? allPlayers
        : [];
  const threatPoints =
    threatUnits.length > 0
      ? threatUnits
      : b.alarm.lastKnown
        ? [b.alarm.lastKnown]
        : [];

  const objPt = objectivePoint(ctx, unit, state, percept);
  const curObjDist = objPt ? chebyshev(unit, objPt) : 0;
  const curThreatDist = threatUnits.length > 0 ? minDistTo(unit, threatUnits) : 0;

  // 单元格列表按索引排序，确保遍历与裁剪完全确定
  let cells = Array.from(stoppable.entries())
    .map(([cellIdx, node]) => ({ cellIdx, cell: cellOf(cellIdx, b.w), cost: node.cost }))
    .sort((a, bCell) => a.cellIdx - bCell.cellIdx);

  // 若可达格过多，先按"更接近目标 / 更安全"粗筛到 80 格以内
  if (cells.length > 80) {
    cells.sort((a, bCell) => {
      const da = objPt ? chebyshev(a.cell, objPt) : a.cost;
      const db = objPt ? chebyshev(bCell.cell, objPt) : bCell.cost;
      return da - db || a.cellIdx - bCell.cellIdx;
    });
    cells = cells.slice(0, 80);
  }

  // 允许开火的状态：只有 ENGAGE（以及 RETREAT 下无暴露的安全补枪）
  const canFire = state === AI_STATE.ENGAGE;
  const allowRetreatFire = state === AI_STATE.RETREAT;

  const candidates = [];

  for (const { cellIdx, cell, cost } of cells) {
    const cov = coverQuality(ctx.env, cell, threatPoints);
    const exp = exposure(ctx, cell, threatUnits, unit);
    const movePen = cost / Math.max(1, unit.maxAp);
    const moved = cost > 0 || unit.hasMovedThisTurn;

    // 目标推进分（正值表示更接近目标点）
    let objScore = 0;
    if (objPt) {
      const d = chebyshev(cell, objPt);
      if (state === AI_STATE.PATROL) {
        // 巡逻强导向：越靠近路点分越高，避免原地不动
        objScore = (curObjDist - d) * 1.5 - d * 0.1;
      } else if (state === AI_STATE.SEARCH) {
        // 搜索：向 lastKnown 靠拢并略作周边游走（确定性微扰）
        const jitter = ((cellIdx * 31 + b.turn * 17 + unit.id * 13) % 7) * 0.05;
        objScore = (curObjDist - d) * 0.8 + (cost > 0 ? 0.25 : 0) + jitter;
      } else {
        objScore = (curObjDist - d) * 0.7;
      }
    }

    // 撤退远离分
    let fleeScore = 0;
    if (state === AI_STATE.RETREAT && threatUnits.length > 0) {
      const d = minDistTo(cell, threatUnits);
      fleeScore = (d - curThreatDist) * 1.2 + Math.min(d, 8) * 0.25;
    }

    // 1. 纯机动候选（所有状态都允许）
    {
      const parts = {
        dmg: 0,
        kill: 0,
        focus: 0,
        flank: 0,
        cover: state === AI_STATE.PATROL ? 0 : W.COVER * cov,
        expose: state === AI_STATE.PATROL ? 0 : -W.EXPOSE * exp,
        range:
          state === AI_STATE.ENGAGE && threatUnits.length > 0
            ? W.RANGE * rangePreferenceScore(unit, minDistTo(cell, threatUnits)) * 0.4
            : 0,
        obj: W.OBJ * objScore,
        move: -W.MOVE * movePen,
        flee: W.FLEE * fleeScore,
      };
      const score = sumParts(parts);
      candidates.push({
        cellIdx,
        move: cell,
        moveCost: cost,
        act: 'none',
        skillId: null,
        targetId: null,
        score,
        parts,
      });
    }

    // 2. 攻击 / 技能候选
    if ((canFire || allowRetreatFire) && visible.length > 0) {
      const remainingAp = unit.ap - cost;
      const virtualAttacker = { ...unit, x: cell.x, y: cell.y, hasMovedThisTurn: moved };
      const skills = readyAttackSkills(unit, remainingAp);

      for (const target of visible) {
        if (candidates.length >= CFG.AI.MAX_CANDIDATES) break;

        // 普通射击
        if (remainingAp >= weapon.apCost) {
          const info = computeHit(ctx, virtualAttacker, target, { moved });
          if (info.ok) {
            const rawDmg = Math.max(
              CFG.COMBAT.MIN_DAMAGE,
              expectedDamage(weapon, unit.dmgBonus ?? 0) - target.armor,
            );
            const critFactor = 1 + (info.critChance / 100) * (CFG.COMBAT.CRIT_MULT - 1);
            const expDmg = (info.chance / 100) * rawDmg * critFactor;
            const killVal = expDmg >= target.hp ? 1 : target.hp <= rawDmg ? 0.65 * (info.chance / 100) : 0;
            const retreatFirePen = allowRetreatFire ? (exp > 0.2 ? -6 : -1.5) : 0;

            const parts = {
              dmg: W.DMG * expDmg,
              kill: W.KILL * killVal,
              focus: W.FOCUS * (target.id === focusTargetId ? 1 : 0),
              flank: W.FLANK * (info.flanked ? 1 : 0),
              cover: W.COVER * cov,
              expose: -W.EXPOSE * exp,
              range: W.RANGE * rangePreferenceScore(unit, info.dist),
              obj: W.OBJ * objScore * 0.25,
              move: -W.MOVE * movePen,
              flee: W.FLEE * fleeScore + retreatFirePen,
            };
            candidates.push({
              cellIdx,
              move: cell,
              moveCost: cost,
              act: 'attack',
              skillId: null,
              targetId: target.id,
              score: sumParts(parts),
              parts,
            });
          }
        }

        // 攻击类技能（如重装兵压制射击）
        for (const sk of skills) {
          if (candidates.length >= CFG.AI.MAX_CANDIDATES) break;
          const info = computeHit(ctx, virtualAttacker, target, {
            moved,
            accBonus: sk.accBonus ?? 0,
          });
          if (!info.ok) continue;

          const rawDmg = Math.max(
            CFG.COMBAT.MIN_DAMAGE,
            expectedDamage(weapon, (unit.dmgBonus ?? 0) + (sk.dmgBonus ?? 0)) - target.armor,
          );
          const expDmg = (info.chance / 100) * rawDmg;
          const killVal = expDmg >= target.hp ? 1 : 0;
          // 若施加控制状态且目标尚未中该状态，给战术加分
          const controlBonus =
            sk.applies && !hasStatus(target, sk.applies.status)
              ? (info.chance / 100) * 2.4
              : 0;
          const retreatFirePen = allowRetreatFire ? (exp > 0.2 ? -6 : -1.5) : 0;

          const parts = {
            dmg: W.DMG * expDmg + controlBonus,
            kill: W.KILL * killVal,
            focus: W.FOCUS * (target.id === focusTargetId ? 1 : 0),
            flank: W.FLANK * (info.flanked ? 1 : 0),
            cover: W.COVER * cov,
            expose: -W.EXPOSE * exp,
            range: W.RANGE * rangePreferenceScore(unit, info.dist),
            obj: W.OBJ * objScore * 0.25,
            move: -W.MOVE * movePen,
            flee: W.FLEE * fleeScore + retreatFirePen,
          };
          candidates.push({
            cellIdx,
            move: cell,
            moveCost: cost,
            act: 'skill',
            skillId: sk.id,
            targetId: target.id,
            score: sumParts(parts),
            parts,
          });
        }
      }
    }

    if (candidates.length >= CFG.AI.MAX_CANDIDATES) break;
  }

  // 稳定选优：分数降序 → 移动代价升序 → 格下标升序 → 动作序
  candidates.sort((a, bCand) => {
    if (Math.abs(bCand.score - a.score) > 1e-6) return bCand.score - a.score;
    if (a.moveCost !== bCand.moveCost) return a.moveCost - bCand.moveCost;
    if (a.cellIdx !== bCand.cellIdx) return a.cellIdx - bCand.cellIdx;
    return actOrder(a.act) - actOrder(bCand.act);
  });

  const best = candidates[0];
  return {
    ...best,
    reach: raw,
    candidateCount: candidates.length,
  };
}

function sumParts(parts) {
  return (
    parts.dmg +
    parts.kill +
    parts.focus +
    parts.flank +
    parts.cover +
    parts.expose +
    parts.range +
    parts.obj +
    parts.move +
    parts.flee
  );
}

function actOrder(act) {
  return act === 'attack' ? 0 : act === 'skill' ? 1 : 2;
}
