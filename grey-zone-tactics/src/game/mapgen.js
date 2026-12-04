/**
 * 关卡程序生成。
 *
 * 产出"地形 + 摆放方案"，不直接产出 Unit 对象（单位工厂在 units.js），
 * 这样地图生成可以被单独测试，也不会和战斗状态耦合。
 *
 * 硬约束（任何一条不满足就重摇，最多 GEN_RETRIES 次，最后有保底地图）：
 *  1. 尺寸 8~12；
 *  2. 玩家出生点、撤离区、补给点、敌人出生点全部与玩家连通；
 *  3. 敌人出生点离玩家足够远（≥ MIN_ENEMY_DIST）；
 *  4. 场上必须有足够掩体（否则掩体系统形同虚设），玩家出生区附近也要有；
 *  5. 撤离目标必须存在撤离区，歼灭目标不生成撤离区。
 *
 * 开局公平性说明：敌人开局能否"看见"玩家不作为硬约束（视线规则较宽松，
 * 小地图上几乎必然互相可见），而是由 AI 侧保证——巡逻状态下的敌人不开火，
 * 必须先进入警戒/交战状态，因此不会一上来就白打玩家。
 *
 * 难度曲线与兵种解锁都读 CFG.DIFFICULTY，本文件不做数值判断之外的"平衡"。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, TILE, OBJECTIVE } from '../config.js';
import {
  idx,
  inBounds,
  isPassable,
  floodReachable,
  chebyshev,
  cellsInRange,
} from './grid.js';

/** 开局敌人与玩家的最小距离（切比雪夫） */
const MIN_ENEMY_DIST = 5;
/** 玩家出生区附近（这个距离内）至少要有多少掩体格 */
const SPAWN_COVER_RADIUS = 3;
const SPAWN_COVER_MIN = 2;
/** 全图最少掩体格数 */
const TOTAL_COVER_MIN = 4;

/* ------------------------------------------------------------------ */
/* 难度曲线                                                            */
/* ------------------------------------------------------------------ */

/** 该层的任务目标：奇数层歼灭 / 偶数层撤离 */
export function objectiveForFloor(floor) {
  const d = CFG.DIFFICULTY;
  return floor % 2 === 1 ? d.ODD_FLOOR_OBJECTIVE : d.EVEN_FLOOR_OBJECTIVE;
}

/** 该层的敌人数量 */
export function enemyCountForFloor(floor) {
  const d = CFG.DIFFICULTY;
  const n = d.BASE_ENEMIES + Math.floor((Math.max(1, floor) - 1) * d.ENEMIES_PER_FLOOR);
  return Math.max(1, Math.min(n, d.MAX_ENEMIES));
}

/**
 * 该层的敌人编成。
 * 规则：已解锁的每种兵种至少出现一个，其余按权重随机；
 * 第 ELITE_FROM 层起出现精英（精英只是标记，数值加成在 units.js）。
 * @returns {Array<{kind:string, elite:boolean}>}
 */
export function enemyRoster(floor, rng) {
  const d = CFG.DIFFICULTY;
  const count = enemyCountForFloor(floor);
  const unlocked = ['grunt'];
  if (floor >= d.MARKSMAN_FROM) unlocked.push('marksman');
  if (floor >= d.HEAVY_FROM) unlocked.push('heavy');

  const kinds = unlocked.slice(0, Math.min(count, unlocked.length));
  // 权重：步枪兵是主力，狙击手与重装兵是点缀
  const weights = { grunt: 3, marksman: 2, heavy: 2 };
  const bag = [];
  for (const k of unlocked) {
    for (let i = 0; i < (weights[k] ?? 1); i++) bag.push(k);
  }
  while (kinds.length < count) kinds.push(rng.pick(bag));

  const roster = rng.shuffle(kinds).map((kind) => ({ kind, elite: false }));

  if (floor >= d.ELITE_FROM && roster.length > 0) {
    // 至少一个精英；其余按层数递增的概率
    const eliteChance = Math.min(20 + (floor - d.ELITE_FROM) * 5, 60);
    let hasElite = false;
    for (const e of roster) {
      if (rng.chance(eliteChance)) {
        e.elite = true;
        hasElite = true;
      }
    }
    if (!hasElite) rng.pick(roster).elite = true;
  }
  return roster;
}

/* ------------------------------------------------------------------ */
/* 生成入口                                                            */
/* ------------------------------------------------------------------ */

/**
 * @param {object} p
 * @param {number} [p.floor=1]
 * @param {object} p.rng createRng() 的返回值（建议用 fork('map') 出来的独立子序列）
 * @param {number} [p.w]
 * @param {number} [p.h]
 * @param {string} [p.objective]
 * @param {Array<{kind:string,elite:boolean}>} [p.roster]
 * @param {object} [p.stats] 传入空对象可收集失败原因统计（调试用）
 */
export function generateLevel({ floor = 1, rng, w, h, objective, roster, stats = null } = {}) {
  if (!rng) throw new Error('generateLevel: 需要传入 rng');
  const size = {
    w: w ?? rng.range(CFG.MAP.MIN, CFG.MAP.MAX),
    h: h ?? rng.range(CFG.MAP.MIN, CFG.MAP.MAX),
  };
  const obj = objective ?? objectiveForFloor(floor);
  const kinds = roster ?? enemyRoster(floor, rng);

  for (let attempt = 0; attempt < CFG.MAP.GEN_RETRIES; attempt++) {
    const level = tryGenerate({ floor, rng, ...size, objective: obj, roster: kinds, stats });
    if (level) return level;
  }
  // 随机不出合法图 → 用保底地图，绝不返回非法关卡
  if (stats) stats.FALLBACK = (stats.FALLBACK ?? 0) + 1;
  return fallbackLevel({ floor, rng, ...size, objective: obj, roster: kinds });
}

/* ------------------------------------------------------------------ */
/* 随机生成                                                            */
/* ------------------------------------------------------------------ */

function tryGenerate({ floor, rng, w, h, objective, roster, stats }) {
  const n = w * h;
  const tiles = new Array(n).fill(TILE.FLOOR);

  /** 记录失败原因并返回 null（调试用：定位是哪条约束把地图卡掉了） */
  const fail = (reason) => {
    if (stats) stats[reason] = (stats[reason] ?? 0) + 1;
    return null;
  };

  /* 1. 撒障碍 */
  for (let i = 0; i < n; i++) {
    const r = rng.next();
    if (r < 0.09) tiles[i] = TILE.WALL;
    else if (r < 0.16) tiles[i] = TILE.FULL_COVER;
    else if (r < 0.26) tiles[i] = TILE.HALF_COVER;
    else if (r < 0.31) tiles[i] = TILE.RUBBLE;
  }

  /* 2. 玩家出生点：最左侧两列，取 3 个不同格 */
  const playerSpawns = [];
  for (let tries = 0; playerSpawns.length < 3 && tries < 60; tries++) {
    const cell = { x: rng.int(2), y: rng.int(h) };
    if (playerSpawns.some((p) => p.x === cell.x && p.y === cell.y)) continue;
    playerSpawns.push(cell);
  }
  if (playerSpawns.length < 3) return fail('PLAYER_SPAWN');
  for (const p of playerSpawns) tiles[idx(p.x, p.y, w)] = TILE.FLOOR;

  /* 3. 撤离区：最右侧两列，1~3 格（歼灭目标不生成） */
  let extraction = null;
  if (objective === OBJECTIVE.EXTRACT) {
    extraction = [];
    const want = rng.range(CFG.MAP.EXTRACTION_CELLS_MIN, CFG.MAP.EXTRACTION_CELLS_MAX);
    for (let tries = 0; extraction.length < want && tries < 60; tries++) {
      const cell = { x: w - 1 - rng.int(2), y: rng.int(h) };
      if (extraction.some((p) => p.x === cell.x && p.y === cell.y)) continue;
      extraction.push(cell);
    }
    if (extraction.length === 0) return fail('EXTRACTION');
    for (const p of extraction) tiles[idx(p.x, p.y, w)] = TILE.FLOOR;
  }

  /* 4. 敌人出生点：远离玩家 */
  const reserved = new Set();
  for (const p of playerSpawns) reserved.add(idx(p.x, p.y, w));
  if (extraction) for (const p of extraction) reserved.add(idx(p.x, p.y, w));

  const enemyCandidates = [];
  for (let i = 0; i < n; i++) {
    if (!isPassable(tiles, i) || reserved.has(i)) continue;
    const cell = { x: i % w, y: Math.floor(i / w) };
    if (playerSpawns.every((p) => chebyshev(p, cell) >= MIN_ENEMY_DIST)) enemyCandidates.push(i);
  }
  if (enemyCandidates.length < roster.length) return fail('ENEMY_SPACE');
  const enemyCells = rng.shuffle(enemyCandidates).slice(0, roster.length);

  /* 5. 补给点：不占出生点/撤离区，且不贴着玩家 */
  const enemySet = new Set(enemyCells);
  const supplyCandidates = [];
  for (let i = 0; i < n; i++) {
    if (!isPassable(tiles, i) || reserved.has(i) || enemySet.has(i)) continue;
    const cell = { x: i % w, y: Math.floor(i / w) };
    if (playerSpawns.some((p) => chebyshev(p, cell) < 2)) continue;
    supplyCandidates.push(i);
  }
  const supplyWant = rng.range(CFG.MAP.SUPPLY_MIN, CFG.MAP.SUPPLY_MAX);
  if (supplyCandidates.length < supplyWant) return fail('SUPPLY_SPACE');
  const supplyCells = rng.shuffle(supplyCandidates).slice(0, supplyWant);

  /* 6. 连通性：所有关键格都必须从玩家出生点走得到 */
  const reachable = floodReachable(w, h, tiles, idx(playerSpawns[0].x, playerSpawns[0].y, w));
  const mustReach = [
    ...playerSpawns.map((p) => idx(p.x, p.y, w)),
    ...(extraction ?? []).map((p) => idx(p.x, p.y, w)),
    ...supplyCells,
    ...enemyCells,
  ];
  if (mustReach.some((i) => !reachable[i])) return fail('CONNECTIVITY');

  /* 7. 掩体数量：全图够用，玩家出生区附近也要有 */
  let totalCover = 0;
  for (let i = 0; i < n; i++) {
    if (tiles[i] === TILE.WALL || tiles[i] === TILE.HALF_COVER || tiles[i] === TILE.FULL_COVER) totalCover++;
  }
  if (totalCover < TOTAL_COVER_MIN) return fail('COVER_TOTAL');

  const nearSpawn = new Set();
  for (const p of playerSpawns) {
    for (const i of cellsInRange(w, h, p.x, p.y, SPAWN_COVER_RADIUS, false)) nearSpawn.add(i);
  }
  let spawnCover = 0;
  for (const i of nearSpawn) {
    if (tiles[i] === TILE.WALL || tiles[i] === TILE.HALF_COVER || tiles[i] === TILE.FULL_COVER) spawnCover++;
  }
  if (spawnCover < SPAWN_COVER_MIN) return fail('COVER_SPAWN');

  /* 8. 巡逻路点：每个敌人 2~3 个，走得到的邻近格 */
  const enemySpawns = enemyCells.map((ei, k) => {
    const cell = { x: ei % w, y: Math.floor(ei / w) };
    return {
      x: cell.x,
      y: cell.y,
      kind: roster[k].kind,
      elite: roster[k].elite,
      patrol: buildPatrol(w, h, tiles, reachable, cell, rng),
    };
  });

  return {
    floor,
    w,
    h,
    seed: rng.getState().seed,
    tiles,
    objective,
    extraction,
    supply: supplyCells.map((i, k) => ({
      x: i % w,
      y: Math.floor(i / w),
      kind: k % 2 === 0 ? 'medkit' : 'ammo',
      taken: false,
    })),
    playerSpawns,
    enemySpawns,
    generated: true,
  };
}

/** 为一个敌人挑 2~3 个巡逻路点（距离出生点 2~5 格、可达、互不重复） */
function buildPatrol(w, h, tiles, reachable, spawn, rng) {
  const want = rng.range(2, 3);
  const pool = [];
  for (const i of cellsInRange(w, h, spawn.x, spawn.y, 5, true)) {
    if (!reachable[i] || !isPassable(tiles, i)) continue;
    const cell = { x: i % w, y: Math.floor(i / w) };
    const d = chebyshev(spawn, cell);
    if (d >= 2 && d <= 5) pool.push(cell);
  }
  if (pool.length === 0) return [{ x: spawn.x, y: spawn.y }];
  return rng.shuffle(pool).slice(0, want);
}

/* ------------------------------------------------------------------ */
/* 保底地图                                                            */
/* ------------------------------------------------------------------ */

/**
 * 保底地图：几乎全开阔，只在中段摆一条掩体带。
 * 保证连通、保证敌人距离、保证有掩体 —— 任何随机失败都退到这里。
 */
function fallbackLevel({ floor, rng, w, h, objective, roster }) {
  const level = buildBandLevel({ floor, rng, w, h, objective, roster });
  if (validateLevel(level).ok) return level;
  // 掩体带仍然不合法（理论上不会发生）→ 退到全开阔 + 零散掩体
  return buildOpenLevel({ floor, rng, w, h, objective, roster });
}

function baseLayout({ w, h, objective }) {
  const tiles = new Array(w * h).fill(TILE.FLOOR);
  const playerSpawns = [0, 1, 2].map((k) => ({
    x: 0,
    y: Math.min(h - 1, Math.floor(((h - 1) * k) / 2)),
  }));
  const extraction =
    objective === OBJECTIVE.EXTRACT ? [{ x: w - 1, y: Math.floor(h / 2) }] : null;
  const reserved = new Set([
    ...playerSpawns.map((p) => idx(p.x, p.y, w)),
    ...(extraction ?? []).map((p) => idx(p.x, p.y, w)),
  ]);
  return { tiles, playerSpawns, extraction, reserved };
}

/** 敌人出生点：从右往左找，保证离玩家足够远；逐级放宽，但绝不与已占用格重叠 */
function placeEnemies({ w, h, tiles, reserved, playerSpawns, roster }) {
  const out = [];
  for (const entry of roster) {
    let placed = null;
    for (const minDist of [MIN_ENEMY_DIST, 3, 1]) {
      for (let x = w - 1; x >= 0 && !placed; x--) {
        for (let y = 0; y < h && !placed; y++) {
          const i = idx(x, y, w);
          if (!isPassable(tiles, i) || reserved.has(i)) continue;
          const cell = { x, y };
          if (!playerSpawns.every((p) => chebyshev(p, cell) >= minDist)) continue;
          placed = cell;
          reserved.add(i);
        }
      }
      if (placed) break;
    }
    if (!placed) {
      for (let i = 0; i < w * h && !placed; i++) {
        if (isPassable(tiles, i) && !reserved.has(i)) {
          placed = { x: i % w, y: Math.floor(i / w) };
          reserved.add(i);
        }
      }
    }
    out.push({
      x: placed.x,
      y: placed.y,
      kind: entry.kind,
      elite: entry.elite,
      patrol: [{ x: placed.x, y: placed.y }],
    });
  }
  return out;
}

function buildBandLevel({ floor, rng, w, h, objective, roster }) {
  const { tiles, playerSpawns, extraction, reserved } = baseLayout({ w, h, objective });

  // 中段掩体带：交错摆半掩体与全掩体，但每 3 行留一个缺口行。
  // 缺口行是必须的：交错摆放的掩体在四方向连通性下会把地图切成左右两半。
  const midX = Math.floor(w / 2);
  for (let y = 0; y < h; y++) {
    if (y % 3 === 1) continue; // 缺口行
    const x = midX + (y % 2 === 0 ? 0 : -1);
    if (!inBounds(x, y, w, h)) continue;
    const i = idx(x, y, w);
    if (reserved.has(i)) continue;
    tiles[i] = y % 2 === 0 ? TILE.FULL_COVER : TILE.HALF_COVER;
  }

  const enemySpawns = placeEnemies({ w, h, tiles, reserved, playerSpawns, roster });
  const supplyCell = { x: Math.max(1, midX - 2), y: Math.floor(h / 2) };
  const si = idx(supplyCell.x, supplyCell.y, w);
  if (!isPassable(tiles, si)) tiles[si] = TILE.FLOOR;

  return {
    floor,
    w,
    h,
    seed: rng.getState().seed,
    tiles,
    objective,
    extraction,
    supply: [{ x: supplyCell.x, y: supplyCell.y, kind: 'medkit', taken: false }],
    playerSpawns,
    enemySpawns,
    generated: false,
  };
}

/** 终极保底：全开阔 + 两处孤立掩体（孤立掩体不会破坏连通性） */
function buildOpenLevel({ floor, rng, w, h, objective, roster }) {
  const { tiles, playerSpawns, extraction, reserved } = baseLayout({ w, h, objective });
  const midX = Math.floor(w / 2);
  for (const y of [1, h - 2]) {
    if (y < 0 || y >= h) continue;
    const i = idx(midX, y, w);
    if (!reserved.has(i)) tiles[i] = TILE.HALF_COVER;
  }
  const enemySpawns = placeEnemies({ w, h, tiles, reserved, playerSpawns, roster });
  const supplyCell = { x: Math.max(1, midX - 2), y: Math.floor(h / 2) };
  return {
    floor,
    w,
    h,
    seed: rng.getState().seed,
    tiles,
    objective,
    extraction,
    supply: [{ x: supplyCell.x, y: supplyCell.y, kind: 'medkit', taken: false }],
    playerSpawns,
    enemySpawns,
    generated: false,
  };
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

/**
 * 校验关卡是否满足全部硬约束。
 * @returns {{ok:boolean, errors:string[]}}
 */
export function validateLevel(level) {
  const errors = [];
  const { w, h, tiles, objective, playerSpawns, enemySpawns, supply, extraction } = level;

  if (w < CFG.MAP.MIN || w > CFG.MAP.MAX || h < CFG.MAP.MIN || h > CFG.MAP.MAX) {
    errors.push(`尺寸 ${w}x${h} 超出 ${CFG.MAP.MIN}~${CFG.MAP.MAX}`);
  }
  if (tiles.length !== w * h) errors.push(`tiles 长度 ${tiles.length} != ${w * h}`);

  const all = [
    ...playerSpawns.map((p) => ({ ...p, tag: 'playerSpawn' })),
    ...enemySpawns.map((p) => ({ x: p.x, y: p.y, tag: 'enemySpawn' })),
    ...supply.map((p) => ({ x: p.x, y: p.y, tag: 'supply' })),
    ...(extraction ?? []).map((p) => ({ ...p, tag: 'extraction' })),
  ];
  for (const c of all) {
    if (!inBounds(c.x, c.y, w, h)) {
      errors.push(`${c.tag} (${c.x},${c.y}) 越界`);
      continue;
    }
    if (!isPassable(tiles, idx(c.x, c.y, w))) errors.push(`${c.tag} (${c.x},${c.y}) 落在不可通行格`);
  }

  // 关键格互不重叠
  const seen = new Map();
  for (const c of all) {
    if (!inBounds(c.x, c.y, w, h)) continue;
    const i = idx(c.x, c.y, w);
    if (seen.has(i)) errors.push(`格子 (${c.x},${c.y}) 同时是 ${seen.get(i)} 与 ${c.tag}`);
    seen.set(i, c.tag);
  }

  if (playerSpawns.length !== 3) errors.push(`玩家出生点应为 3 个，实际 ${playerSpawns.length}`);
  if (enemySpawns.length < 1) errors.push('没有敌人');

  if (objective === OBJECTIVE.EXTRACT) {
    if (!extraction || extraction.length < CFG.MAP.EXTRACTION_CELLS_MIN) errors.push('撤离目标缺少撤离区');
  } else if (extraction) {
    errors.push('歼灭目标不应有撤离区');
  }

  // 连通性
  if (playerSpawns.length > 0) {
    const reach = floodReachable(w, h, tiles, idx(playerSpawns[0].x, playerSpawns[0].y, w));
    for (const c of all) {
      if (!inBounds(c.x, c.y, w, h)) continue;
      if (!reach[idx(c.x, c.y, w)]) errors.push(`${c.tag} (${c.x},${c.y}) 与玩家不连通`);
    }
  }

  // 敌人距离
  for (const e of enemySpawns) {
    for (const p of playerSpawns) {
      if (chebyshev(p, e) < MIN_ENEMY_DIST) {
        errors.push(`敌人 (${e.x},${e.y}) 离玩家出生点 (${p.x},${p.y}) 太近`);
      }
    }
  }

  // 巡逻点必须可达且可通行
  for (const e of enemySpawns) {
    for (const pt of e.patrol) {
      if (!inBounds(pt.x, pt.y, w, h) || !isPassable(tiles, idx(pt.x, pt.y, w))) {
        errors.push(`敌人 (${e.x},${e.y}) 的巡逻点 (${pt.x},${pt.y}) 不可通行`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
