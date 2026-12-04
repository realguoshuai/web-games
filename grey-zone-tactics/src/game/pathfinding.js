/**
 * 寻路：A*（最短路）+ Dijkstra（可达范围）。
 *
 * 设计要点：
 *  1. 八方向移动，正交 2 / 斜向 3（行动点"半格"单位），碎石额外 +1；
 *  2. 启发式用 octile：h = 2*max(dx,dy) + 1*min(dx,dy)。
 *     因为单步最小代价是 2，且斜向 3 恰好等于"正交两格 4"之下，
 *     所以 h 不会高估真实代价 → 可采纳 → A* 找到的一定是最短路；
 *  3. 禁切角：斜向移动要求两个正交邻格都可通行且没被别的单位占着
 *     （否则单位会"斜穿"墙角或从人缝里挤过去）；
 *  4. 终点被占 → 拒绝（返回 CELL_OCCUPIED）；友军可穿越但不可停留，敌军不可穿越；
 *  5. 节点展开上限 MAX_EXPAND：超限返回 SEARCH_BUDGET，绝不卡死；
 *  6. 结果按 (起终点, 阵营, 地形版本, 占位版本) 缓存，版本号一变自动失效。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, REASON } from '../config.js';
import { DIRS8, idx, inBounds, isPassable, moveCost, neighbors8 } from './grid.js';

/* ------------------------------------------------------------------ */
/* 二叉最小堆（按 key 排序，值并行存放）                               */
/* ------------------------------------------------------------------ */

class MinHeap {
  constructor() {
    this.keys = [];
    this.vals = [];
  }

  get size() {
    return this.keys.length;
  }

  push(key, val) {
    const keys = this.keys;
    const vals = this.vals;
    let i = keys.length;
    keys.push(key);
    vals.push(val);
    // 上浮
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      vals[i] = vals[parent];
      i = parent;
    }
    keys[i] = key;
    vals[i] = val;
  }

  /** 弹出最小项；空堆返回 undefined */
  pop() {
    const keys = this.keys;
    const vals = this.vals;
    const n = keys.length;
    if (n === 0) return undefined;
    const topKey = keys[0];
    const topVal = vals[0];
    const lastKey = keys.pop();
    const lastVal = vals.pop();
    const len = n - 1;
    if (len > 0) {
      // 下沉
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= len) break;
        if (child + 1 < len && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= lastKey) break;
        keys[i] = keys[child];
        vals[i] = vals[child];
        i = child;
      }
      keys[i] = lastKey;
      vals[i] = lastVal;
    }
    this.lastKey = topKey;
    return { key: topKey, val: topVal };
  }
}

/* ------------------------------------------------------------------ */
/* 通行规则（移动与可达范围共用，保证"预览即所得"）                    */
/* ------------------------------------------------------------------ */

/**
 * 从 from 走到 to（相邻格）是否允许。
 * @param {object} env
 * @param {number} from 起点下标
 * @param {number} to   终点下标
 * @param {boolean} diag 是否斜向
 * @param {object} opts { team, ignoreId }
 */
function canStep(env, from, to, diag, opts) {
  if (!isPassable(env.tiles, to)) return false;

  const occupant = env.occ.get(to);
  if (occupant && occupant.id !== opts.ignoreId) {
    // 友军可以穿过（但不能停），敌军挡路
    if (occupant.team !== opts.team) return false;
  }

  if (diag) {
    // 禁切角：两个正交邻格必须可通行，且不能站着别的单位
    const { w, h } = env;
    const fx = from % w;
    const fy = (from - fx) / w;
    const tx = to % w;
    const ty = (to - tx) / w;
    const dx = tx - fx;
    const dy = ty - fy;
    const side1 = idx(fx + dx, fy, w);
    const side2 = idx(fx, fy + dy, w);
    for (const side of [side1, side2]) {
      if (!inBounds(side % w, Math.floor(side / w), w, h)) return false;
      if (!isPassable(env.tiles, side)) return false;
      const occ = env.occ.get(side);
      if (occ && occ.id !== opts.ignoreId) return false;
    }
  }
  return true;
}

/** 能否"停"在某格：地形可通行且没有别的单位 */
function canStop(env, i, opts) {
  if (!isPassable(env.tiles, i)) return false;
  const occ = env.occ.get(i);
  return !occ || occ.id === opts.ignoreId;
}

/* ------------------------------------------------------------------ */
/* 寻路器（持有缓存）                                                  */
/* ------------------------------------------------------------------ */

export function createNav() {
  /**
   * 缓存按"地形数组身份"分区（WeakMap），分区内部再按起终点/阵营缓存。
   * 为什么不用全局单张表 + 版本号：不同关卡的 tilesVersion 都从 0 开始，
   * 共用一张表会让上一关的路径污染下一关；按 tiles 身份分区从根上避免串数据，
   * 同时 WeakMap 不会阻止旧关卡的 tiles 被回收。
   * 分区在以下情况重建：invalidate()、占位表换了（env.occ 身份变化）、地形版本变化。
   */
  const cacheByTiles = new WeakMap();
  let epoch = 0;
  const stats = { hits: 0, misses: 0, lastExpanded: 0, entries: 0 };

  function cacheFor(env) {
    let entry = cacheByTiles.get(env.tiles);
    if (
      !entry ||
      entry.epoch !== epoch ||
      entry.occ !== env.occ ||
      entry.tilesVersion !== env.tilesVersion
    ) {
      entry = { epoch, occ: env.occ, tilesVersion: env.tilesVersion, map: new Map() };
      cacheByTiles.set(env.tiles, entry);
    }
    stats.entries = entry.map.size;
    return entry.map;
  }

  function cacheKey(from, to, opts) {
    return `${from}>${to}|${opts.team ?? ''}|${opts.ignoreId ?? 0}|${opts.allowOccupiedTarget ? 1 : 0}`;
  }

  /**
   * A* 最短路。
   * @param {object} env
   * @param {{x:number,y:number}} from
   * @param {{x:number,y:number}} to
   * @param {object} [opts]
   * @param {string} [opts.team]      移动方阵营（决定能否穿过友军）
   * @param {number} [opts.ignoreId]  移动方单位 id（忽略自己占的格）
   * @param {boolean} [opts.allowOccupiedTarget=false] 允许终点被占（AI 逼近时用）
   * @param {number} [opts.maxExpand] 节点展开上限
   * @returns {{path:Array<{x:number,y:number}>|null, cost:number, reason?:string, expanded:number}}
   */
  function findPath(env, from, to, opts = {}) {
    const { w, h } = env;
    const maxExpand = opts.maxExpand ?? CFG.PATH.MAX_EXPAND;

    if (!inBounds(from.x, from.y, w, h) || !inBounds(to.x, to.y, w, h)) {
      return { path: null, cost: Infinity, reason: REASON.NO_PATH, expanded: 0 };
    }
    const start = idx(from.x, from.y, w);
    const goal = idx(to.x, to.y, w);

    if (start === goal) {
      return { path: [{ x: from.x, y: from.y }], cost: 0, expanded: 0 };
    }
    if (!isPassable(env.tiles, goal)) {
      return { path: null, cost: Infinity, reason: REASON.NO_PATH, expanded: 0 };
    }
    if (!opts.allowOccupiedTarget && !canStop(env, goal, opts)) {
      return { path: null, cost: Infinity, reason: REASON.CELL_OCCUPIED, expanded: 0 };
    }

    const key = cacheKey(start, goal, opts);
    const pathCache = cacheFor(env);
    const cached = pathCache.get(key);
    if (cached) {
      stats.hits++;
      return cached;
    }
    stats.misses++;

    const n = w * h;
    const gScore = new Float64Array(n).fill(Infinity);
    const cameFrom = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const open = new MinHeap();

    const gx = goal % w;
    const gy = (goal - gx) / w;
    const heuristic = (i) => {
      const x = i % w;
      const y = (i - x) / w;
      const dx = Math.abs(x - gx);
      const dy = Math.abs(y - gy);
      return CFG.AP.ORTHO * Math.max(dx, dy) + (CFG.AP.DIAG - CFG.AP.ORTHO) * Math.min(dx, dy);
    };

    gScore[start] = 0;
    open.push(heuristic(start), start);

    let expanded = 0;
    let found = false;

    while (open.size > 0) {
      const node = open.pop();
      const cur = node.val;
      if (closed[cur]) continue;
      closed[cur] = 1;
      expanded++;

      if (cur === goal) {
        found = true;
        break;
      }
      if (expanded > maxExpand) {
        const fail = { path: null, cost: Infinity, reason: REASON.SEARCH_BUDGET, expanded };
        if (pathCache.size >= CFG.PATH.CACHE_LIMIT) pathCache.clear();
        pathCache.set(key, fail);
        stats.lastExpanded = expanded;
        return fail;
      }

      for (const nb of neighbors8(cur, w, h)) {
        if (closed[nb.i]) continue;
        if (!canStep(env, cur, nb.i, nb.diag, opts)) continue;
        const tentative = gScore[cur] + moveCost(env.tiles[nb.i], nb.diag);
        if (tentative < gScore[nb.i]) {
          gScore[nb.i] = tentative;
          cameFrom[nb.i] = cur;
          open.push(tentative + heuristic(nb.i), nb.i);
        }
      }
    }

    stats.lastExpanded = expanded;

    if (!found) {
      const fail = { path: null, cost: Infinity, reason: REASON.NO_PATH, expanded };
      if (pathCache.size >= CFG.PATH.CACHE_LIMIT) pathCache.clear();
      pathCache.set(key, fail);
      return fail;
    }

    // 回溯路径（含起点与终点）
    const cells = [];
    for (let i = goal; i !== -1; i = cameFrom[i]) {
      cells.push({ x: i % w, y: Math.floor(i / w) });
    }
    cells.reverse();

    const result = { path: cells, cost: gScore[goal], expanded };
    if (pathCache.size >= CFG.PATH.CACHE_LIMIT) pathCache.clear();
    pathCache.set(key, result);
    stats.entries = pathCache.size;
    return result;
  }

  /**
   * 可达范围：预算内的 Dijkstra。
   *
   * 返回**所有走得到的格子**（含只能路过、不能停留的格子，例如被友军占着的格），
   * 每个条目带 `stop` 标记表示能否停留。
   * 为什么要保留不能停留的格子：路径回溯要沿着 prev 链走，
   * 如果把路过格丢掉，穿过友军的路径就会断链（曾导致"预览说能走、实际却报无路"）。
   * UI 高亮与 AI 候选请用 stoppable() 过滤。
   *
   * @param {object} env
   * @param {{x:number,y:number}} from
   * @param {number} budget 行动点预算（半格单位）
   * @param {object} [opts] { team, ignoreId }
   * @returns {Map<number, {cost:number, prev:number, stop:boolean}>}
   */
  function reachable(env, from, budget, opts = {}) {
    const { w, h } = env;
    const out = new Map();
    if (!inBounds(from.x, from.y, w, h)) return out;
    const start = idx(from.x, from.y, w);

    if (budget <= 0) {
      // 预算为 0：只有原地（原地可作为"不移动"的候选）
      out.set(start, { cost: 0, prev: -1, stop: true });
      return out;
    }

    const n = w * h;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    const open = new MinHeap();

    dist[start] = 0;
    open.push(0, start);

    while (open.size > 0) {
      const node = open.pop();
      const cur = node.val;
      if (done[cur]) continue;
      done[cur] = 1;

      for (const nb of neighbors8(cur, w, h)) {
        if (done[nb.i]) continue;
        if (!canStep(env, cur, nb.i, nb.diag, opts)) continue;
        const cost = dist[cur] + moveCost(env.tiles[nb.i], nb.diag);
        if (cost > budget) continue;
        if (cost < dist[nb.i]) {
          dist[nb.i] = cost;
          prev[nb.i] = cur;
          open.push(cost, nb.i);
        }
      }
    }

    for (let i = 0; i < n; i++) {
      if (dist[i] === Infinity) continue;
      // 起点永远可停留（自己的格子）；其余格子看有没有被别的单位占着
      out.set(i, { cost: dist[i], prev: prev[i], stop: i === start || canStop(env, i, opts) });
    }
    return out;
  }

  /** 只保留可以停下来的格子（UI 高亮 / AI 候选位置） */
  function stoppable(reach) {
    const out = new Map();
    for (const [i, node] of reach) {
      if (node.stop) out.set(i, node);
    }
    return out;
  }

  /**
   * 从 reachable() 的结果里回溯出到某格的路径（含起点与终点）。
   * @returns {Array<{x:number,y:number}>|null}
   */
  function pathFromReach(env, reach, from, to) {
    const { w } = env;
    const goal = idx(to.x, to.y, w);
    if (!reach.has(goal)) return null;
    const cells = [];
    let cur = goal;
    let guard = 0;
    while (cur !== -1 && guard++ <= w * env.h) {
      cells.push({ x: cur % w, y: Math.floor(cur / w) });
      const node = reach.get(cur);
      if (!node) break;
      cur = node.prev;
    }
    cells.reverse();
    // 起点必须对得上（防御：缓存或版本错乱时的兜底）
    if (cells.length === 0 || cells[0].x !== from.x || cells[0].y !== from.y) return null;
    return cells;
  }

  /** 手动清空缓存（读档 / 重开一局时调用） */
  function invalidate() {
    epoch++;
    stats.entries = 0;
  }

  return { findPath, reachable, stoppable, pathFromReach, invalidate, stats };
}
