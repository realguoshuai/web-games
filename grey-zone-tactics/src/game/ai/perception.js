/**
 * 敌人 AI 感知层：单兵视野感知、队内共享警戒、集火目标选择。
 *
 * 职责：
 *  - 单兵只通过 vision 半径 + LOS 感知玩家，不作弊读全图；
 *  - 一旦有任意敌人看见玩家，更新 battle.alarm 共享最后已知位置；
 *  - 汇总全队可见玩家并选出本回合集火目标（battle.focusTargetId）。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, TEAM } from '../../config.js';
import { chebyshev } from '../grid.js';
import { canSee } from '../vision.js';
import { hasStatus } from '../units.js';

/** 存活玩家列表（按 id 稳定排序） */
export function alivePlayers(battle) {
  return battle.units
    .filter((u) => u.alive && u.team === TEAM.PLAYER)
    .sort((a, b) => a.id - b.id);
}

/** 存活敌人列表（按 id 稳定排序） */
export function aliveEnemies(battle) {
  return battle.units
    .filter((u) => u.alive && u.team === TEAM.ENEMY)
    .sort((a, b) => a.id - b.id);
}

/**
 * 单兵感知：找出视野内且有视线的存活玩家，并更新个体 lastSeen 记忆。
 *
 * @param {object} ctx { battle, env, los }
 * @param {object} unit 敌方单位
 * @returns {{ visible: Array<object>, closest: object|null, closestDist: number }}
 */
export function perceive(ctx, unit) {
  const players = alivePlayers(ctx.battle);
  const visible = [];
  let closest = null;
  let closestDist = Infinity;

  for (const p of players) {
    if (!canSee(ctx.env, unit, p, unit.vision, ctx.los)) continue;
    visible.push(p);
    const d = chebyshev(unit, p);
    if (d < closestDist || (d === closestDist && closest && p.id < closest.id)) {
      closest = p;
      closestDist = d;
    }
  }

  if (closest && unit.ai) {
    unit.ai.lastSeen = { x: closest.x, y: closest.y, turn: ctx.battle.turn };
  }

  return { visible, closest, closestDist };
}

/**
 * 至少被一名存活敌人看见的玩家集合（按 id 稳定排序）。
 *
 * @param {object} ctx { battle, env, los }
 * @returns {Array<object>}
 */
export function visiblePlayers(ctx) {
  const enemies = aliveEnemies(ctx.battle);
  const players = alivePlayers(ctx.battle);
  const seen = [];

  for (const p of players) {
    const spotted = enemies.some((e) => canSee(ctx.env, e, p, e.vision, ctx.los));
    if (spotted) seen.push(p);
  }
  return seen;
}

/**
 * 更新敌方共享警戒（battle.alarm）。
 *
 * - 若有敌人看见玩家：拉响/刷新警戒，记录最近被发现玩家的位置为 lastKnown；
 * - 若长时间无人看见玩家（超过 ALERT_TIMEOUT + SEARCH_TURNS）：自然解除警戒。
 *
 * @param {object} ctx { battle, env, los }
 * @returns {{ events: Array<object>, squad: Array<object> }}
 */
export function updateSharedAlarm(ctx) {
  const b = ctx.battle;
  const enemies = aliveEnemies(b);
  const players = alivePlayers(b);
  const events = [];

  const seenSet = new Set();
  let bestSpotter = null;
  let bestPlayer = null;
  let bestDist = Infinity;

  for (const e of enemies) {
    for (const p of players) {
      if (!canSee(ctx.env, e, p, e.vision, ctx.los)) continue;
      seenSet.add(p.id);
      const d = chebyshev(e, p);
      if (d < bestDist || (d === bestDist && bestPlayer && p.id < bestPlayer.id)) {
        bestDist = d;
        bestSpotter = e;
        bestPlayer = p;
      }
    }
  }

  const squad = players.filter((p) => seenSet.has(p.id));

  if (bestPlayer && bestSpotter) {
    const prev = b.alarm;
    const nextLastKnown = { x: bestPlayer.x, y: bestPlayer.y, turn: b.turn };
    const changed =
      !prev.raised ||
      !prev.lastKnown ||
      prev.lastKnown.x !== nextLastKnown.x ||
      prev.lastKnown.y !== nextLastKnown.y;

    b.alarm = { raised: true, turn: b.turn, lastKnown: nextLastKnown };
    if (changed) {
      events.push({
        t: 'alarm',
        unitId: bestSpotter.id,
        lastKnown: { ...nextLastKnown },
      });
    }
  } else if (b.alarm.raised) {
    const staleAfter = CFG.AI.ALERT_TIMEOUT + CFG.AI.SEARCH_TURNS;
    if (b.turn - b.alarm.turn > staleAfter) {
      b.alarm = { raised: false, turn: b.alarm.turn, lastKnown: null };
    }
  }

  return { events, squad };
}

/**
 * 选定本回合敌方集火目标，并写入 battle.focusTargetId。
 *
 * 偏好：残血（低 HP / 低 HP 比例）> 已被标记 > 距离敌群近。
 *
 * @param {object} ctx { battle }
 * @param {Array<object>} squad 可见玩家集合
 * @returns {number|null}
 */
export function pickFocusTarget(ctx, squad) {
  const b = ctx.battle;
  if (!squad || squad.length === 0) {
    b.focusTargetId = null;
    return null;
  }

  const enemies = aliveEnemies(b);
  let bestId = null;
  let bestScore = -Infinity;

  for (const p of squad) {
    const hpRatio = p.hp / Math.max(1, p.maxHp);
    const lowHpBonus = (1 - hpRatio) * 10;
    const killableBonus = p.hp <= 5 ? 6 : 0;
    const markedBonus = hasStatus(p, 'marked') ? 3 : 0;

    // 距离敌阵越近越容易被集火
    let avgDist = 0;
    if (enemies.length > 0) {
      for (const e of enemies) avgDist += chebyshev(e, p);
      avgDist /= enemies.length;
    }
    const distBonus = Math.max(0, 10 - avgDist) * 0.6;

    // 绝对 HP 越低分越高（优先收割残血）
    const score = lowHpBonus + killableBonus + markedBonus + distBonus - p.hp * 0.5;
    if (score > bestScore || (score === bestScore && (bestId === null || p.id < bestId))) {
      bestScore = score;
      bestId = p.id;
    }
  }

  b.focusTargetId = bestId;
  return bestId;
}
