/**
 * 视线（Line of Sight）。
 *
 * 规则：
 *  1. 基础连线：从一格到另一格的 Bresenham 连线，途经格若"挡视线"
 *     （高墙 / 重型货箱 / 烟雾）→ 挡住。单位不挡视线。
 *  2. 探身（step-out）：单位可以探出到相邻的可通行格再开火 / 被射击。
 *     即 LOS(a,b) = 存在 p ∈ {a} ∪ 可通行四邻(a)、q ∈ {b} ∪ 可通行四邻(b)，
 *     使得 p→q 与 q→p 两条连线都不被挡。
 *     - 这样"贴着墙角"能打出去、也能被打到 → 掩体提供的是命中率惩罚而非无敌；
 *     - 而整排墙、封闭房间依然彻底挡住（没有任何相邻格能绕过去）；
 *     - 双向都要求通 → 视线严格对称（"你能打我我就能打你"）。
 *  3. 缓存：按 (小下标, 大下标) 对称压缩，按地形数组身份分区（WeakMap），
 *     地形版本 / 额外阻挡版本 / 阻挡集合身份变化都会让分区重建。
 *     12x12 最多 144*143/2 ≈ 10k 条，设上限防止无界增长。
 *
 * 复杂度：最坏 5×5 组候选 × 2 个方向；命中即返回，缓存后近似 O(1)。
 *
 * 本文件不依赖 DOM。
 */

import { CFG } from '../config.js';
import { DIRS4, idx, inBounds, isPassable, blocksLos } from './grid.js';

/**
 * 从 (ax,ay) 到 (bx,by) 的 Bresenham 中间格（不含两端）。
 * @returns {number[]}
 */
export function lineBetween(ax, ay, bx, by, w) {
  const out = [];
  const dx = Math.abs(bx - ax);
  const dy = Math.abs(by - ay);
  const sx = ax < bx ? 1 : -1;
  const sy = ay < by ? 1 : -1;
  let err = dx - dy;
  let x = ax;
  let y = ay;
  // 步数上限：防止异常输入导致死循环
  const guard = dx + dy + 2;
  for (let step = 0; step <= guard; step++) {
    if (x === bx && y === by) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
    if (x === bx && y === by) break;
    out.push(idx(x, y, w));
  }
  return out;
}

/**
 * 单向严格判定：从 a 看 b，中间格是否全部不挡（不做任何豁免）。
 */
function lineClearStrict(env, a, b) {
  const { w, tiles } = env;
  for (const i of lineBetween(a.x, a.y, b.x, b.y, w)) {
    if (env.extraBlockers?.has(i)) return false;
    if (blocksLos(tiles, i)) return false;
  }
  return true;
}

/** p → q 与 q → p 两条连线都不被挡（保证对称） */
function pairClear(env, p, q) {
  return lineClearStrict(env, p, q) && lineClearStrict(env, q, p);
}

/** 某格及其可通行的四邻（探身候选位） */
function stepOuts(env, c) {
  const { w, h, tiles } = env;
  const out = [c];
  for (const d of DIRS4) {
    const nx = c.x + d.x;
    const ny = c.y + d.y;
    if (!inBounds(nx, ny, w, h)) continue;
    if (!isPassable(tiles, idx(nx, ny, w))) continue;
    out.push({ x: nx, y: ny });
  }
  return out;
}

export function createLos() {
  /**
   * 缓存按"地形数组身份"分区（WeakMap），分区内部按格子对缓存。
   * 只靠版本号不行：不同关卡的 tilesVersion 都从 0 开始，共用一张表会串数据。
   * 分区在以下情况重建：invalidate()、地形版本变化、额外阻挡版本变化、
   * extraBlockers 集合身份变化（烟雾生效/失效）。
   */
  const cacheByTiles = new WeakMap();
  let epoch = 0;
  const stats = { hits: 0, misses: 0, entries: 0 };

  function cacheFor(env) {
    const version = `${env.tilesVersion}|${env.losVersion ?? 0}`;
    const blockers = env.extraBlockers ?? null;
    let entry = cacheByTiles.get(env.tiles);
    if (!entry || entry.epoch !== epoch || entry.version !== version || entry.blockers !== blockers) {
      entry = { epoch, version, blockers, map: new Map() };
      cacheByTiles.set(env.tiles, entry);
    }
    stats.entries = entry.map.size;
    return entry.map;
  }

  /**
   * a 与 b 之间是否有视线。
   * @param {object} env
   * @param {{x:number,y:number}} a
   * @param {{x:number,y:number}} b
   * @returns {boolean}
   */
  function hasLOS(env, a, b) {
    const { w, h } = env;
    if (!inBounds(a.x, a.y, w, h) || !inBounds(b.x, b.y, w, h)) return false;
    if (a.x === b.x && a.y === b.y) return true;

    const cache = cacheFor(env);
    const ia = idx(a.x, a.y, w);
    const ib = idx(b.x, b.y, w);
    const key = ia < ib ? ia * w * h + ib : ib * w * h + ia;

    const hit = cache.get(key);
    if (hit !== undefined) {
      stats.hits++;
      return hit;
    }
    stats.misses++;

    const result = computeLos(env, a, b);
    if (cache.size >= CFG.LOS.CACHE_LIMIT) cache.clear();
    cache.set(key, result);
    stats.entries = cache.size;
    return result;
  }

  /** 实际判定：先试原地直连，再试探身组合（命中即返回） */
  function computeLos(env, a, b) {
    if (pairClear(env, a, b)) return true;
    const froms = stepOuts(env, a);
    const tos = stepOuts(env, b);
    for (let i = 0; i < froms.length; i++) {
      for (let j = 0; j < tos.length; j++) {
        if (i === 0 && j === 0) continue; // 原地直连已经试过
        if (pairClear(env, froms[i], tos[j])) return true;
      }
    }
    return false;
  }

  /**
   * 视线上的所有格子（含两端），用于调试绘制与"视线为什么被挡"的解释。
   * @returns {{cells:number[], blockedBy:number|null}}
   */
  function explain(env, a, b) {
    const { w } = env;
    const cells = lineBetween(a.x, a.y, b.x, b.y, w);
    let blockedBy = null;
    for (const i of cells) {
      if (env.extraBlockers?.has(i) || blocksLos(env.tiles, i)) {
        blockedBy = i;
        break;
      }
    }
    return { cells, blockedBy };
  }

  function invalidate() {
    epoch++;
    stats.entries = 0;
  }

  return { hasLOS, explain, invalidate, stats };
}
