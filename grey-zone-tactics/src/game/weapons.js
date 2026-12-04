/**
 * 武器数据表与命中修正。
 *
 * AP 一律用内部"半格"整数（1 AP = 2），表里注释标注人类可读的 AP 值。
 * 距离一律用切比雪夫距离。
 *
 * 本文件不依赖 DOM。
 */

import { CFG } from '../config.js';

/**
 * 字段说明：
 *  - minRange / maxRange ：射程（切比雪夫距离）
 *  - baseAcc             ：基础命中率（%）
 *  - dmgMin / dmgMax     ：伤害区间（闭区间整数）
 *  - apCost              ：开火消耗（半格单位）
 *  - critBonus           ：额外暴击率（%）
 *  - closeBonus          ：贴脸加成 { at, mod }，距离 ≤ at 时命中 +mod
 *  - near                ：过近惩罚 { below, mod }，距离 < below 时命中 +mod（负数）
 *  - far                 ：过远衰减 { above, perCell }，距离 > above 时每格 −perCell
 *  - movedPenalty        ：本回合移动过后的命中修正（负数）
 */
export const WEAPONS = Object.freeze({
  rifle: Object.freeze({
    id: 'rifle',
    name: '突击步枪',
    desc: '中距离全能，3~5 格最准',
    minRange: 1,
    maxRange: 7,
    baseAcc: 72,
    dmgMin: 3,
    dmgMax: 5,
    apCost: 4, // 2 AP
    critBonus: 0,
    closeBonus: null,
    near: null,
    far: { above: 5, perCell: 6 },
    movedPenalty: 0,
  }),
  shotgun: Object.freeze({
    id: 'shotgun',
    name: '霰弹枪',
    desc: '贴脸爆发，距离越远越散',
    minRange: 1,
    maxRange: 3,
    baseAcc: 88,
    dmgMin: 4,
    dmgMax: 6,
    apCost: 4, // 2 AP
    critBonus: 0,
    closeBonus: { at: 1, mod: 10 },
    near: null,
    far: { above: 2, perCell: 12 },
    movedPenalty: 0,
  }),
  sniper: Object.freeze({
    id: 'sniper',
    name: '狙击步枪',
    desc: '远距离高伤，贴脸失准，移动后需重新架枪',
    minRange: 3,
    maxRange: 10,
    baseAcc: 85,
    dmgMin: 5,
    dmgMax: 7,
    apCost: 6, // 3 AP
    critBonus: 10,
    closeBonus: null,
    near: { below: 3, mod: -40 },
    far: null,
    movedPenalty: -20,
  }),
});

export function getWeapon(id) {
  const w = WEAPONS[id];
  if (!w) throw new Error(`getWeapon: 未知武器 "${id}"`);
  return w;
}

/** 距离是否在射程内 */
export function inWeaponRange(weapon, dist) {
  return dist >= weapon.minRange && dist <= weapon.maxRange;
}

/**
 * 距离（与移动状态）带来的命中修正。
 * @param {object} weapon
 * @param {number} dist 切比雪夫距离
 * @param {{moved?:boolean}} [opts]
 * @returns {number} 百分点修正（可正可负）
 */
export function accuracyMod(weapon, dist, { moved = false } = {}) {
  let mod = 0;
  if (weapon.closeBonus && dist <= weapon.closeBonus.at) mod += weapon.closeBonus.mod;
  if (weapon.near && dist < weapon.near.below) mod += weapon.near.mod;
  if (weapon.far && dist > weapon.far.above) {
    mod -= (dist - weapon.far.above) * weapon.far.perCell;
  }
  if (moved && weapon.movedPenalty) mod += weapon.movedPenalty;
  return mod;
}

/** 期望伤害（AI 评分与 UI 预估用） */
export function expectedDamage(weapon, dmgBonus = 0) {
  return (weapon.dmgMin + weapon.dmgMax) / 2 + dmgBonus;
}

/** 暴击率（不含侧袭加成） */
export function baseCritChance(weapon) {
  return CFG.COMBAT.CRIT_BASE + weapon.critBonus;
}
