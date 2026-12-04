/**
 * 敌人 AI 状态机：PATROL / ALERT / ENGAGE / SEARCH / RETREAT 转移规则。
 *
 * 关键设计约束（见 DESIGN.md §5.4 与 §14.1）：
 *  - 开局公平性：PATROL 状态下的敌人不会直接开火，发现玩家后先转 ALERT（就近占掩体）；
 *  - 撤退防死锁：HP 低于兵种阈值且存在安全格时转 RETREAT；若无安全退路则死战（ENGAGE）；
 *  - 丢失目标超时：ALERT 超时或到达最后已知位置转 SEARCH，SEARCH 超时回 PATROL。
 *
 * 本文件不依赖 DOM。
 */

import { AI_STATE, CFG } from '../../config.js';
import { chebyshev } from '../grid.js';

/** 计算单位的实际撤退血量阈值（精英更顽强） */
export function retreatThreshold(unit) {
  const base = unit.ai?.retreatAt ?? 0.3;
  return unit.elite ? Math.max(0.1, base - 0.1) : base;
}

/** 单位是否达到撤退条件（未考虑是否存在安全格） */
export function wantsRetreat(unit, percept, alarm) {
  const hpRatio = unit.hp / Math.max(1, unit.maxHp);
  if (hpRatio > retreatThreshold(unit)) return false;
  return percept.visible.length > 0 || Boolean(alarm?.raised);
}

/**
 * 推进单个敌人的 AI 状态机。
 *
 * 直接更新 unit.ai.state / unit.ai.stateTurns；发生状态切换时返回 aiState 事件。
 *
 * @param {object} ctx { battle }
 * @param {object} unit
 * @param {{ visible: Array<object>, closest: object|null, closestDist: number }} percept
 * @param {{ hasSafeRetreat?: boolean }} [opts]
 * @returns {{ state: string, changed: boolean, event: object|null }}
 */
export function nextState(ctx, unit, percept, { hasSafeRetreat = true } = {}) {
  const b = ctx.battle;
  const ai = unit.ai;
  const cur = ai.state;
  const seesPlayer = percept.visible.length > 0;
  const alarm = b.alarm;
  const lowHp = wantsRetreat(unit, percept, alarm);

  let next = cur;

  switch (cur) {
    case AI_STATE.PATROL: {
      // 巡逻中发现玩家或收到警戒 → 先进入 ALERT（本回合不开火，保证开局公平）
      if (seesPlayer || alarm.raised) {
        next = AI_STATE.ALERT;
      }
      break;
    }

    case AI_STATE.ALERT: {
      if (lowHp && hasSafeRetreat) {
        next = AI_STATE.RETREAT;
      } else if (seesPlayer) {
        next = AI_STATE.ENGAGE;
      } else {
        const lastKnown = ai.lastSeen ?? alarm.lastKnown;
        const reached = lastKnown ? chebyshev(unit, lastKnown) <= 1 : true;
        if (reached || ai.stateTurns >= CFG.AI.ALERT_TIMEOUT) {
          next = AI_STATE.SEARCH;
        }
      }
      break;
    }

    case AI_STATE.ENGAGE: {
      if (lowHp && hasSafeRetreat) {
        next = AI_STATE.RETREAT;
      } else if (!seesPlayer) {
        next = AI_STATE.SEARCH;
      }
      break;
    }

    case AI_STATE.RETREAT: {
      if (!hasSafeRetreat) {
        // 被包围无安全格 → 死战
        next = seesPlayer ? AI_STATE.ENGAGE : AI_STATE.ALERT;
      } else if (!lowHp) {
        next = seesPlayer ? AI_STATE.ENGAGE : AI_STATE.ALERT;
      } else if (!seesPlayer && percept.closestDist >= 4 && ai.stateTurns >= 1) {
        // 已拉脱脱离视线 → 重新进入警戒定位
        next = AI_STATE.ALERT;
      }
      break;
    }

    case AI_STATE.SEARCH: {
      if (lowHp && hasSafeRetreat && seesPlayer) {
        next = AI_STATE.RETREAT;
      } else if (seesPlayer) {
        next = AI_STATE.ENGAGE;
      } else if (ai.stateTurns >= CFG.AI.SEARCH_TURNS) {
        next = AI_STATE.PATROL;
      }
      break;
    }

    default:
      next = AI_STATE.PATROL;
      break;
  }

  if (next !== cur) {
    ai.state = next;
    ai.stateTurns = 0;
    return {
      state: next,
      changed: true,
      event: { t: 'aiState', unitId: unit.id, from: cur, to: next },
    };
  }

  ai.stateTurns += 1;
  return { state: cur, changed: false, event: null };
}
