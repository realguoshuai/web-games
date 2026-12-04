/**
 * 回合与行动点管理。
 *
 * 回合开始时（按阵营逐单位结算）顺序很重要，不能颠倒：
 *  1. 结算持续伤害（流血）与行动点惩罚（压制）—— 状态必须在本回合"生效一次"；
 *  2. 状态回合数 −1，归零的移除；
 *  3. 技能冷却 −1；
 *  4. 行动点回满（扣除压制惩罚），清除"本回合已移动"标记。
 *
 * 为什么先结算再递减：状态施加时 turns=1 表示"影响你的下一个回合"，
 * 若先递减就会在生效前被清掉。
 *
 * 胜负判定不在这里（见 level.checkOutcome），本文件只管回合内的单位状态。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, TEAM } from '../config.js';
import { statusMods } from './units.js';

/**
 * 结算某一方的回合开始。
 * @param {object} ctx { battle, rng }
 * @param {string} team
 * @returns {Array<object>} 事件
 */
export function beginSideTurn(ctx, team) {
  const events = [{ t: 'turnStart', team, turn: ctx.battle.turn }];

  for (const unit of ctx.battle.units) {
    if (!unit.alive || unit.team !== team) continue;

    /* 1. 持续伤害与行动点惩罚 */
    const mods = statusMods(unit);
    if (mods.dot > 0) {
      const before = unit.hp;
      unit.hp = Math.max(0, unit.hp - mods.dot);
      const killed = unit.hp === 0;
      events.push({
        t: 'dot',
        unitId: unit.id,
        dmg: mods.dot,
        hpBefore: before,
        hpAfter: unit.hp,
        killed,
      });
      if (killed) {
        unit.alive = false;
        events.push({ t: 'death', unitId: unit.id, by: null });
        continue; // 阵亡单位不再结算后面的内容
      }
    }

    /* 2. 状态回合数递减 */
    if (unit.statuses.length > 0) {
      const expired = [];
      for (const s of unit.statuses) {
        s.turns -= 1;
        if (s.turns <= 0) expired.push(s.id);
      }
      if (expired.length > 0) {
        unit.statuses = unit.statuses.filter((s) => s.turns > 0);
        for (const sid of expired) {
          events.push({ t: 'status', unitId: unit.id, statusId: sid, applied: false });
        }
      }
    }

    /* 3. 技能冷却 */
    for (const s of unit.skills) {
      if (s.cd > 0) s.cd -= 1;
    }

    /* 4. 行动点 */
    unit.ap = Math.max(CFG.AP.MIN, unit.maxAp - mods.apPenalty);
    unit.hasMovedThisTurn = false;
    events.push({ t: 'ap', unitId: unit.id, ap: unit.ap, delta: 0 });
  }

  return events;
}

/** 回合结束：目前只产事件（保留扩展位：例如"回合结束触发"的状态） */
export function endSideTurn(ctx, team) {
  return [{ t: 'turnEnd', team, turn: ctx.battle.turn }];
}

/**
 * 单位的行动点是否够某个开销。
 * @param {object} unit
 * @param {number} cost 半格单位
 */
export function hasAp(unit, cost) {
  return unit.ap >= cost;
}

/** 行动点 → 人类可读的 AP 文本（可能是 x.5） */
export function apText(units) {
  const ap = units / 2;
  return Number.isInteger(ap) ? String(ap) : ap.toFixed(1);
}

/** 某阵营是否还有单位能行动（AP > 0） */
export function sideHasActions(battle, team) {
  return battle.units.some((u) => u.alive && u.team === team && u.ap > 0);
}

/** 阵营的存活单位 */
export function aliveUnits(battle, team) {
  return battle.units.filter((u) => u.alive && u.team === team);
}

export function isPlayerTurn(battle) {
  return battle.phase === TEAM.PLAYER;
}
