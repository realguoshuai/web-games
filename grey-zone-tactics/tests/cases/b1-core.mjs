/**
 * B1 用例：核心基础设施。
 * 覆盖 事件总线 / 可复现随机 / 状态机 / 状态仓库 / 配置自洽 / 静态引用 / 零 DOM 依赖。
 */

import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { assert, ROOT, test } from '../harness.mjs';
import * as config from '../../src/config.js';
import { ALL_ASSET_PATHS } from '../../src/ui/assets.js';
import { createBus } from '../../src/core/events.js';
import { createRng, normalizeSeed } from '../../src/core/rng.js';
import { createFsm, PREVIOUS } from '../../src/core/fsm.js';
import { createStore, createDefaultState } from '../../src/core/store.js';

/* B1-01 事件总线：基本订阅 / 取消 / 一次性                             */
/* ------------------------------------------------------------------ */

test('B1-01', '事件总线：on/off/once/emit 行为正确', () => {
  const bus = createBus();
  const log = [];

  const offA = bus.on('ping', (p) => log.push(`a:${p}`));
  bus.on('ping', (p) => log.push(`b:${p}`));
  bus.once('ping', (p) => log.push(`once:${p}`));

  assert.equal(bus.count('ping'), 3);
  assert.equal(bus.emit('ping', 1), 3);
  assert.deepEqual(log, ['a:1', 'b:1', 'once:1']);

  // once 已自动移除
  assert.equal(bus.count('ping'), 2);
  log.length = 0;
  bus.emit('ping', 2);
  assert.deepEqual(log, ['a:2', 'b:2']);

  // off 函数与 bus.off 等价
  offA();
  assert.equal(bus.count('ping'), 1);
  log.length = 0;
  bus.emit('ping', 3);
  assert.deepEqual(log, ['b:3']);

  // 无人订阅时返回 0，不抛错
  assert.equal(bus.emit('nobody'), 0);
  assert.equal(bus.off('nobody', () => {}), false);

  // handler 非函数应立刻报错（早暴露）
  assert.throws(() => bus.on('x', 123), TypeError);
});

/* ------------------------------------------------------------------ */
/* B1-02 事件总线：emit 期间增删订阅 / 订阅者抛错隔离                  */
/* ------------------------------------------------------------------ */

test('B1-02', '事件总线：emit 期间增删订阅安全，订阅者异常不吞不中断', () => {
  const bus = createBus();
  const log = [];

  const offB = bus.on('e', () => {
    log.push('b');
    offB();               // 在回调里取消自己
    bus.on('e', () => log.push('late')); // 在回调里新增订阅
  });
  bus.on('e', () => log.push('c'));

  bus.emit('e');
  // 遍历快照：新增的 late 这次不触发，c 仍然触发
  assert.deepEqual(log, ['b', 'c']);

  log.length = 0;
  bus.emit('e');
  assert.deepEqual(log, ['c', 'late']);

  // 订阅者抛错：其它订阅者仍执行，最终抛出带 cause 的错误
  const bus2 = createBus();
  const seen = [];
  bus2.on('boom', () => {
    throw new Error('订阅者炸了');
  });
  bus2.on('boom', () => seen.push('still-run'));

  assert.throws(
    () => bus2.emit('boom'),
    (err) => err.message.includes('boom') && err.cause?.message === '订阅者炸了',
  );
  assert.deepEqual(seen, ['still-run']);
});

/* ------------------------------------------------------------------ */
/* B1-03 随机数：可复现                                                */
/* ------------------------------------------------------------------ */

test('B1-03', '随机数：同种子序列一致，不同种子不同', () => {
  const a = createRng(12345);
  const b = createRng(12345);
  const c = createRng(54321);

  const seqA = Array.from({ length: 20 }, () => a.next());
  const seqB = Array.from({ length: 20 }, () => b.next());
  const seqC = Array.from({ length: 20 }, () => c.next());

  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);

  // 值域 [0,1)
  for (const v of seqA) {
    assert.ok(v >= 0 && v < 1, `next() 越界: ${v}`);
  }

  // 字符串种子也能用，且稳定
  assert.equal(normalizeSeed('灰区战术'), normalizeSeed('灰区战术'));
  assert.notEqual(normalizeSeed('a'), normalizeSeed('b'));
});

/* ------------------------------------------------------------------ */
/* B1-04 随机数：分布接口边界                                          */
/* ------------------------------------------------------------------ */

test('B1-04', '随机数：int/range/chance/pick/shuffle 边界正确', () => {
  const rng = createRng(7);

  for (let i = 0; i < 200; i++) {
    const v = rng.int(5);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 5, `int(5) 越界: ${v}`);
  }
  // 非法 n 不死循环
  assert.equal(rng.int(0), 0);
  assert.equal(rng.int(-3), 0);
  assert.equal(rng.int(NaN), 0);

  // range 闭区间，且 max<min 时自动交换
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const v = rng.range(3, 5);
    assert.ok(v >= 3 && v <= 5, `range(3,5) 越界: ${v}`);
    seen.add(v);
  }
  assert.deepEqual([...seen].sort(), [3, 4, 5]);
  assert.equal(rng.range(5, 3) >= 3 && rng.range(5, 3) <= 5, true);

  // chance 极值
  assert.equal(rng.chance(0), false);
  assert.equal(rng.chance(-10), false);
  assert.equal(rng.chance(100), true);
  assert.equal(rng.chance(150), true);

  // pick
  assert.equal(rng.pick(['only']), 'only');
  assert.throws(() => rng.pick([]), /数组为空/);

  // shuffle：返回排列，且不改原数组
  const src = [1, 2, 3, 4, 5, 6];
  const out = rng.shuffle(src);
  assert.deepEqual(src, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...out].sort((x, y) => x - y), src);
});

/* ------------------------------------------------------------------ */
/* B1-05 随机数：状态存取与 fork                                        */
/* ------------------------------------------------------------------ */

test('B1-05', '随机数：getState/setState 可恢复序列，fork 互不干扰', () => {
  const rng = createRng(99);
  rng.next();
  rng.next();
  const saved = rng.getState();

  const expect = [rng.next(), rng.next(), rng.next()];

  const restored = createRng(1);
  restored.setState(saved);
  const actual = [restored.next(), restored.next(), restored.next()];
  assert.deepEqual(actual, expect);

  // fork 出的子序列与母序列互不影响
  const parent = createRng(2024);
  const child = parent.fork('ai');
  const parentBefore = parent.getState().s;
  child.next();
  child.next();
  assert.equal(parent.getState().s, parentBefore, 'fork 不应推进母序列');

  // 同标签 + 同母状态 → 同一个子序列（可复现）
  const seqOf = (label) => {
    const r = createRng(2024).fork(label);
    return Array.from({ length: 5 }, () => r.next());
  };
  assert.deepEqual(seqOf('ai'), seqOf('ai'));
  assert.notDeepEqual(seqOf('ai'), seqOf('map'));
});

/* ------------------------------------------------------------------ */
/* B1-06 状态机：合法 / 非法转移与钩子顺序                             */
/* ------------------------------------------------------------------ */

test('B1-06', '状态机：非法转移被拒绝且不抛异常，钩子顺序正确', () => {
  const log = [];
  const fsm = createFsm(
    {
      a: {
        to: { go: 'b' },
        onEnter: (_c, { from, payload }) => log.push(`enter:a(from=${from},p=${payload})`),
        onExit: (_c, { to }) => log.push(`exit:a(to=${to})`),
      },
      b: {
        to: { back: 'a', self: 'b' },
        onEnter: (_c, { from }) => log.push(`enter:b(from=${from})`),
        onExit: () => log.push('exit:b'),
        onUpdate: (_c, dt) => log.push(`update:b(${dt})`),
      },
    },
    'a',
  );

  fsm.start();
  assert.deepEqual(log, ['enter:a(from=null,p=undefined)']);

  // 非法转移：返回 false，状态与日志都不变
  log.length = 0;
  assert.equal(fsm.can('nope'), false);
  assert.equal(fsm.send('nope'), false);
  assert.equal(fsm.state, 'a');
  assert.deepEqual(log, []);

  // 合法转移：onExit → onEnter
  assert.equal(fsm.can('go'), true);
  assert.equal(fsm.send('go', 42), true);
  assert.equal(fsm.state, 'b');
  assert.deepEqual(log, ['exit:a(to=b)', 'enter:b(from=a)']);

  // update 只作用于当前状态
  log.length = 0;
  fsm.update(16);
  assert.deepEqual(log, ['update:b(16)']);

  // 自转移：只跑 onEnter，不改 previous
  log.length = 0;
  assert.equal(fsm.send('self'), true);
  assert.deepEqual(log, ['enter:b(from=b)']);
  assert.equal(fsm.previous, 'a');

  // 转移历史
  assert.deepEqual(fsm.history, [{ from: 'a', to: 'b', event: 'go' }]);

  // 未定义的状态做初始值应报错
  assert.throws(() => createFsm({ a: {} }, 'zzz'), /未定义/);
});

/* ------------------------------------------------------------------ */
/* B1-07 状态机：动态转移目标 / force / 监听                           */
/* ------------------------------------------------------------------ */

test('B1-07', '状态机：@previous 返回上一状态、动态目标、force、转移监听', () => {
  const ctx = { dynamicTarget: 'title' };
  const seen = [];
  const fsm = createFsm(
    {
      title: { to: { openSettings: 'settings', openTutorial: 'tutorial', jump: () => ctx.dynamicTarget } },
      settings: { to: { back: PREVIOUS } },
      tutorial: { to: { close: PREVIOUS } },
      battle: { to: { openSettings: 'settings' } },
    },
    'title',
    ctx,
  );
  fsm.onTransition((t) => seen.push(`${t.from}->${t.to}:${t.event}`));
  fsm.start();

  // 从标题进设置，返回应回到标题
  fsm.send('openSettings');
  assert.equal(fsm.state, 'settings');
  fsm.send('back');
  assert.equal(fsm.state, 'title');

  // 从战斗进设置，返回应回到战斗
  fsm.force('battle');
  fsm.send('openSettings');
  assert.equal(fsm.state, 'settings');
  fsm.send('back');
  assert.equal(fsm.state, 'battle');

  // 教程同理
  fsm.force('title');
  fsm.send('openTutorial');
  assert.equal(fsm.state, 'tutorial');
  fsm.send('close');
  assert.equal(fsm.state, 'title');

  // 动态目标：合法则转移
  ctx.dynamicTarget = 'battle';
  assert.equal(fsm.send('jump'), true);
  assert.equal(fsm.state, 'battle');

  // 动态目标算出的状态不存在 → 非法转移，状态不变
  ctx.dynamicTarget = 'ghost';
  assert.equal(fsm.send('jump'), false);
  assert.equal(fsm.state, 'battle');

  // @previous 但没有上一个状态 → 非法转移
  const lonely = createFsm({ only: { to: { back: PREVIOUS } } }, 'only');
  lonely.start();
  assert.equal(lonely.send('back'), false);
  assert.equal(lonely.state, 'only');

  // force 到未定义状态应报错
  assert.throws(() => fsm.force('ghost'), /未定义/);

  // 历史有上限，不会无界增长
  fsm.force('title');
  for (let i = 0; i < 200; i++) {
    fsm.send('openSettings');
    fsm.send('back');
  }
  assert.ok(fsm.history.length <= 50, `history 长度失控: ${fsm.history.length}`);

  assert.ok(seen.some((s) => s.includes('title->settings:openSettings')));
});

/* ------------------------------------------------------------------ */
/* B1-08 状态仓库：唯一写入口与广播                                    */
/* ------------------------------------------------------------------ */

test('B1-08', '状态仓库：mutate 广播、replaceState/reset、snapshot 独立', () => {
  const store = createStore();
  const events = [];
  store.on('state:changed', (e) => events.push(e.reason));

  assert.equal(store.revision, 0);
  store.mutate((s) => {
    s.run.floor = 3;
  }, 'test');
  assert.equal(store.get().run.floor, 3);
  assert.equal(store.revision, 1);
  assert.deepEqual(events, ['test']);

  // snapshot 是深拷贝，改它不影响真实状态
  const snap = store.snapshot();
  snap.run.floor = 99;
  assert.equal(store.get().run.floor, 3);

  // replaceState 会重置临时状态
  store.setTransient({ selectedUnitId: 7 });
  assert.equal(store.getTransient().selectedUnitId, 7);
  const next = createDefaultState();
  next.run.floor = 5;
  store.replaceState(next);
  assert.equal(store.get().run.floor, 5);
  assert.equal(store.getTransient().selectedUnitId, null);

  // reset 回到默认
  store.reset('bye');
  assert.equal(store.get().run.floor, 1);
  assert.ok(events.includes('bye'));

  // 参数校验
  assert.throws(() => store.mutate('not a function'), TypeError);
  assert.throws(() => store.setTransient(null), TypeError);
});

/* ------------------------------------------------------------------ */
/* B1-09 状态仓库：临时状态不进存档、缓存版本号                        */
/* ------------------------------------------------------------------ */

test('B1-09', '状态仓库：transient 不污染存档，bumpVersion 生效', () => {
  const store = createStore();
  const before = JSON.stringify(store.get());

  store.setTransient({ inputMode: 'targetAttack', lastSeq: 12, inputLocked: false });
  store.bumpVersion('tiles');
  store.bumpVersion('occupancy');
  store.bumpVersion('occupancy');

  assert.equal(JSON.stringify(store.get()), before, '临时状态不应进入 GameState');
  assert.equal(store.getTransient().tilesVersion, 1);
  assert.equal(store.getTransient().occupancyVersion, 2);

  const invalidated = [];
  store.on('cache:invalidated', (e) => invalidated.push(e.kind));
  store.bumpVersion('tiles');
  assert.deepEqual(invalidated, ['tiles']);
  assert.throws(() => store.bumpVersion('nope'), /未知类型/);

  // 默认临时状态：输入锁默认开启（BOOT 阶段不该接受指令）
  const fresh = createStore();
  assert.equal(fresh.getTransient().inputLocked, true);
  assert.equal(fresh.getTransient().lastSeq, 0);
});

/* ------------------------------------------------------------------ */
/* B1-10 状态可 JSON 序列化（存档前提）                                */
/* ------------------------------------------------------------------ */

test('B1-10', 'GameState 可完整 JSON 序列化并还原', () => {
  const store = createStore();
  store.mutate((s) => {
    s.meta.runId = 'gzt-test';
    s.run.upgrades.push('hp+1', 'ap+1');
    s.run.stats.kills = 4;
    s.settings.animSpeed = 2;
    s.battle = {
      floor: 1,
      w: 8,
      h: 8,
      tiles: new Array(64).fill(0),
      units: [{ id: 1, team: 'player', x: 0, y: 0, hp: 10 }],
      turn: 1,
    };
  }, 'test');

  const json = JSON.stringify(store.get());
  const back = JSON.parse(json);
  assert.deepEqual(back, store.get());
  assert.equal(back.run.upgrades.length, 2);

  // 恢复后仍是合法状态
  const store2 = createStore(back);
  assert.equal(store2.get().run.stats.kills, 4);
  assert.equal(store2.get().battle.units[0].hp, 10);
});

/* ------------------------------------------------------------------ */
/* B1-11 配置自洽                                                      */
/* ------------------------------------------------------------------ */

test('B1-11', '配置自洽：地形表 / AP / 命中率 / 掩体 / AI 权重', () => {
  const { TILE, TILE_INFO, CFG, COVER_RANK, SCHEMA_VERSION, SAVE_KEY, CORRUPT_KEY } = config;

  // 每个地形都有属性，且取值合法
  const tileValues = Object.values(TILE);
  assert.equal(new Set(tileValues).size, tileValues.length, 'TILE 值必须唯一');
  for (const v of tileValues) {
    const info = TILE_INFO[v];
    assert.ok(info, `TILE ${v} 缺少 TILE_INFO`);
    assert.ok(['none', 'half', 'full'].includes(info.cover));
    // 不可通行的格子要么挡视线要么是掩体，二者必居其一（否则是纯装饰，浪费地形）
    if (!info.passable) {
      assert.ok(info.blocksLos || info.cover !== 'none', `TILE ${v} 既不挡视线也不是掩体`);
    }
  }
  // 半掩体不挡视线、全掩体挡视线（探身规则的前提）
  assert.equal(TILE_INFO[TILE.HALF_COVER].blocksLos, false);
  assert.equal(TILE_INFO[TILE.WALL].blocksLos, true);
  assert.equal(TILE_INFO[TILE.FULL_COVER].blocksLos, true);
  assert.ok(COVER_RANK.none < COVER_RANK.half && COVER_RANK.half < COVER_RANK.full);

  // AP：整数、斜向更贵、碎石更贵
  assert.ok(Number.isInteger(CFG.AP.ORTHO) && Number.isInteger(CFG.AP.DIAG));
  assert.ok(CFG.AP.DIAG > CFG.AP.ORTHO, '斜向应贵于正交');
  assert.ok(CFG.AP.RUBBLE_EXTRA > 0);
  assert.ok(Number.isInteger(CFG.AP.PLAYER_MAX) && CFG.AP.PLAYER_MAX > 0);

  // 命中率上下限
  assert.ok(CFG.COMBAT.HIT_MIN > 0 && CFG.COMBAT.HIT_MIN < CFG.COMBAT.HIT_MAX);
  assert.ok(CFG.COMBAT.HIT_MAX < 100, '命中率必须留出失手空间');
  assert.ok(CFG.COMBAT.CRIT_MULT > 1);

  // 掩体修正递增
  assert.equal(CFG.COVER_MOD.none, 0);
  assert.ok(CFG.COVER_MOD.half > 0 && CFG.COVER_MOD.full > CFG.COVER_MOD.half);
  assert.ok(CFG.SMOKE_COVER_MOD <= CFG.COVER_MOD.half);

  // AI 权重齐全且暴露度为正（扣分项）
  const w = CFG.AI.WEIGHTS;
  for (const key of ['DMG', 'KILL', 'FOCUS', 'FLANK', 'COVER', 'EXPOSE', 'RANGE', 'OBJ', 'MOVE', 'FLEE']) {
    assert.ok(Number.isFinite(w[key]), `缺少 AI 权重 ${key}`);
  }
  assert.ok(w.EXPOSE > 0 && w.COVER > 0);

  // 难度曲线
  assert.ok(CFG.DIFFICULTY.MAX_ENEMIES >= CFG.DIFFICULTY.BASE_ENEMIES);
  assert.ok(CFG.DIFFICULTY.MARKSMAN_FROM >= 1 && CFG.DIFFICULTY.HEAVY_FROM >= CFG.DIFFICULTY.MARKSMAN_FROM);
  assert.ok(CFG.MAP.MIN >= 8 && CFG.MAP.MAX <= 12 && CFG.MAP.MIN < CFG.MAP.MAX);

  // 动画速度档位
  assert.deepEqual([...CFG.ANIM.SPEEDS], [1, 2, 4]);

  // 存档键
  assert.equal(SCHEMA_VERSION, 1);
  assert.ok(SAVE_KEY.length > 0 && CORRUPT_KEY.length > 0 && SAVE_KEY !== CORRUPT_KEY);

  // 原因码文案齐全
  for (const code of Object.values(config.REASON)) {
    assert.ok(config.REASON_TEXT[code], `原因码 ${code} 缺少提示文案`);
  }
});

/* ------------------------------------------------------------------ */
/* B1-12 静态引用完整                                                  */
/* ------------------------------------------------------------------ */

test('B1-12', 'index.html 引用的本地 css/js 均存在', () => {
  const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const local = refs.filter((r) => !/^(https?:|data:|mailto:|#)/.test(r));
  assert.ok(local.length >= 2, '应至少引用 css 与 main.js');
  for (const ref of local) {
    assert.ok(existsSync(resolve(ROOT, ref)), `index.html 引用了不存在的文件: ${ref}`);
  }

  // index.html 中出现的所有 id，menu/overlay 用到的必须在 DOM 里存在
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'index.html 存在重复 id');
  for (const need of ['stage', 'hud', 'overlay', 'menu-title', 'menu-settings', 'toast', 'fatal']) {
    assert.ok(ids.includes(need), `index.html 缺少 #${need}`);
  }
});

/* ------------------------------------------------------------------ */
/* B1-13 核心模块无 DOM 依赖（Node 可直接 import）                     */
/* ------------------------------------------------------------------ */

test('B1-13', 'core 与 config 模块可在无 DOM 环境下加载', () => {
  // 本文件顶部已经静态 import 了 config / events / rng / fsm / store。
  // Node 里没有 document / window / localStorage —— 能加载成功本身就证明
  // 这些模块的顶层没有触碰 DOM。
  assert.equal(typeof globalThis.document, 'undefined');
  assert.equal(typeof globalThis.localStorage, 'undefined');

  // 源码层面再确认一次：core/ 与 config.js 里不得出现 DOM API
  const files = [
    'src/config.js',
    'src/core/events.js',
    'src/core/rng.js',
    'src/core/fsm.js',
    'src/core/store.js',
  ];
  for (const f of files) {
    const src = readFileSync(resolve(ROOT, f), 'utf8');
    // 只检查代码行，忽略注释
    const code = src
      .split('\n')
      .filter((line) => {
        const t = line.trim();
        return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*');
      })
      .join('\n');
    for (const api of ['document.', 'window.', 'localStorage', 'sessionStorage', 'navigator.']) {
      assert.ok(!code.includes(api), `${f} 不应直接使用 ${api}`);
    }
  }

  // 确认关键导出都在（防止重构时漏导出）
  assert.equal(typeof createBus, 'function');
  assert.equal(typeof createRng, 'function');
  assert.equal(typeof createFsm, 'function');
  assert.equal(typeof createStore, 'function');
  assert.equal(typeof createDefaultState, 'function');
  assert.equal(typeof normalizeSeed, 'function');
});

/* ------------------------------------------------------------------ */
/* B1-14 UI 脚本引用的 id 必须存在于 index.html                        */
/* ------------------------------------------------------------------ */

test('B1-14', 'menus.js / main.js 引用的 DOM id 均在 index.html 中存在', () => {
  const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
  const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));

  const scripts = ['src/ui/menus.js', 'src/main.js'];
  const used = new Map(); // id → 出现位置
  for (const f of scripts) {
    const src = readFileSync(resolve(ROOT, f), 'utf8');
    // 匹配 $('xxx') 与 getElementById('xxx')
    for (const m of src.matchAll(/(?:\$|getElementById)\(\s*'([^']+)'\s*\)/g)) {
      if (!used.has(m[1])) used.set(m[1], f);
    }
  }

  assert.ok(used.size > 10, `应扫描到若干 id，实际 ${used.size} 个`);
  const missing = [];
  for (const [id, file] of used) {
    if (!htmlIds.has(id)) missing.push(`${id}（${file}）`);
  }
  assert.deepEqual(missing, [], `以下 id 在 index.html 中不存在：${missing.join(', ')}`);
});

/* ------------------------------------------------------------------ */
/* B1-15 CSS [hidden] 隐藏兜底：禁止 display:flex 盖掉 HTML hidden    */
/* ------------------------------------------------------------------ */

test('B1-15', 'style.css 中 .confirm-bar 等可隐藏 flex 容器必须遵守 [hidden] 隐藏规则', () => {
  const css = readFileSync(resolve(ROOT, 'css/style.css'), 'utf8');
  const hasGlobalHidden = /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/.test(css);
  const hasConfirmHidden = /\.confirm-bar\[hidden\]\s*\{\s*display:\s*none\b/.test(css);
  assert.ok(
    hasGlobalHidden || hasConfirmHidden,
    'style.css 必须保证 .confirm-bar[hidden] 真正隐藏（避免桌面端常驻幽灵确认条）',
  );
});

/* ------------------------------------------------------------------ */
/* B1-16 美术资产清单完整性、相对路径约束与轻量化体积预算              */
/* ------------------------------------------------------------------ */

test('B1-16', '美术资产清单全部存在、仅用相对路径且总包小于 700 KB', () => {
  assert.ok(ALL_ASSET_PATHS.length >= 20, '美术资产清单不应为空');
  let totalBytes = 0;
  for (const rel of ALL_ASSET_PATHS) {
    assert.ok(!rel.startsWith('/') && !rel.startsWith('http'), `资产必须使用相对路径：${rel}`);
    const full = resolve(ROOT, rel);
    assert.ok(existsSync(full), `缺少美术资产文件：${rel}`);
    const size = statSync(full).size;
    assert.ok(size > 100, `资产文件异常过小：${rel}`);
    totalBytes += size;
  }
  assert.ok(
    totalBytes <= 700 * 1024,
    `入库美术总包超标：${(totalBytes / 1024).toFixed(1)} KB > 700 KB`,
  );
});
