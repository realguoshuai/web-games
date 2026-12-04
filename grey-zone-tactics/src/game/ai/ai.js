/**
 * 敌人回合总调度：逐敌人「感知 → 状态机 → 效用评分 → 执行 → 产事件」。
 *
 * 接入点：createEngine({ store, enemyRunner: runEnemyTurn })
 *
 * 约束：
 *  - 全部随机走 ctx.rng（由 commands.doEndTurn 同步进入/写回，保证可复现）；
 *  - 每次移动或击杀后立即刷新 occupancyVersion 与 env，防止后续敌人穿墙/重叠；
 *  - 记录最后一次 AI 决策的分项得分到 transient.lastAiDecision（供 debug 面板验收）。
 *
 * 本文件不依赖 DOM。
 */

import { AI_STATE, CFG, TEAM } from '../../config.js';
import { idx, makeEnv } from '../grid.js';
import { resolveAttack } from '../combat.js';
import { useSkill } from '../skills.js';
import { endSideTurn } from '../turn.js';
import {
  aliveEnemies,
  alivePlayers,
  perceive,
  updateSharedAlarm,
  visiblePlayers,
  pickFocusTarget,
} from './perception.js';
import { nextState, wantsRetreat } from './behaviors.js';
import { bestAction, computeEnemyReach, hasSafeRetreatCell } from './utility.js';

/** 烟雾格集合（与 commands.js 保持一致） */
function smokeCells(battle) {
  const set = new Set();
  if (!battle?.smoke) return set;
  for (const s of battle.smoke) {
    if (s.turns > 0) set.add(idx(s.x, s.y, battle.w));
  }
  return set;
}

/** 格式化分项得分摘要（供 debug.js 单行展示） */
function formatDecision(unit, state, decision) {
  const p = decision.parts;
  const actLabel =
    decision.act === 'attack'
      ? `射击#${decision.targetId}`
      : decision.act === 'skill'
        ? `技能(${decision.skillId})#${decision.targetId}`
        : '机动';
  const f = (n) => (n >= 0 ? `+${n.toFixed(1)}` : n.toFixed(1));
  return (
    `${unit.name}[${state}] → (${decision.move.x},${decision.move.y}) ${actLabel} ` +
    `总分 ${decision.score.toFixed(1)} ` +
    `(伤${f(p.dmg)} 杀${f(p.kill)} 集${f(p.focus)} 侧${f(p.flank)} 掩${f(p.cover)} 暴${f(p.expose)} 距${f(p.range)} 推${f(p.obj)} 撤${f(p.flee)})`
  );
}

/**
 * 执行完整敌方回合。
 *
 * @param {object} engineCtx commands.js 传入的引擎上下文 { store, nav, los, rng, battle, env }
 * @returns {Array<object>} GameEvent[]
 */
export function runEnemyTurn(engineCtx) {
  const { store, nav, los, rng } = engineCtx;
  const events = [];

  let currentEnv = null;
  function refreshEnv() {
    const b = store.get().battle;
    if (!b) {
      currentEnv = null;
      return;
    }
    const t = store.getTransient();
    currentEnv = makeEnv({
      w: b.w,
      h: b.h,
      tiles: b.tiles,
      units: b.units,
      tilesVersion: t.tilesVersion,
      occupancyVersion: t.occupancyVersion,
      losVersion: t.losVersion,
      extraBlockers: smokeCells(b),
    });
  }

  const aiCtx = {
    store,
    nav,
    los,
    rng,
    get battle() {
      return store.get().battle;
    },
    get env() {
      return currentEnv;
    },
  };

  refreshEnv();
  if (!aiCtx.battle) return events;

  // 1. 汇总共享警戒与集火目标
  store.mutate(() => {
    const alarmRes = updateSharedAlarm(aiCtx);
    events.push(...alarmRes.events);
    pickFocusTarget(aiCtx, alarmRes.squad);
  }, 'ai');

  // 2. 逐敌人行动（按 id 稳定排序）
  const enemyIds = aliveEnemies(aiCtx.battle).map((u) => u.id);

  for (const enemyId of enemyIds) {
    const b = aiCtx.battle;
    if (alivePlayers(b).length === 0) break;

    const unit = b.units.find((u) => u.id === enemyId);
    if (!unit || !unit.alive || unit.ap <= 0) continue;

    refreshEnv();

    let decision = null;
    let stateAfter = unit.ai.state;
    let movedOrKilled = false;

    store.mutate((s) => {
      const u = s.battle.units.find((x) => x.id === enemyId);
      if (!u || !u.alive) return;

      // a. 单兵感知
      const percept = perceive(aiCtx, u);

      // b. 若达到撤退血量，先检查是否存在安全退路（无退路则死战）
      let hasSafeRetreat = true;
      if (wantsRetreat(u, percept, s.battle.alarm)) {
        const { stoppable } = computeEnemyReach(aiCtx, u, u.ap);
        const threats = percept.visible.length > 0 ? percept.visible : alivePlayers(s.battle);
        hasSafeRetreat = hasSafeRetreatCell(aiCtx, u, stoppable, threats);
      }

      // c. 状态机转移
      const trans = nextState(aiCtx, u, percept, { hasSafeRetreat });
      stateAfter = trans.state;
      if (trans.event) events.push(trans.event);

      // d. 效用评分选出最优动作
      decision = bestAction(aiCtx, u, stateAfter, percept, s.battle.focusTargetId);

      // e. 执行移动
      if (decision.move.x !== u.x || decision.move.y !== u.y) {
        const path = nav.pathFromReach(aiCtx.env, decision.reach, { x: u.x, y: u.y }, decision.move);
        if (path && path.length > 1) {
          const from = { x: u.x, y: u.y };
          u.x = decision.move.x;
          u.y = decision.move.y;
          u.ap = Math.max(CFG.AP.MIN, u.ap - decision.moveCost);
          u.hasMovedThisTurn = true;
          events.push({
            t: 'move',
            unitId: u.id,
            from,
            to: { x: u.x, y: u.y },
            path,
            cost: decision.moveCost,
          });
          movedOrKilled = true;
          store.bumpVersion('occupancy');
          refreshEnv();
        }
      }

      // 巡逻抵达当前路点 → 推进到下一路点
      if (stateAfter === AI_STATE.PATROL && u.ai.patrol?.length > 1) {
        const wp = u.ai.patrol[u.ai.patrolIdx % u.ai.patrol.length];
        if (wp.x === u.x && wp.y === u.y) {
          u.ai.patrolIdx = (u.ai.patrolIdx + 1) % u.ai.patrol.length;
        }
      }

      // f. 执行攻击或技能
      if (decision.act === 'attack' && decision.targetId != null) {
        const target = s.battle.units.find((x) => x.id === decision.targetId && x.alive);
        if (target) {
          const res = resolveAttack(aiCtx, u, target);
          if (res.ok) {
            events.push(...res.events);
            s.run.stats.damageTaken += res.dmg;
            u.ai.targetId = target.id;
            if (res.killed) {
              movedOrKilled = true;
              store.bumpVersion('occupancy');
              refreshEnv();
            }
          }
        }
      } else if (decision.act === 'skill' && decision.skillId && decision.targetId != null) {
        const target = s.battle.units.find((x) => x.id === decision.targetId && x.alive);
        if (target) {
          const res = useSkill(aiCtx, u, decision.skillId, { unitId: target.id });
          if (res.ok) {
            events.push(...res.events);
            for (const ev of res.events) {
              if (ev.t === 'attack' && ev.hit) s.run.stats.damageTaken += ev.dmg;
              if (ev.t === 'death') {
                movedOrKilled = true;
                store.bumpVersion('occupancy');
                refreshEnv();
              }
            }
            u.ai.targetId = target.id;
          }
        }
      }

      // g. 若移动或击杀改变了战局，刷新共享警戒与集火目标，供后续敌人使用
      if (movedOrKilled) {
        const alarmRes = updateSharedAlarm(aiCtx);
        events.push(...alarmRes.events);
        pickFocusTarget(aiCtx, alarmRes.squad);
      }
    }, 'ai');

    if (decision) {
      store.setTransient(
        { lastAiDecision: formatDecision(unit, stateAfter, decision) },
        'ai',
      );
    }
  }

  // 3. 敌方回合结束事件
  events.push(...endSideTurn(aiCtx, TEAM.ENEMY));
  return events;
}
