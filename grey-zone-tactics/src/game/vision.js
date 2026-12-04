/**
 * 视野与威胁范围。
 *
 * 三件事：
 *  1. 玩家视野（迷雾）：每个玩家单位在其视野半径内、且有视线的格子可见；
 *  2. 敌人感知：敌人能否看见某个玩家单位（半径 + 视线），供 AI 感知层使用；
 *  3. 敌方警戒范围（危险区）：敌人下回合"走得到 + 打得到"的格子并集，
 *     画成红色半透明 overlay，让玩家能判断"走这格会不会挨打"。
 *
 * 距离一律用切比雪夫距离（与八方向移动一致）。
 * 本文件不依赖 DOM。
 */

import { chebyshev, cellsInRange, isPassable } from './grid.js';

/**
 * 从某点出发、视野半径内且有视线的格子集合（含自身）。
 * @returns {Set<number>}
 */
export function visibleFrom(env, origin, radius, los) {
  const { w, h } = env;
  const out = new Set();
  for (const i of cellsInRange(w, h, origin.x, origin.y, radius, false)) {
    const cell = { x: i % w, y: Math.floor(i / w) };
    if (los.hasLOS(env, origin, cell)) out.add(i);
  }
  return out;
}

/**
 * 多个观察者视野的并集。
 * @param {Array<{x:number,y:number}>} origins
 * @returns {Uint8Array} 长度 w*h，1 = 可见
 */
export function computeVisible(env, origins, radius, los) {
  const flags = new Uint8Array(env.w * env.h);
  for (const origin of origins) {
    for (const i of visibleFrom(env, origin, radius, los)) flags[i] = 1;
  }
  return flags;
}

/**
 * 观察者能否看见目标（半径 + 视线）。
 */
export function canSee(env, observer, target, radius, los) {
  if (chebyshev(observer, target) > radius) return false;
  return los.hasLOS(env, observer, target);
}

/**
 * 敌方警戒范围：某单位在给定行动点预算内"移动可达格"能打到的所有格子。
 *
 * 计算方式：对每个可达格 c，把 c 当作射击位，取其射程内且与 c 有视线的格子。
 * 结果是"潜在威胁区"（保守上界：敌人未必真会走到那个位置）。
 * 不可通行的格子（墙、掩体）不计入 —— 那里站不了人，画出来只会干扰判断。
 *
 * 性能：可达格 ≤ ~80，射程内格 ≤ 144，视线结果全部走缓存；
 * 整个计算按"回合 / 单位位置"级别缓存，不随帧重算。
 *
 * @param {object} env
 * @param {{x:number,y:number}} origin 敌人当前位置
 * @param {object} p
 * @param {object} p.nav  createNav() 的返回值
 * @param {object} p.los  createLos() 的返回值
 * @param {number} p.range 武器射程（切比雪夫）
 * @param {number} p.budget 行动点预算（半格单位，通常取满 AP）
 * @param {string} p.team
 * @param {number} p.ignoreId
 * @returns {Set<number>}
 */
export function threatCells(env, origin, { nav, los, range, budget, team, ignoreId }) {
  const { w, h, tiles } = env;
  const out = new Set();
  // 只把"能停下来开火"的格子当射击位（路过格站不了人）
  const reach = nav.stoppable(nav.reachable(env, origin, budget, { team, ignoreId }));
  for (const cellIdx of reach.keys()) {
    const shooter = { x: cellIdx % w, y: Math.floor(cellIdx / w) };
    for (const t of cellsInRange(w, h, shooter.x, shooter.y, range, false)) {
      if (out.has(t)) continue;
      if (!isPassable(tiles, t)) continue; // 墙上站不了人
      const target = { x: t % w, y: Math.floor(t / w) };
      if (los.hasLOS(env, shooter, target)) out.add(t);
    }
  }
  // 自身所在格也算（原地开火）
  const self = origin.y * w + origin.x;
  if (isPassable(tiles, self) && los.hasLOS(env, origin, origin)) out.add(self);
  return out;
}
