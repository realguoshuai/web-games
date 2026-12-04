/**
 * 掩体判定。
 *
 * 模型（XCOM 式方向掩体，而不是"站在掩体格上就减伤"）：
 *  - 掩体是**地形格**（沙袋 → 半掩体；高墙 / 重型货箱 → 全掩体）；
 *  - 单位站在掩体**旁边**才享受掩体，且只在掩体**朝向攻击者的那一侧**生效；
 *  - 攻击者绕到侧面 → 掩体失效（侧袭），不仅命中率不吃亏，暴击率还更高。
 *
 * 朝向判定用整数运算，避免浮点误差：
 *   掩体在目标的正东（dx=+1）时，攻击者必须位于目标的"东侧 45° 锥"内，
 *   即 vx > 0 且 |vx| >= |vy|。
 *
 * 本文件不依赖 DOM。
 */

import { COVER, COVER_RANK } from '../config.js';
import { DIRS4, idx, inBounds, coverOfTile } from './grid.js';

/**
 * 某格四邻提供的掩体等级。
 * @returns {{N:string,E:string,S:string,W:string}} 等级为 'none'|'half'|'full'
 */
export function coverAround(env, cell) {
  const { w, h, tiles } = env;
  const out = { N: COVER.NONE, E: COVER.NONE, S: COVER.NONE, W: COVER.NONE };
  for (const d of DIRS4) {
    const nx = cell.x + d.x;
    const ny = cell.y + d.y;
    if (!inBounds(nx, ny, w, h)) continue;
    out[d.name] = coverOfTile(tiles, idx(nx, ny, w));
  }
  return out;
}

/** 该格是否贴着任何掩体（不论朝向） */
export function hasAnyCover(env, cell) {
  const around = coverAround(env, cell);
  return Object.values(around).some((lv) => lv !== COVER.NONE);
}

/**
 * 攻击者相对目标的方向，是否落在"掩体方向 d 的 45° 锥"内。
 * @param {{x:number,y:number}} target
 * @param {{x:number,y:number}} attacker
 * @param {{x:number,y:number}} d 单位方向向量（正交）
 */
function directionApplies(target, attacker, d) {
  const vx = attacker.x - target.x;
  const vy = attacker.y - target.y;
  if (d.x !== 0) {
    return Math.sign(vx) === d.x && Math.abs(vx) >= Math.abs(vy);
  }
  return Math.sign(vy) === d.y && Math.abs(vy) >= Math.abs(vx);
}

/**
 * 目标相对攻击者享有的掩体等级。
 * @returns {'none'|'half'|'full'}
 */
export function coverAgainst(env, target, attacker) {
  const around = coverAround(env, target);
  let best = COVER.NONE;
  for (const d of DIRS4) {
    const level = around[d.name];
    if (level === COVER.NONE) continue;
    if (!directionApplies(target, attacker, d)) continue;
    if (COVER_RANK[level] > COVER_RANK[best]) best = level;
  }
  return best;
}

/**
 * 是否被侧袭：目标贴着掩体，但相对这名攻击者没有任何掩体生效。
 * （贴墙绕后是战术核心，AI 与玩家都靠它拿暴击）
 */
export function isFlanked(env, target, attacker) {
  return hasAnyCover(env, target) && coverAgainst(env, target, attacker) === COVER.NONE;
}

/** 掩体等级 → 0..1 的分数（none 0 / half 0.5 / full 1） */
export function coverScore(level) {
  return COVER_RANK[level] / 2;
}

/**
 * 某格对一组威胁方向的综合掩体质量（AI 选位用）。
 * @param {object} env
 * @param {{x:number,y:number}} cell
 * @param {Array<{x:number,y:number}>} threats 已知威胁位置（玩家单位 / lastKnown）
 * @returns {number} 0..1，越大越好；没有威胁时返回 0（AI 另有目标推进项）
 */
export function coverQuality(env, cell, threats) {
  if (!threats || threats.length === 0) return 0;
  let sum = 0;
  for (const t of threats) {
    sum += coverScore(coverAgainst(env, cell, t));
  }
  return sum / threats.length;
}

/**
 * 掩体对命中率的修正（百分点，扣减）。
 * 烟雾等额外掩体由 combat 层叠加（取较强者，不叠加超过 full）。
 */
export function coverHitPenalty(level, coverMod) {
  return coverMod[level] ?? 0;
}
