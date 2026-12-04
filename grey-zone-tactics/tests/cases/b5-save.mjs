/**
 * 批次 B5（后半）自测：存档读写 / 校验和 / 坏档降级 / 读档恢复 / 奖励只读一致性。
 *
 * 对应 DESIGN.md §13.2 用例 T12。
 */

import assert from 'node:assert/strict';
import { test } from '../harness.mjs';
import { makeSeq } from '../helpers.mjs';

import { SAVE_KEY, CORRUPT_KEY, SCHEMA_VERSION, RUN_STATUS, TEAM } from '../../src/config.js';
import { createStore, createDefaultState } from '../../src/core/store.js';
import { saveGame, loadGame, hasSave, clearSave, fnv1a } from '../../src/core/save.js';
import { createAudio } from '../../src/core/audio.js';
import { createEngine } from '../../src/game/commands.js';
import { runEnemyTurn } from '../../src/game/ai/ai.js';

/** 内存版 Storage，供 Node 无头自测注入 */
function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

/* ------------------------------------------------------------------ */
/* B5-08 T12：存档往返深等 + resumeFromState 保留原样 AP/HP           */
/* ------------------------------------------------------------------ */

test('B5-08', '存档往返（T12）：存→读深比较相等，resumeFromState 不重置 AP/冷却', () => {
  const storage = createMemoryStorage();
  const store = createStore();
  const engine = createEngine({ store, enemyRunner: runEnemyTurn });
  const seq = makeSeq();

  engine.startRun({ seed: 20261204 });

  // 让 1 号玩家走一步消耗 AP
  const first = store.get().battle.units.find((u) => u.alive && u.team === TEAM.PLAYER);
  const reach = engine.getReach(first.id);
  const destIdx = Array.from(reach.keys()).find((i) => {
    const x = i % store.get().battle.w;
    const y = Math.floor(i / store.get().battle.w);
    return x !== first.x || y !== first.y;
  });
  assert.notEqual(destIdx, undefined);
  const dest = { x: destIdx % store.get().battle.w, y: Math.floor(destIdx / store.get().battle.w) };
  const mv = engine.dispatch({ seq: seq(), type: 'move', unitId: first.id, target: dest });
  assert.equal(mv.ok, true);

  const apBeforeSave = store.get().battle.units.find((u) => u.id === first.id).ap;
  assert.equal(apBeforeSave < first.maxAp, true, '移动后 AP 应小于满值');

  // 存盘
  const saved = saveGame(store.snapshot(), { storage });
  assert.equal(saved.ok, true);
  assert.equal(hasSave({ storage }), true);

  // 新建一个全新的 store & engine 读档恢复
  const loaded = loadGame({ storage });
  assert.equal(loaded.status, 'ok');

  // 对比除 meta.savedAt 外的全部字段完全一致
  const expected = store.snapshot();
  expected.meta.savedAt = loaded.state.meta.savedAt;
  assert.deepEqual(loaded.state, expected, '存→读后状态必须逐字段相等');

  const store2 = createStore();
  const engine2 = createEngine({ store: store2, enemyRunner: runEnemyTurn });
  store2.replaceState(loaded.state);
  engine2.resumeFromState();

  const unitAfterResume = store2.get().battle.units.find((u) => u.id === first.id);
  assert.equal(unitAfterResume.ap, apBeforeSave, '读档恢复不得把已消耗的 AP 重置回满');
  assert.equal(unitAfterResume.x, dest.x);
  assert.equal(unitAfterResume.y, dest.y);
});

/* ------------------------------------------------------------------ */
/* B5-09 T12：各类坏档均安全降级并备份到 gzt.save.corrupt             */
/* ------------------------------------------------------------------ */

test('B5-09', '坏档降级（T12）：截断JSON / 篡改checksum / 缺字段 / 版本过高均不抛异常并备份', () => {
  const validState = createDefaultState();
  const engine = createEngine({ store: createStore(validState), enemyRunner: runEnemyTurn });
  engine.startRun({ seed: 999 });
  const goodSnapshot = engine.ctx.store.snapshot();

  const cases = [
    {
      name: '截断 JSON',
      raw: '{"schemaVersion":1,"checksum":"abcd","state":{"run":',
    },
    {
      name: 'checksum 不符（手动改血量）',
      raw: (() => {
        const s = structuredClone(goodSnapshot);
        const origHash = fnv1a(JSON.stringify(s));
        s.battle.units[0].hp = 999; // 篡改后未重算 checksum
        return JSON.stringify({ schemaVersion: SCHEMA_VERSION, checksum: origHash, state: s });
      })(),
    },
    {
      name: '版本过高（不兼容）',
      raw: (() => {
        const s = structuredClone(goodSnapshot);
        s.schemaVersion = SCHEMA_VERSION + 5;
        return JSON.stringify({
          schemaVersion: SCHEMA_VERSION + 5,
          checksum: fnv1a(JSON.stringify(s)),
          state: s,
        });
      })(),
    },
    {
      name: 'tiles 长度与宽高不一致（校验和合法但语义损坏）',
      raw: (() => {
        const s = structuredClone(goodSnapshot);
        s.battle.tiles = [0, 0, 0];
        return JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          checksum: fnv1a(JSON.stringify(s)),
          state: s,
        });
      })(),
    },
    {
      name: '缺失 run 必填字段',
      raw: (() => {
        const s = structuredClone(goodSnapshot);
        delete s.run;
        return JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          checksum: fnv1a(JSON.stringify(s)),
          state: s,
        });
      })(),
    },
  ];

  for (const c of cases) {
    const storage = createMemoryStorage();
    storage.setItem(SAVE_KEY, c.raw);

    assert.equal(hasSave({ storage }), false, `${c.name}：hasSave 必须为 false`);
    const res = loadGame({ storage });
    assert.equal(res.status, 'corrupt', `${c.name}：应返回 corrupt`);
    assert.equal(res.backupKey, CORRUPT_KEY);
    assert.equal(storage.getItem(CORRUPT_KEY), c.raw, `${c.name}：原文必须备份到 gzt.save.corrupt`);
    assert.equal(storage.getItem(SAVE_KEY), null, `${c.name}：主档应被清除`);
  }
});

/* ------------------------------------------------------------------ */
/* B5-10 storage 容错与空闲设置档不点亮"继续游戏"                     */
/* ------------------------------------------------------------------ */

test('B5-10', '存档边界：满盘写入不抛异常；仅保存 settings（idle）时 hasSave 为 false', () => {
  const storage = createMemoryStorage();
  const idle = createDefaultState();
  idle.settings.animSpeed = 4;
  idle.settings.sound = false;

  const r = saveGame(idle, { storage });
  assert.equal(r.ok, true);
  assert.equal(hasSave({ storage }), false, '无进行中战局时 hasSave 必须为 false');

  const loaded = loadGame({ storage });
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.state.settings.animSpeed, 4);
  assert.equal(loaded.state.settings.sound, false);

  clearSave({ storage });
  assert.equal(loadGame({ storage }).status, 'empty');

  // 模拟 storage 抛 QuotaExceededError
  const brokenStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };
  const writeFail = saveGame(idle, { storage: brokenStorage });
  assert.equal(writeFail.ok, false);
  assert.equal(loadGame({ storage: brokenStorage }).status, 'empty');
  assert.equal(hasSave({ storage: brokenStorage }), false);
});

/* ------------------------------------------------------------------ */
/* B5-11 rewardChoices 只读性与读档一致性                             */
/* ------------------------------------------------------------------ */

test('B5-11', '奖励抽取纯只读：多次调用不改变 rngState/revision，读档前后选项完全一致', () => {
  const storage = createMemoryStorage();
  const store = createStore();
  const engine = createEngine({ store, enemyRunner: runEnemyTurn });
  engine.startRun({ seed: 424242 });

  // 模拟进入 REWARD 阶段
  store.mutate((s) => {
    s.run.status = RUN_STATUS.REWARD;
  }, 'test');

  const revBefore = store.revision;
  const rngBefore = structuredClone(store.get().rngState);

  const c1 = engine.rewardChoices();
  const c2 = engine.rewardChoices();

  assert.equal(c1.length, 3);
  assert.deepEqual(c1, c2, '连续两次调用 rewardChoices 必须返回相同选项');
  assert.equal(store.revision, revBefore, 'rewardChoices 不得触发 store.mutate');
  assert.deepEqual(store.get().rngState, rngBefore, 'rewardChoices 不得推进 rngState');

  // 存盘 → 新引擎读档 → 再抽奖励，选项必须完全一致（防 SL 刷奖励）
  assert.equal(saveGame(store.snapshot(), { storage }).ok, true);
  assert.equal(hasSave({ storage }), true, 'REWARD 阶段应视为可继续对局');

  const loaded = loadGame({ storage });
  const store2 = createStore();
  const engine2 = createEngine({ store: store2, enemyRunner: runEnemyTurn });
  store2.replaceState(loaded.state);
  engine2.resumeFromState();

  assert.deepEqual(engine2.rewardChoices(), c1, '读档后的升级三选一必须与存盘前完全一致');
});

/* ------------------------------------------------------------------ */
/* B5-12 audio.js 无 AudioContext 环境下静默安全                      */
/* ------------------------------------------------------------------ */

test('B5-12', '音效模块无 DOM/无 AudioContext 安全静默不抛异常', () => {
  const store = createStore();
  const audio = createAudio({ store });
  audio.unlock();
  const names = [
    'step', 'shot', 'hit', 'crit', 'miss', 'boom', 'heal',
    'death', 'skill', 'pickup', 'turnPlayer', 'turnEnemy',
    'ui', 'victory', 'defeat', 'unknown',
  ];
  for (const n of names) {
    audio.play(n);
  }
  store.mutate((s) => {
    s.settings.sound = false;
  });
  audio.play('shot');
});
