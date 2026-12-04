/**
 * B2 用例：世界与几何算法。
 * 覆盖 网格工具 / 关卡生成 / A* 寻路 / 可达范围 / 视线与探身 / 掩体 / 视野与威胁范围。
 *
 * 关键算法都配了"独立参考实现"（暴力 Dijkstra、参考视线），
 * 用来验证优化实现没有偷工减料。
 */

import { assert, test } from '../harness.mjs';
import { CFG, TILE, REASON, OBJECTIVE, TEAM } from '../../src/config.js';
import { createRng } from '../../src/core/rng.js';
import {
  idx,
  cellOf,
  inBounds,
  chebyshev,
  manhattan,
  isPassable,
  blocksLos,
  moveCost,
  neighbors4,
  neighbors8,
  cellsInRange,
  floodReachable,
  makeEnv,
  dumpMap,
  DIRS4,
} from '../../src/game/grid.js';
import { createNav } from '../../src/game/pathfinding.js';
import { createLos, lineBetween } from '../../src/game/los.js';
import {
  coverAround,
  coverAgainst,
  isFlanked,
  hasAnyCover,
  coverQuality,
  coverScore,
} from '../../src/game/cover.js';
import { visibleFrom, computeVisible, canSee, threatCells } from '../../src/game/vision.js';
import {
  generateLevel,
  validateLevel,
  enemyCountForFloor,
  enemyRoster,
  objectiveForFloor,
} from '../../src/game/mapgen.js';

/* ------------------------------------------------------------------ */
/* 测试辅助                                                            */
/* ------------------------------------------------------------------ */

const CH = { '.': TILE.FLOOR, '#': TILE.WALL, h: TILE.HALF_COVER, F: TILE.FULL_COVER, '~': TILE.RUBBLE };

/** 字符画 → 地图 */
function parseMap(rows) {
  const h = rows.length;
  const w = rows[0].length;
  const tiles = new Array(w * h);
  rows.forEach((row, y) => {
    assert.equal(row.length, w, `第 ${y} 行宽度不一致`);
    for (let x = 0; x < w; x++) {
      const t = CH[row[x]];
      assert.ok(t !== undefined, `未知地形字符 "${row[x]}"`);
      tiles[idx(x, y, w)] = t;
    }
  });
  return { w, h, tiles };
}

function envOf(map, units = [], extra = {}) {
  return makeEnv({ w: map.w, h: map.h, tiles: map.tiles, units, ...extra });
}

function unit(id, team, x, y) {
  return { id, team, x, y, alive: true };
}

/**
 * 独立参考实现：朴素 Dijkstra（O(n²)），规则与寻路器一致但代码完全独立。
 * 返回 { cost, path } 或 null。
 */
function referenceShortest(env, from, to, opts = {}) {
  const { w, h, tiles } = env;
  const n = w * h;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const done = new Array(n).fill(false);
  const start = idx(from.x, from.y, w);
  const goal = idx(to.x, to.y, w);
  dist[start] = 0;

  const passable = (i) => isPassable(tiles, i);
  const occupiedByOther = (i) => {
    const o = env.occ.get(i);
    return o && o.id !== opts.ignoreId ? o : null;
  };

  for (let iter = 0; iter < n; iter++) {
    let cur = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!done[i] && dist[i] < best) {
        best = dist[i];
        cur = i;
      }
    }
    if (cur === -1) break;
    done[cur] = true;
    if (cur === goal) break;

    const cx = cur % w;
    const cy = Math.floor(cur / w);
    for (const d of [
      [0, -1], [1, 0], [0, 1], [-1, 0],
      [1, -1], [1, 1], [-1, 1], [-1, -1],
    ]) {
      const nx = cx + d[0];
      const ny = cy + d[1];
      if (!inBounds(nx, ny, w, h)) continue;
      const ni = idx(nx, ny, w);
      if (done[ni]) continue;
      if (!passable(ni)) continue;
      const diag = d[0] !== 0 && d[1] !== 0;
      const occ = occupiedByOther(ni);
      if (occ && occ.team !== opts.team) continue; // 敌军挡路
      if (diag) {
        // 禁切角：两个正交邻格必须可通行且没站着别的单位
        const s1 = idx(cx + d[0], cy, w);
        const s2 = idx(cx, cy + d[1], w);
        if (!passable(s1) || !passable(s2)) continue;
        if (occupiedByOther(s1) || occupiedByOther(s2)) continue;
      }
      const cost = dist[cur] + moveCost(tiles[ni], diag);
      if (cost < dist[ni]) {
        dist[ni] = cost;
        prev[ni] = cur;
      }
    }
  }

  if (dist[goal] === Infinity) return null;
  const path = [];
  for (let i = goal; i !== -1; i = prev[i]) path.push(cellOf(i, w));
  path.reverse();
  return { cost: dist[goal], path };
}

/** 独立参考视线：自己实现"探身（step-out）"规则，只用 lineBetween / blocksLos / isPassable */
function referenceLOS(env, a, b) {
  const { w, h, tiles } = env;
  const outs = (c) => {
    const list = [c];
    for (const d of DIRS4) {
      const nx = c.x + d.x;
      const ny = c.y + d.y;
      if (inBounds(nx, ny, w, h) && isPassable(tiles, idx(nx, ny, w))) list.push({ x: nx, y: ny });
    }
    return list;
  };
  const clear = (p, q) => lineBetween(p.x, p.y, q.x, q.y, w).every((i) => !blocksLos(tiles, i));
  for (const p of outs(a)) {
    for (const q of outs(b)) {
      if (clear(p, q) && clear(q, p)) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* B2-01 网格工具                                                      */
/* ------------------------------------------------------------------ */

test('B2-01', '网格工具：坐标换算 / 邻域 / 距离 / 代价', () => {
  assert.equal(idx(3, 2, 10), 23);
  assert.deepEqual(cellOf(23, 10), { x: 3, y: 2 });
  assert.equal(inBounds(0, 0, 8, 8), true);
  assert.equal(inBounds(8, 0, 8, 8), false);
  assert.equal(inBounds(-1, 0, 8, 8), false);

  assert.equal(chebyshev({ x: 0, y: 0 }, { x: 3, y: 2 }), 3);
  assert.equal(manhattan({ x: 0, y: 0 }, { x: 3, y: 2 }), 5);

  // 角上的四邻只有 2 个，八邻只有 3 个；中心四邻 4 个、八邻 8 个
  assert.equal(neighbors4(idx(0, 0, 5), 5, 5).length, 2);
  assert.equal(neighbors8(idx(0, 0, 5), 5, 5).length, 3);
  assert.equal(neighbors4(idx(2, 2, 5), 5, 5).length, 4);
  assert.equal(neighbors8(idx(2, 2, 5), 5, 5).length, 8);

  // 八邻里恰好 4 个斜向
  const n8 = neighbors8(idx(2, 2, 5), 5, 5);
  assert.equal(n8.filter((n) => n.diag).length, 4);
  assert.equal(n8.filter((n) => !n.diag).length, 4);

  // 范围：切比雪夫半径 1 且排除中心 → 8 格；半径 2 → 24 格
  assert.equal(cellsInRange(10, 10, 5, 5, 1, true).length, 8);
  assert.equal(cellsInRange(10, 10, 5, 5, 2, true).length, 24);
  assert.equal(cellsInRange(10, 10, 5, 5, 1, false).length, 9);

  // 移动代价：正交 2 / 斜向 3 / 碎石 +1
  assert.equal(moveCost(TILE.FLOOR, false), CFG.AP.ORTHO);
  assert.equal(moveCost(TILE.FLOOR, true), CFG.AP.DIAG);
  assert.equal(moveCost(TILE.RUBBLE, false), CFG.AP.ORTHO + CFG.AP.RUBBLE_EXTRA);
  assert.equal(moveCost(TILE.RUBBLE, true), CFG.AP.DIAG + CFG.AP.RUBBLE_EXTRA);

  // makeEnv 参数校验
  assert.throws(() => makeEnv({ w: 0, h: 8, tiles: [] }), /非法的尺寸/);
  assert.throws(() => makeEnv({ w: 2, h: 2, tiles: [0, 0, 0] }), /长度/);
  assert.throws(
    () => makeEnv({ w: 2, h: 2, tiles: [0, 0, 0, 0], units: [unit(1, TEAM.PLAYER, 5, 5)] }),
    /越界/,
  );
});

/* ------------------------------------------------------------------ */
/* B2-02 关卡生成：硬约束                                              */
/* ------------------------------------------------------------------ */

test('B2-02', '关卡生成：尺寸 / 连通性 / 敌人距离 / 撤离区 / 掩体全部满足', () => {
  let checked = 0;
  let fallback = 0;

  for (let floor = 1; floor <= 10; floor++) {
    for (let seed = 1; seed <= 25; seed++) {
      const rng = createRng(seed * 1000 + floor);
      const level = generateLevel({ floor, rng });
      checked++;
      if (!level.generated) fallback++;

      const { ok, errors } = validateLevel(level);
      assert.ok(ok, `floor=${floor} seed=${seed} 非法关卡：${errors.join('; ')}\n${dumpMap(envOf(level))}`);

      // 尺寸
      assert.ok(level.w >= CFG.MAP.MIN && level.w <= CFG.MAP.MAX);
      assert.ok(level.h >= CFG.MAP.MIN && level.h <= CFG.MAP.MAX);
      assert.equal(level.tiles.length, level.w * level.h);

      // 目标类型与撤离区
      assert.equal(level.objective, objectiveForFloor(floor));
      if (level.objective === OBJECTIVE.EXTRACT) {
        assert.ok(level.extraction && level.extraction.length >= 1, '撤离目标必须有撤离区');
        assert.ok(level.extraction.length <= CFG.MAP.EXTRACTION_CELLS_MAX);
      } else {
        assert.equal(level.extraction, null);
      }

      // 敌人数量与编成
      assert.equal(level.enemySpawns.length, enemyCountForFloor(floor));
      for (const e of level.enemySpawns) {
        assert.ok(['grunt', 'marksman', 'heavy'].includes(e.kind), `未知兵种 ${e.kind}`);
        assert.ok(Array.isArray(e.patrol) && e.patrol.length >= 1);
      }

      // 补给
      assert.ok(level.supply.length >= CFG.MAP.SUPPLY_MIN && level.supply.length <= CFG.MAP.SUPPLY_MAX);
      for (const s of level.supply) assert.equal(s.taken, false);

      // 掩体确实存在（否则掩体系统形同虚设）
      const coverCount = level.tiles.filter(
        (t) => t === TILE.WALL || t === TILE.HALF_COVER || t === TILE.FULL_COVER,
      ).length;
      assert.ok(coverCount >= 4, `floor=${floor} seed=${seed} 掩体只有 ${coverCount} 个`);

      // 玩家出生点互相不重叠、且在左侧
      assert.equal(new Set(level.playerSpawns.map((p) => idx(p.x, p.y, level.w))).size, 3);
      for (const p of level.playerSpawns) assert.ok(p.x <= 1, '玩家应出生在最左侧两列');
    }
  }

  assert.equal(checked, 250);
  // 保底地图应当极少出现（随机生成是常态）
  assert.ok(fallback / checked < 0.05, `保底地图比例过高：${fallback}/${checked}`);
});

/* ------------------------------------------------------------------ */
/* B2-03 关卡生成：确定性与稳健性                                      */
/* ------------------------------------------------------------------ */

test('B2-03', '关卡生成：同种子完全一致，不同种子不同，非法输入报错', () => {
  const a = generateLevel({ floor: 3, rng: createRng(42) });
  const b = generateLevel({ floor: 3, rng: createRng(42) });
  assert.deepEqual(a, b, '同种子应生成完全相同的关卡');

  const c = generateLevel({ floor: 3, rng: createRng(43) });
  assert.notDeepEqual(a.tiles, c.tiles);

  // 指定尺寸也合法
  const fixed = generateLevel({ floor: 2, rng: createRng(7), w: 8, h: 12 });
  assert.equal(fixed.w, 8);
  assert.equal(fixed.h, 12);
  assert.ok(validateLevel(fixed).ok, validateLevel(fixed).errors.join('; '));

  // 指定编成
  const custom = generateLevel({
    floor: 5,
    rng: createRng(9),
    roster: [
      { kind: 'heavy', elite: true },
      { kind: 'marksman', elite: false },
    ],
  });
  assert.equal(custom.enemySpawns.length, 2);
  assert.equal(custom.enemySpawns.filter((e) => e.elite).length, 1);
  assert.ok(validateLevel(custom).ok, validateLevel(custom).errors.join('; '));

  assert.throws(() => generateLevel({ floor: 1 }), /需要传入 rng/);

  // 校验器能抓出非法关卡（自证校验器不是摆设）
  const broken = { ...a, tiles: a.tiles.map(() => TILE.WALL) };
  const res = validateLevel(broken);
  assert.equal(res.ok, false);
  assert.ok(res.errors.length > 0);
});

/* ------------------------------------------------------------------ */
/* B2-04 难度曲线                                                      */
/* ------------------------------------------------------------------ */

test('B2-04', '难度曲线：敌人数量单调不减且封顶，兵种按层解锁', () => {
  let prev = 0;
  for (let floor = 1; floor <= 20; floor++) {
    const n = enemyCountForFloor(floor);
    assert.ok(n >= prev, `第 ${floor} 层敌人数量回退：${n} < ${prev}`);
    assert.ok(n <= CFG.DIFFICULTY.MAX_ENEMIES);
    assert.ok(n >= 1);
    prev = n;
  }
  assert.equal(enemyCountForFloor(1), CFG.DIFFICULTY.BASE_ENEMIES);
  assert.equal(enemyCountForFloor(99), CFG.DIFFICULTY.MAX_ENEMIES);

  // 目标类型：奇数歼灭 / 偶数撤离
  assert.equal(objectiveForFloor(1), OBJECTIVE.ELIMINATE);
  assert.equal(objectiveForFloor(2), OBJECTIVE.EXTRACT);
  assert.equal(objectiveForFloor(3), OBJECTIVE.ELIMINATE);

  const rng = createRng(5);
  // 第 1 层只有步枪兵
  for (let i = 0; i < 20; i++) {
    const r1 = enemyRoster(1, rng);
    assert.ok(r1.every((e) => e.kind === 'grunt' && !e.elite));
  }
  // 第 2 层起必有狙击手，第 3 层起必有重装兵
  for (let i = 0; i < 20; i++) {
    const r2 = enemyRoster(2, rng);
    assert.ok(r2.some((e) => e.kind === 'marksman'), '第 2 层应出现狙击手');
    assert.ok(r2.every((e) => e.kind !== 'heavy'), '第 2 层不应有重装兵');

    const r3 = enemyRoster(3, rng);
    assert.ok(r3.some((e) => e.kind === 'marksman'));
    assert.ok(r3.some((e) => e.kind === 'heavy'), '第 3 层应出现重装兵');
  }
  // 第 4 层起至少一个精英
  for (let i = 0; i < 20; i++) {
    const r4 = enemyRoster(4, rng);
    assert.ok(r4.some((e) => e.elite), '第 4 层应出现精英');
  }
  // 编成数量与曲线一致
  for (let floor = 1; floor <= 10; floor++) {
    assert.equal(enemyRoster(floor, rng).length, enemyCountForFloor(floor));
  }
});

/* ------------------------------------------------------------------ */
/* B2-05 A*：最短路正确性（对比暴力 Dijkstra）                         */
/* ------------------------------------------------------------------ */

test('B2-05', 'A*：随机地图上与暴力 Dijkstra 的最短代价完全一致', () => {
  const nav = createNav();
  let compared = 0;

  for (let seed = 1; seed <= 40; seed++) {
    const rng = createRng(seed);
    const level = generateLevel({ floor: 1 + (seed % 4), rng });
    const env = envOf(level);

    // 随机挑 20 对起终点
    for (let k = 0; k < 20; k++) {
      const from = { x: rng.int(level.w), y: rng.int(level.h) };
      const to = { x: rng.int(level.w), y: rng.int(level.h) };
      if (!isPassable(level.tiles, idx(from.x, from.y, level.w))) continue;
      if (!isPassable(level.tiles, idx(to.x, to.y, level.w))) continue;

      const got = nav.findPath(env, from, to, { team: TEAM.PLAYER, ignoreId: 1 });
      const ref = referenceShortest(env, from, to, { team: TEAM.PLAYER, ignoreId: 1 });

      if (ref === null) {
        assert.equal(got.path, null, `seed=${seed} 参考实现无路，A* 却给出路径`);
        assert.equal(got.reason, REASON.NO_PATH);
      } else {
        assert.ok(got.path, `seed=${seed} 参考实现有路（代价 ${ref.cost}），A* 却无路`);
        assert.equal(got.cost, ref.cost, `seed=${seed} 代价不一致\n${dumpMap(env)}`);
        // 注意：不比较路径长度 —— 代价相同的最短路可能步数不同（斜向 3 vs 正交 2+2 之外的组合），
        // 真正的不变量是"代价最小且每一步合法"。
        // 路径首尾正确、相邻、代价自洽
        assert.deepEqual(got.path[0], from);
        assert.deepEqual(got.path[got.path.length - 1], to);
        let sum = 0;
        for (let i = 1; i < got.path.length; i++) {
          const p = got.path[i - 1];
          const q = got.path[i];
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          assert.ok(Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && (dx !== 0 || dy !== 0), '路径必须逐格相邻');
          sum += moveCost(level.tiles[idx(q.x, q.y, level.w)], dx !== 0 && dy !== 0);
        }
        assert.equal(sum, got.cost, '路径代价应等于各步代价之和');
        compared++;
      }
    }
  }

  assert.ok(compared > 300, `有效对比太少：${compared}`);
});

/* ------------------------------------------------------------------ */
/* B2-06 A*：边界情况                                                  */
/* ------------------------------------------------------------------ */

test('B2-06', 'A*：占用 / 不可达 / 越界 / 预算上限 / 碎石代价', () => {
  const nav = createNav();

  // 目标被友军占用 → 拒绝（可穿过但不能停）
  const open = parseMap([
    '.....',
    '.....',
    '.....',
  ]);
  const envFriend = envOf(open, [unit(2, TEAM.PLAYER, 2, 1)]);
  const r1 = nav.findPath(envFriend, { x: 0, y: 1 }, { x: 2, y: 1 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(r1.path, null);
  assert.equal(r1.reason, REASON.CELL_OCCUPIED);

  // AI 可以要求"允许占用终点"（用于逼近）
  const r1b = nav.findPath(envFriend, { x: 0, y: 1 }, { x: 2, y: 1 }, {
    team: TEAM.PLAYER,
    ignoreId: 1,
    allowOccupiedTarget: true,
  });
  assert.ok(r1b.path);
  assert.equal(r1b.cost, 4);

  // 目标被敌军占用 → 同样不能停
  const envEnemy = envOf(open, [unit(9, TEAM.ENEMY, 2, 1)]);
  const r2 = nav.findPath(envEnemy, { x: 0, y: 1 }, { x: 2, y: 1 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(r2.path, null);
  assert.equal(r2.reason, REASON.CELL_OCCUPIED);

  // 敌军挡在唯一通道上 → 无路
  const corridor = parseMap([
    '#.#.#',
    '#.#.#',
    '#.#.#',
  ]);
  // 通道是 x=2 这一列；把敌人放在 (2,1)，从 (2,0) 到 (2,2) 无路
  const envBlocked = envOf(corridor, [unit(9, TEAM.ENEMY, 2, 1)]);
  const r3 = nav.findPath(envBlocked, { x: 2, y: 0 }, { x: 2, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(r3.path, null);
  assert.equal(r3.reason, REASON.NO_PATH);

  // 完全被墙围住 → 无路
  const walled = parseMap([
    '.....',
    '.###.',
    '.#.#.',
    '.###.',
    '.....',
  ]);
  const r4 = nav.findPath(envOf(walled), { x: 0, y: 0 }, { x: 2, y: 2 }, { team: TEAM.PLAYER });
  assert.equal(r4.path, null);
  assert.equal(r4.reason, REASON.NO_PATH);

  // 目标不可通行（墙）→ 无路
  const r5 = nav.findPath(envOf(walled), { x: 0, y: 0 }, { x: 2, y: 1 }, { team: TEAM.PLAYER });
  assert.equal(r5.path, null);
  assert.equal(r5.reason, REASON.NO_PATH);

  // 越界
  const r6 = nav.findPath(envOf(open), { x: 0, y: 0 }, { x: 9, y: 9 }, { team: TEAM.PLAYER });
  assert.equal(r6.path, null);
  assert.equal(r6.reason, REASON.NO_PATH);

  // 起点 == 终点
  const r7 = nav.findPath(envOf(open), { x: 1, y: 1 }, { x: 1, y: 1 }, { team: TEAM.PLAYER });
  assert.deepEqual(r7.path, [{ x: 1, y: 1 }]);
  assert.equal(r7.cost, 0);

  // 节点预算：上限 1 必然超预算，且不会死循环
  const r8 = nav.findPath(envOf(open), { x: 0, y: 0 }, { x: 4, y: 2 }, { team: TEAM.PLAYER, maxExpand: 1 });
  assert.equal(r8.path, null);
  assert.equal(r8.reason, REASON.SEARCH_BUDGET);

  // 碎石更贵：直线 3 格，平地代价 6；全是碎石代价 9
  const rubble = parseMap(['~~~~']);
  const r9 = nav.findPath(envOf(rubble), { x: 0, y: 0 }, { x: 3, y: 0 }, { team: TEAM.PLAYER });
  assert.equal(r9.cost, 3 * (CFG.AP.ORTHO + CFG.AP.RUBBLE_EXTRA));
  const flat = parseMap(['....']);
  const r10 = nav.findPath(envOf(flat), { x: 0, y: 0 }, { x: 3, y: 0 }, { team: TEAM.PLAYER });
  assert.equal(r10.cost, 3 * CFG.AP.ORTHO);

  // 斜向 3 < 正交两格 4：斜向更优
  const r11 = nav.findPath(envOf(open), { x: 0, y: 0 }, { x: 1, y: 1 }, { team: TEAM.PLAYER });
  assert.equal(r11.cost, CFG.AP.DIAG);
});

/* ------------------------------------------------------------------ */
/* B2-07 禁切角                                                        */
/* ------------------------------------------------------------------ */

test('B2-07', 'A*：斜向移动禁止切角（穿墙 / 挤人缝都不行）', () => {
  const nav = createNav();

  // 墙角：斜向穿不过去，只能绕
  const corner = parseMap([
    '..#',
    '...',
    '...',
  ]);
  // (1,0) → (2,1)：斜向需要 (2,0) 与 (1,1)，其中 (2,0) 是墙 → 禁止，只能 (1,0)→(1,1)→(2,1)
  const r1 = nav.findPath(envOf(corner), { x: 1, y: 0 }, { x: 2, y: 1 }, { team: TEAM.PLAYER });
  assert.ok(r1.path, '应当有绕行路径');
  assert.equal(r1.cost, 2 * CFG.AP.ORTHO, `应走两格正交，实际代价 ${r1.cost}`);
  for (let i = 1; i < r1.path.length; i++) {
    const p = r1.path[i - 1];
    const q = r1.path[i];
    const diag = p.x !== q.x && p.y !== q.y;
    if (!diag) continue;
    const s1 = idx(p.x + (q.x - p.x), p.y, corner.w);
    const s2 = idx(p.x, p.y + (q.y - p.y), corner.w);
    assert.ok(isPassable(corner.tiles, s1) && isPassable(corner.tiles, s2), '路径出现了切角');
  }

  // 人缝：两个正交邻格被单位占着 → 不能斜穿
  const gap = parseMap([
    '...',
    '...',
    '...',
  ]);
  const env = envOf(gap, [unit(2, TEAM.PLAYER, 1, 0), unit(3, TEAM.ENEMY, 0, 1)]);
  const r2 = nav.findPath(env, { x: 0, y: 0 }, { x: 1, y: 1 }, { team: TEAM.PLAYER, ignoreId: 1 });
  // (0,0)→(1,1) 斜向被挡（两侧分别是敌军与友军），只能绕 (1,0) 或 (0,1)
  assert.ok(r2.path);
  assert.ok(r2.cost >= 2 * CFG.AP.ORTHO, `不应斜穿人缝，实际代价 ${r2.cost}`);
});

/* ------------------------------------------------------------------ */
/* B2-08 可达范围                                                      */
/* ------------------------------------------------------------------ */

test('B2-08', '可达范围：预算约束 / 与 A* 代价一致 / 区分可停留与仅路过', () => {
  const nav = createNav();
  const map = parseMap([
    '......',
    '.#..#.',
    '......',
    '.~....',
    '......',
  ]);
  const env = envOf(map);
  const budget = 8; // = 4 AP

  const reach = nav.reachable(env, { x: 0, y: 0 }, budget, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.ok(reach.has(idx(0, 0, map.w)), '应包含原地');
  assert.equal(reach.get(idx(0, 0, map.w)).cost, 0);
  assert.equal(reach.get(idx(0, 0, map.w)).stop, true, '原地一定可停留');

  for (const [i, node] of reach) {
    assert.ok(node.cost <= budget, `格子 ${i} 代价 ${node.cost} 超出预算 ${budget}`);
    assert.ok(isPassable(map.tiles, i));
    assert.equal(typeof node.stop, 'boolean');

    // 可停留的格子：与 A* 代价一致、路径存在
    if (!node.stop) continue;
    const cell = cellOf(i, map.w);
    const p = nav.findPath(env, { x: 0, y: 0 }, cell, { team: TEAM.PLAYER, ignoreId: 1 });
    assert.ok(p.path, `可达格 ${i} 却没有路径`);
    assert.equal(p.cost, node.cost, `格子 ${i} 的可达代价与 A* 不一致`);
  }

  // stoppable() 只保留可停留格
  const stop = nav.stoppable(reach);
  assert.equal(stop.size, [...reach].filter(([, n]) => n.stop).length);
  for (const [i, node] of stop) assert.equal(node.stop, true);

  // 预算为 0 → 只有原地
  const zero = nav.reachable(env, { x: 2, y: 2 }, 0, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(zero.size, 1);
  assert.ok(zero.has(idx(2, 2, map.w)));

  // 预算越大可达格越多（单调）
  const small = nav.reachable(env, { x: 0, y: 0 }, 4, { team: TEAM.PLAYER, ignoreId: 1 });
  const large = nav.reachable(env, { x: 0, y: 0 }, 12, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.ok(large.size > small.size);
  for (const i of small.keys()) assert.ok(large.has(i));

  // 被友军占的格：可以路过（保留在结果里以免路径回溯断链），但不能停留
  const envFriend = envOf(map, [unit(2, TEAM.PLAYER, 2, 0)]);
  const reachFriend = nav.reachable(envFriend, { x: 0, y: 0 }, budget, { team: TEAM.PLAYER, ignoreId: 1 });
  const friendCell = idx(2, 0, map.w);
  assert.equal(reachFriend.has(friendCell), true, '路过格必须保留，否则路径回溯会断链');
  assert.equal(reachFriend.get(friendCell).stop, false, '友军占的格不能停留');
  assert.equal(nav.stoppable(reachFriend).has(friendCell), false);

  // 穿过友军的路径仍能正确回溯（回归：曾因丢弃路过格导致路径为 null）
  const through = nav.pathFromReach(envFriend, reachFriend, { x: 0, y: 0 }, { x: 4, y: 0 });
  assert.ok(through, '穿过友军的路径应能回溯');
  assert.deepEqual(through[0], { x: 0, y: 0 });
  assert.deepEqual(through[through.length - 1], { x: 4, y: 0 });

  // pathFromReach 回溯出的路径与 A* 代价一致
  const target = { x: 4, y: 4 };
  const wide = nav.reachable(env, { x: 0, y: 0 }, 24, { team: TEAM.PLAYER, ignoreId: 1 });
  const path = nav.pathFromReach(env, wide, { x: 0, y: 0 }, target);
  assert.ok(path, '应能回溯出路径');
  assert.deepEqual(path[0], { x: 0, y: 0 });
  assert.deepEqual(path[path.length - 1], target);
  const astar = nav.findPath(env, { x: 0, y: 0 }, target, { team: TEAM.PLAYER, ignoreId: 1 });
  let sum = 0;
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1];
    const q = path[i];
    sum += moveCost(map.tiles[idx(q.x, q.y, map.w)], p.x !== q.x && p.y !== q.y);
  }
  assert.equal(sum, astar.cost, '预览路径代价应与实际移动一致（预览即所得）');

  // 不可达格返回 null
  assert.equal(nav.pathFromReach(env, reach, { x: 0, y: 0 }, { x: 1, y: 1 }), null);
});

/* ------------------------------------------------------------------ */
/* B2-09 寻路缓存                                                      */
/* ------------------------------------------------------------------ */

test('B2-09', '寻路缓存：命中复用，版本号变化自动失效', () => {
  const nav = createNav();
  const map = parseMap([
    '....',
    '....',
    '....',
  ]);
  const env = envOf(map);

  const first = nav.findPath(env, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(nav.stats.misses, 1);
  const second = nav.findPath(env, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(nav.stats.hits, 1);
  assert.deepEqual(second.path, first.path);

  // 占位版本变化 → 重新计算
  const env2 = envOf(map, [], { occupancyVersion: 1 });
  nav.findPath(env2, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(nav.stats.misses, 2);

  // 地形版本变化 → 重新计算
  const env3 = envOf(map, [], { tilesVersion: 1 });
  nav.findPath(env3, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(nav.stats.misses, 3);

  // 不同阵营不共享缓存
  nav.findPath(env, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.ENEMY, ignoreId: 1 });
  assert.equal(nav.stats.misses, 4);

  assert.ok(nav.stats.entries > 0, '缓存应有条目');
  nav.invalidate();
  assert.equal(nav.stats.entries, 0);

  // invalidate 之后重新计算
  nav.findPath(env, { x: 0, y: 0 }, { x: 3, y: 2 }, { team: TEAM.PLAYER, ignoreId: 1 });
  assert.equal(nav.stats.misses, 5);
});

/* ------------------------------------------------------------------ */
/* B2-10 视线：挡 / 不挡 / 探身                                        */
/* ------------------------------------------------------------------ */

test('B2-10', '视线：整排墙挡、单点障碍可探身绕过、半掩体不挡、严格对称', () => {
  const los = createLos();

  // 空旷：通
  const open = parseMap([
    '.....',
    '.....',
    '.....',
  ]);
  assert.equal(los.hasLOS(envOf(open), { x: 0, y: 0 }, { x: 4, y: 2 }), true);

  // 整排墙：无论怎么探身都过不去 → 挡
  const barrier = parseMap([
    '.....',
    '#####',
    '.....',
  ]);
  const envBarrier = envOf(barrier);
  assert.equal(los.hasLOS(envBarrier, { x: 2, y: 0 }, { x: 2, y: 2 }), false, '整排墙必须挡住');
  assert.equal(los.hasLOS(envBarrier, { x: 0, y: 0 }, { x: 4, y: 2 }), false);
  assert.equal(los.hasLOS(envBarrier, { x: 0, y: 0 }, { x: 0, y: 2 }), false);

  // 封闭房间：挡
  const room = parseMap([
    '.....',
    '.###.',
    '.#.#.',
    '.###.',
    '.....',
  ]);
  assert.equal(los.hasLOS(envOf(room), { x: 0, y: 0 }, { x: 2, y: 2 }), false);

  // 半掩体不挡视线
  const half = parseMap([
    '..h..',
    '..h..',
    '..h..',
  ]);
  assert.equal(los.hasLOS(envOf(half), { x: 0, y: 1 }, { x: 4, y: 1 }), true);

  // 单点墙柱：探身可以绕过（这正是"贴墙角能打出去"的手感）
  const pillar = parseMap([
    '.....',
    '..#..',
    '.....',
  ]);
  const envPillar = envOf(pillar);
  assert.equal(los.hasLOS(envPillar, { x: 2, y: 0 }, { x: 2, y: 2 }), true, '隔着单点墙柱应可探身射击');
  assert.equal(los.hasLOS(envPillar, { x: 2, y: 2 }, { x: 2, y: 0 }), true, '视线必须对称');
  assert.equal(los.hasLOS(envPillar, { x: 0, y: 1 }, { x: 4, y: 1 }), true);

  // 贴着墙角的攻击者可以探身打出去
  const peek2 = parseMap([
    '.#...',
    '.....',
  ]);
  assert.equal(los.hasLOS(envOf(peek2), { x: 0, y: 0 }, { x: 4, y: 1 }), true);

  // 越界 / 同格
  assert.equal(los.hasLOS(envOf(open), { x: 0, y: 0 }, { x: 9, y: 9 }), false);
  assert.equal(los.hasLOS(envOf(open), { x: 1, y: 1 }, { x: 1, y: 1 }), true);

  // explain 能指出直连被谁挡住
  const ex = los.explain(envBarrier, { x: 2, y: 0 }, { x: 2, y: 2 });
  assert.ok(ex.blockedBy !== null);
  assert.equal(ex.cells.length, 1);

  // 额外阻挡（烟雾）：整片封住（除两端外全是烟）→ 挡住；版本变化后缓存失效
  const smoke = new Set();
  for (let i = 0; i < open.w * open.h; i++) {
    if (i !== idx(0, 1, open.w) && i !== idx(4, 1, open.w)) smoke.add(i);
  }
  const envSmoke = envOf(open, [], { extraBlockers: smoke, losVersion: 1 });
  assert.equal(los.hasLOS(envSmoke, { x: 0, y: 1 }, { x: 4, y: 1 }), false, '烟雾应挡住视线');
  assert.ok(los.explain(envSmoke, { x: 0, y: 1 }, { x: 4, y: 1 }).blockedBy !== null);
  const envNoSmoke = envOf(open, [], { extraBlockers: new Set(), losVersion: 2 });
  assert.equal(los.hasLOS(envNoSmoke, { x: 0, y: 1 }, { x: 4, y: 1 }), true, '版本变化后缓存应失效');
});

/* ------------------------------------------------------------------ */
/* B2-11 视线：与参考实现逐格一致                                      */
/* ------------------------------------------------------------------ */

test('B2-11', '视线：随机地图上与参考实现逐对一致，且严格对称', () => {
  const los = createLos();
  let pairs = 0;
  let visible = 0;

  for (let seed = 1; seed <= 12; seed++) {
    const rng = createRng(seed * 77);
    const level = generateLevel({ floor: 1 + (seed % 3), rng });
    const env = envOf(level);

    for (let a = 0; a < level.w * level.h; a++) {
      for (let b = a + 1; b < level.w * level.h; b++) {
        const ca = cellOf(a, level.w);
        const cb = cellOf(b, level.w);
        const got = los.hasLOS(env, ca, cb);
        const ref = referenceLOS(env, ca, cb);
        assert.equal(got, ref, `seed=${seed} (${ca.x},${ca.y})-(${cb.x},${cb.y}) 与参考实现不一致`);
        // 对称性
        assert.equal(los.hasLOS(env, cb, ca), got, '视线必须对称');
        pairs++;
        if (got) visible++;
      }
    }
  }

  assert.ok(pairs > 5000, `对比对数太少：${pairs}`);
  // 视线既不应全通也不应全挡（说明测试有意义）
  assert.ok(visible > 0 && visible < pairs, `可见比例异常：${visible}/${pairs}`);
});

/* ------------------------------------------------------------------ */
/* B2-12 掩体判定                                                      */
/* ------------------------------------------------------------------ */

test('B2-12', '掩体：朝向生效、半/全等级、侧袭判定', () => {
  // 目标在 (2,2)，北侧 (2,1) 是全掩体
  const map = parseMap([
    '.....',
    '..F..',
    '.....',
    '.....',
    '.....',
  ]);
  const env = envOf(map);
  const target = { x: 2, y: 2 };

  assert.deepEqual(coverAround(env, target), { N: 'full', E: 'none', S: 'none', W: 'none' });
  assert.equal(hasAnyCover(env, target), true);

  // 正北攻击者：全掩体生效
  assert.equal(coverAgainst(env, target, { x: 2, y: 0 }), 'full');
  // 东北 45°：仍在锥内
  assert.equal(coverAgainst(env, target, { x: 4, y: 0 }), 'full');
  // 正东 / 正南 / 西南：掩体不生效 → 侧袭
  assert.equal(coverAgainst(env, target, { x: 4, y: 2 }), 'none');
  assert.equal(coverAgainst(env, target, { x: 2, y: 4 }), 'none');
  assert.equal(coverAgainst(env, target, { x: 0, y: 4 }), 'none');
  assert.equal(isFlanked(env, target, { x: 4, y: 2 }), true, '贴掩体但被打侧面 = 侧袭');
  assert.equal(isFlanked(env, target, { x: 2, y: 0 }), false, '正面打不算侧袭');

  // 完全没有掩体 → 不算侧袭（没有掩体可绕）
  const open = parseMap(['.....', '.....']);
  assert.equal(isFlanked(envOf(open), { x: 2, y: 1 }, { x: 4, y: 1 }), false);

  // 半掩体
  const half = parseMap([
    '.....',
    '..h..',
    '.....',
  ]);
  assert.equal(coverAgainst(envOf(half), { x: 2, y: 2 }, { x: 2, y: 0 }), 'half');

  // 多个方向取最高等级
  const both = parseMap([
    '.....',
    '..h..',
    '...F.',
    '.....',
  ]);
  // 目标 (2,2)：北 (2,1) = h（半），东 (3,2) = F（全）
  const envBoth = envOf(both);
  assert.deepEqual(coverAround(envBoth, { x: 2, y: 2 }), { N: 'half', E: 'full', S: 'none', W: 'none' });
  assert.equal(coverAgainst(envBoth, { x: 2, y: 2 }, { x: 2, y: 0 }), 'half');
  assert.equal(coverAgainst(envBoth, { x: 2, y: 2 }, { x: 4, y: 2 }), 'full');
  // 东北 45°：两个方向都落在锥内 → 取最高
  assert.equal(coverAgainst(envBoth, { x: 2, y: 2 }, { x: 4, y: 0 }), 'full');
  // 西南：两个方向都不生效 → 侧袭
  assert.equal(coverAgainst(envBoth, { x: 2, y: 2 }, { x: 0, y: 4 }), 'none');
  assert.equal(isFlanked(envBoth, { x: 2, y: 2 }, { x: 0, y: 4 }), true);

  // 墙也提供全掩体
  const wallCover = parseMap([
    '.....',
    '..#..',
    '.....',
  ]);
  assert.equal(coverAgainst(envOf(wallCover), { x: 2, y: 2 }, { x: 2, y: 0 }), 'full');

  // 分数
  assert.equal(coverScore('none'), 0);
  assert.equal(coverScore('half'), 0.5);
  assert.equal(coverScore('full'), 1);
});

/* ------------------------------------------------------------------ */
/* B2-13 掩体质量（AI 选位）                                           */
/* ------------------------------------------------------------------ */

test('B2-13', '掩体质量：掩体越多越高，暴露格为 0', () => {
  const map = parseMap([
    '.......',
    '.F...F.',
    '.......',
    '.F...F.',
    '.......',
  ]);
  const env = envOf(map);
  const threats = [{ x: 0, y: 0 }, { x: 6, y: 0 }];

  // 开阔格：两个威胁方向都没有掩体
  const openCell = { x: 3, y: 2 };
  assert.equal(coverQuality(env, openCell, threats), 0);

  // 掩体夹在中间：两侧威胁都被挡
  const covered = { x: 3, y: 1 }; // 北侧 (3,0) 空，南侧 (3,2) 空 —— 实际没掩体
  assert.equal(coverQuality(env, covered, threats), 0);

  // (2,2)：西北 (1,1) 是 F？—— 用明确的格子：目标 (2,1) 的北邻是 (2,0) 空，西邻 (1,1) 是 F
  const west = { x: 2, y: 1 };
  const q = coverQuality(env, west, threats);
  assert.ok(q > 0, '贴着掩体的格子质量应大于 0');
  assert.ok(q <= 1);

  // 双掩体格质量高于单掩体格（威胁来自正北）
  const map2 = parseMap([
    '.....',
    '.Fh..',
    '.....',
  ]);
  const env2 = envOf(map2);
  const t = [{ x: 1, y: 0 }, { x: 2, y: 0 }];
  // (1,2)：北邻 (1,1) = F → 全掩体
  const full = coverQuality(env2, { x: 1, y: 2 }, t);
  // (2,2)：北邻 (2,1) = h → 半掩体
  const halfOnly = coverQuality(env2, { x: 2, y: 2 }, t);
  assert.equal(full, 1);
  assert.equal(halfOnly, 0.5);
  assert.ok(full > halfOnly, `全掩体应优于半掩体：${full} vs ${halfOnly}`);

  // 没有威胁 → 0
  assert.equal(coverQuality(env, openCell, []), 0);
  assert.equal(coverQuality(env, openCell, null), 0);
});

/* ------------------------------------------------------------------ */
/* B2-14 视野与威胁范围                                                */
/* ------------------------------------------------------------------ */

test('B2-14', '视野与威胁范围：半径 / 遮挡 / 多单位并集 / 危险区正确', () => {
  const los = createLos();
  const nav = createNav();

  /* ---- 开阔图：半径与并集 ---- */
  const map = parseMap([
    '.......',
    '.......',
    '.......',
    '.......',
    '.......',
  ]);
  const env = envOf(map);

  // 半径限制：半径 1 只能看到周围一圈（自身 + 3 格）
  const near = visibleFrom(env, { x: 0, y: 0 }, 1, los);
  assert.equal(near.size, 4);
  assert.ok(near.has(idx(0, 0, map.w)));
  assert.equal(near.has(idx(3, 0, map.w)), false, '半径外不可见');

  // 半径不足（视线本身是通的）
  assert.equal(canSee(env, { x: 0, y: 0 }, { x: 6, y: 0 }, 3, los), false);
  assert.equal(canSee(env, { x: 0, y: 0 }, { x: 6, y: 0 }, 9, los), true);

  // 多单位并集
  const flags = computeVisible(env, [{ x: 0, y: 0 }, { x: 6, y: 4 }], 2, los);
  assert.equal(flags[idx(0, 0, map.w)], 1);
  assert.equal(flags[idx(6, 4, map.w)], 1);
  assert.equal(flags[idx(3, 2, map.w)], 0, '两个观察者半径都够不到');

  /* ---- 整排墙：遮挡 ---- */
  const barrier = parseMap([
    '.......',
    '#######',
    '.......',
  ]);
  const envB = envOf(barrier);
  assert.equal(canSee(envB, { x: 0, y: 0 }, { x: 6, y: 2 }, 9, los), false);
  assert.equal(canSee(envB, { x: 3, y: 0 }, { x: 3, y: 2 }, 9, los), false);

  // 威胁范围：敌人 (0,0)，满 AP 预算 12，射程 3 —— 墙另一侧不该出现在危险区
  const threat = threatCells(envB, { x: 0, y: 0 }, {
    nav,
    los,
    range: 3,
    budget: 12,
    team: TEAM.ENEMY,
    ignoreId: 5,
  });
  assert.ok(threat.size > 0);
  assert.ok(threat.has(idx(0, 0, barrier.w)), '自身格应在内');
  for (const t of threat) {
    assert.equal(Math.floor(t / barrier.w), 0, '墙另一侧不应被威胁');
  }

  /* ---- 危险区：逐格复核（开阔图上跑满） ---- */
  const full = threatCells(env, { x: 0, y: 0 }, {
    nav,
    los,
    range: 3,
    budget: 12,
    team: TEAM.ENEMY,
    ignoreId: 5,
  });
  const reach = nav.reachable(env, { x: 0, y: 0 }, 12, { team: TEAM.ENEMY, ignoreId: 5 });

  // 每个威胁格都必须"存在某个可达格，射程内且有视线"
  for (const t of full) {
    const tc = cellOf(t, map.w);
    let justified = false;
    for (const r of reach.keys()) {
      const rc = cellOf(r, map.w);
      if (chebyshev(rc, tc) <= 3 && los.hasLOS(env, rc, tc)) {
        justified = true;
        break;
      }
    }
    assert.ok(justified, `威胁格 (${tc.x},${tc.y}) 找不到对应的射击位`);
  }

  // 反向：可达格射程内且有视线、且站得了人的格子必须都在威胁范围内（不能漏报）
  for (const r of reach.keys()) {
    const rc = cellOf(r, map.w);
    for (const i of cellsInRange(map.w, map.h, rc.x, rc.y, 3, false)) {
      if (!isPassable(map.tiles, i)) continue;
      const tc = cellOf(i, map.w);
      if (los.hasLOS(env, rc, tc)) {
        assert.ok(full.has(i), `漏报威胁格 (${tc.x},${tc.y})`);
      }
    }
  }

  // 预算为 0：只能原地开火
  const still = threatCells(env, { x: 0, y: 0 }, {
    nav,
    los,
    range: 3,
    budget: 0,
    team: TEAM.ENEMY,
    ignoreId: 5,
  });
  assert.ok(still.size < full.size);
  assert.ok(still.has(idx(0, 0, map.w)));

  // 洪水填充工具
  const flood = floodReachable(barrier.w, barrier.h, barrier.tiles, idx(0, 0, barrier.w));
  assert.equal(flood[idx(0, 0, barrier.w)], 1);
  assert.equal(flood[idx(3, 1, barrier.w)], 0, '墙不可达');
  assert.equal(flood[idx(6, 2, barrier.w)], 0, '墙另一侧不可达');
});
