/**
 * 网格工具：坐标换算、邻域、距离、地形判定、通行代价。
 *
 * 约定：
 *  - 地图用一维数组 tiles 表示，下标 i = y * w + x（行优先），与存档格式一致；
 *  - 全项目统一使用**切比雪夫距离**（max(|dx|,|dy|)）作为射程 / 视野 / 距离判据，
 *    与八方向移动模型一致：射程 7 就是"朝任意方向 7 格以内"；
 *  - 本文件不依赖 DOM。
 */

import { TILE, TILE_INFO, CFG } from '../config.js';

/** 四正交方向（顺序固定：北、东、南、西） */
export const DIRS4 = Object.freeze([
  Object.freeze({ x: 0, y: -1, name: 'N' }),
  Object.freeze({ x: 1, y: 0, name: 'E' }),
  Object.freeze({ x: 0, y: 1, name: 'S' }),
  Object.freeze({ x: -1, y: 0, name: 'W' }),
]);

/** 八方向：前四个为正交，后四个为斜向 */
export const DIRS8 = Object.freeze([
  ...DIRS4,
  Object.freeze({ x: 1, y: -1, diag: true }),
  Object.freeze({ x: 1, y: 1, diag: true }),
  Object.freeze({ x: -1, y: 1, diag: true }),
  Object.freeze({ x: -1, y: -1, diag: true }),
]);

/* ---------------- 坐标换算 ---------------- */

export function idx(x, y, w) {
  return y * w + x;
}

export function xOf(i, w) {
  return i % w;
}

export function yOf(i, w) {
  return Math.floor(i / w);
}

export function cellOf(i, w) {
  return { x: i % w, y: Math.floor(i / w) };
}

export function inBounds(x, y, w, h) {
  return x >= 0 && y >= 0 && x < w && y < h;
}

export function inBoundsIdx(i, w, h) {
  return Number.isInteger(i) && i >= 0 && i < w * h;
}

/* ---------------- 距离 ---------------- */

/** 切比雪夫距离：八方向移动下的"步数"距离 */
export function chebyshev(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/** 曼哈顿距离：仅用于需要"正交步数"的场合 */
export function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/* ---------------- 地形判定 ---------------- */

export function tileAt(tiles, i) {
  return tiles[i];
}

export function isPassable(tiles, i) {
  return TILE_INFO[tiles[i]]?.passable === true;
}

export function blocksLos(tiles, i) {
  return TILE_INFO[tiles[i]]?.blocksLos === true;
}

/** 该格作为掩体时提供的等级：'none' | 'half' | 'full' */
export function coverOfTile(tiles, i) {
  return TILE_INFO[tiles[i]]?.cover ?? 'none';
}

/**
 * 进入某格的移动代价（行动点，内部"半格"整数单位）。
 *  - 正交 2、斜向 3
 *  - 碎石格额外 +1
 * 代价只取决于"进入的格"和"是否斜向"，与来处无关 → 启发式可采纳。
 */
export function moveCost(toTile, diag) {
  const base = diag ? CFG.AP.DIAG : CFG.AP.ORTHO;
  return toTile === TILE.RUBBLE ? base + CFG.AP.RUBBLE_EXTRA : base;
}

/* ---------------- 邻域 / 范围 ---------------- */

/** 四邻域（只返回在界内的），返回下标数组 */
export function neighbors4(i, w, h) {
  const x = i % w;
  const y = (i - x) / w;
  const out = [];
  for (const d of DIRS4) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (inBounds(nx, ny, w, h)) out.push(idx(nx, ny, w));
  }
  return out;
}

/**
 * 八邻域（只返回在界内的），返回 [{ i, diag }]。
 * 不在这里做"禁切角"判断——那是寻路的职责（见 pathfinding.js）。
 */
export function neighbors8(i, w, h) {
  const x = i % w;
  const y = (i - x) / w;
  const out = [];
  for (const d of DIRS8) {
    const nx = x + d.x;
    const ny = y + d.y;
    if (inBounds(nx, ny, w, h)) out.push({ i: idx(nx, ny, w), diag: d.diag === true });
  }
  return out;
}

/**
 * 以 (cx,cy) 为中心、切比雪夫距离 ≤ r 的所有格子下标。
 * @param {boolean} [excludeCenter=true] 是否排除中心格
 */
export function cellsInRange(w, h, cx, cy, r, excludeCenter = true) {
  const out = [];
  const x0 = Math.max(0, cx - r);
  const x1 = Math.min(w - 1, cx + r);
  const y0 = Math.max(0, cy - r);
  const y1 = Math.min(h - 1, cy + r);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (excludeCenter && x === cx && y === cy) continue;
      out.push(idx(x, y, w));
    }
  }
  return out;
}

/* ---------------- 连通性（地图生成与校验用） ---------------- */

/**
 * 从 start 出发，只按地形可通行性做 BFS，返回可达格集合（不含被占位影响）。
 * 用于地图生成的连通性校验与"某格是否走得到"的粗判。
 * @returns {Uint8Array} 长度 w*h，1 = 可达
 */
export function floodReachable(w, h, tiles, start) {
  const seen = new Uint8Array(w * h);
  if (!inBoundsIdx(start, w, h) || !isPassable(tiles, start)) return seen;
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = 1;
  while (head < tail) {
    const cur = queue[head++];
    for (const d of DIRS4) {
      const x = (cur % w) + d.x;
      const y = Math.floor(cur / w) + d.y;
      if (!inBounds(x, y, w, h)) continue;
      const ni = idx(x, y, w);
      if (seen[ni] || !isPassable(tiles, ni)) continue;
      seen[ni] = 1;
      queue[tail++] = ni;
    }
  }
  return seen;
}

/* ---------------- 运行环境（env） ---------------- */

/**
 * 寻路 / 视线 / 掩体计算的统一输入。
 *
 * 为什么要有它：这些算法都是"纯函数 + 环境"，不直接依赖 BattleState，
 * 于是自测可以手搓任意小地图，AI 与玩家指令共用同一套计算。
 *
 * @param {object} p
 * @param {number} p.w
 * @param {number} p.h
 * @param {number[]} p.tiles
 * @param {Array<{id:number, team:string, x:number, y:number, alive?:boolean}>} [p.units]
 * @param {number} [p.tilesVersion]     地形版本号（地形破坏时 +1）
 * @param {number} [p.occupancyVersion] 占位版本号（单位移动/死亡时 +1）
 * @param {number} [p.losVersion]       额外视线阻挡版本号（烟雾等，变化时 +1）
 * @param {Set<number>} [p.extraBlockers] 额外阻挡视线的格子（烟雾）
 */
export function makeEnv({ w, h, tiles, units = [], tilesVersion = 0, occupancyVersion = 0, losVersion = 0, extraBlockers = null }) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`makeEnv: 非法的尺寸 ${w}x${h}`);
  }
  if (!Array.isArray(tiles) && !ArrayBuffer.isView(tiles)) {
    throw new Error('makeEnv: tiles 必须是数组');
  }
  if (tiles.length !== w * h) {
    throw new Error(`makeEnv: tiles 长度 ${tiles.length} 与尺寸 ${w}x${h} 不符`);
  }

  /** 占位表：格子下标 → { id, team }（只含存活单位） */
  const occ = new Map();
  for (const u of units) {
    if (!u || u.alive === false) continue;
    if (!inBounds(u.x, u.y, w, h)) {
      throw new Error(`makeEnv: 单位 ${u.id} 坐标越界 (${u.x},${u.y})`);
    }
    occ.set(idx(u.x, u.y, w), { id: u.id, team: u.team });
  }

  return {
    w,
    h,
    tiles,
    occ,
    tilesVersion,
    occupancyVersion,
    losVersion,
    extraBlockers,
  };
}

/** 某格上的单位（没有则返回 undefined） */
export function unitAt(env, i) {
  return env.occ.get(i);
}

/** 调试用：把地图打印成字符画（自测失败时便于肉眼看） */
export function dumpMap(env, marks = new Map()) {
  const rows = [];
  for (let y = 0; y < env.h; y++) {
    let row = '';
    for (let x = 0; x < env.w; x++) {
      const i = idx(x, y, env.w);
      const mark = marks.get(i);
      if (mark) {
        row += mark;
        continue;
      }
      const t = env.tiles[i];
      row += t === TILE.WALL ? '#' : t === TILE.HALF_COVER ? 'h' : t === TILE.FULL_COVER ? 'F' : t === TILE.RUBBLE ? '~' : '.';
    }
    rows.push(row);
  }
  return rows.join('\n');
}
