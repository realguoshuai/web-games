/**
 * 《凡人修仙录 · 实时版》无头自动化自测套件（零浏览器依赖）。
 * 运行：node tests/selftest.mjs
 */

import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HEROES, TREASURES, MONSTERS, META_UPGRADES } from '../src/config.js';
import { createDefaultSave, loadSave, writeSave } from '../src/core/save.js';
import { createAudio } from '../src/core/audio.js';
import { xpForLevel, realmForLevel, buyMetaUpgrade, rollLevelChoices } from '../src/game/progression.js';
import { createEngine } from '../src/game/engine.js';
import { ALL_ASSET_PATHS } from '../src/ui/assets.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const cases = [];
function test(id, name, fn) {
  cases.push({ id, name, fn });
}

test('MC-01', '配置与美术资产清单完整、仅相对路径且总包 <= 500 KB', () => {
  assert.equal(HEROES.length, 3);
  assert.equal(Object.keys(TREASURES).length, 4);
  assert.equal(Object.keys(MONSTERS).length, 6);
  assert.ok(ALL_ASSET_PATHS.length >= 16);

  let total = 0;
  for (const rel of ALL_ASSET_PATHS) {
    assert.ok(!rel.startsWith('/') && !rel.startsWith('http'), `资产必须用相对路径: ${rel}`);
    const full = resolve(ROOT, rel);
    assert.ok(existsSync(full), `缺少资产: ${rel}`);
    total += statSync(full).size;
  }
  assert.ok(total <= 500 * 1024, `入库美术总包超标: ${(total / 1024).toFixed(1)} KB`);
});

test('MC-02', '存档校验和往返与坏档安全降级', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };

  const s = createDefaultSave();
  s.stones = 88;
  s.upgrades.atk = 3;
  s.records.bestKills = 120;
  assert.equal(writeSave(s, storage), true);

  const loaded = loadSave(storage);
  assert.equal(loaded.stones, 88);
  assert.equal(loaded.upgrades.atk, 3);
  assert.equal(loaded.records.bestKills, 120);

  // 篡改内容后校验和失败应回退默认且不抛异常
  const raw = mem.get('mc.save.v2');
  mem.set('mc.save.v2', raw.replace('"stones":88', '"stones":99999'));
  const tampered = loadSave(storage);
  assert.equal(tampered.stones, 0);

  // 截断 JSON 不抛异常
  mem.set('mc.save.v2', '{broken');
  assert.equal(loadSave(storage).stones, 0);
});

test('MC-03', '洞府经脉永久强化扣灵石与满级保护', () => {
  const s = createDefaultSave();
  s.stones = 5;
  assert.equal(buyMetaUpgrade(s, 'atk').ok, false);
  s.stones = 200;
  const r1 = buyMetaUpgrade(s, 'atk');
  assert.equal(r1.ok, true);
  assert.equal(s.upgrades.atk, 1);
  assert.ok(s.stones < 200);

  const def = META_UPGRADES.find((u) => u.id === 'atk');
  s.upgrades.atk = def.maxLv;
  assert.equal(buyMetaUpgrade(s, 'atk').ok, false);
});

test('MC-04', '经验曲线、大境界晋升与升级三选一不重复', () => {
  assert.ok(xpForLevel(1) < xpForLevel(5));
  assert.equal(realmForLevel(1).name, '炼气期');
  assert.equal(realmForLevel(4).name, '筑基期');
  assert.equal(realmForLevel(19).name, '化神期');

  const choices = rollLevelChoices({ treasures: { sword: 1, thunder: 0, blade: 0, bagua: 0 }, perkStacks: {} });
  assert.equal(choices.length, 3);
  const keys = new Set(choices.map((c) => `${c.kind}:${c.id}`));
  assert.equal(keys.size, 3);
});

test('MC-05', '引擎核心循环：三位修士自动施法、冲遁无敌、斩妖吸珠与升级三选一闭环', () => {
  for (const h of HEROES) {
    const save = createDefaultSave();
    let leveled = 0;
    const eng = createEngine({
      saveData: save,
      callbacks: { onLevelUp: () => { leveled++; } },
    });
    eng.startRun(h.id, { w: 1280, h: 720 });
    assert.equal(eng.state.phase, 'playing');
    assert.equal(eng.state.treasures[h.starter], 1);

    // 冲遁生效并进入冷却
    assert.equal(eng.tryDash(1, 0), true);
    assert.equal(eng.tryDash(1, 0), false);

    // 贴近放几只低血小怪，跑 3 秒自动施法与吸珠
    for (let i = 0; i < 6; i++) {
      const m = eng.spawnMonster('wolf', { w: 1280, h: 720 });
      if (m) {
        m.x = eng.state.player.x + 80 + i * 8;
        m.y = eng.state.player.y;
        m.hp = 15;
      }
    }

    for (let frame = 0; frame < 180; frame++) {
      eng.step(1 / 60, { moveX: 0.4, moveY: 0 }, { w: 1280, h: 720 });
      if (eng.state.phase === 'levelup') {
        assert.equal(eng.chooseCard(0), true);
      }
    }
    assert.ok(eng.state.kills > 0, `${h.id} 自动施法应成功斩妖`);
    assert.ok(leveled >= 1 || eng.state.xp > 0, `${h.id} 应成功吸取灵珠获得修为`);
  }
});

test('MC-06', '镇渊妖皇 Boss 降临、击杀奖励与败北结算写入洞府灵石', () => {
  const save = createDefaultSave();
  let ended = false;
  const eng = createEngine({
    saveData: save,
    callbacks: { onGameOver: () => { ended = true; } },
  });
  eng.startRun('blade', { w: 1280, h: 720 });

  const boss = eng.spawnMonster('boss', { w: 1280, h: 720 }, true);
  assert.ok(boss && boss.isBoss);
  assert.equal(eng.state.bossId, boss.id);

  // 结算写灵石与最佳纪录
  eng.state.kills = 24;
  eng.finishRun();
  assert.equal(ended, true);
  assert.equal(eng.state.phase, 'gameover');
  assert.ok(save.stones >= 3, '结算应按斩妖数结算灵石进洞府');
  assert.equal(save.records.bestKills, 24);
});

test('MC-07', 'Web Audio 合成模块无 DOM/无 AudioContext 安全静默', () => {
  const audio = createAudio(() => ({ sound: true, volume: 0.7 }));
  audio.unlock();
  for (const s of ['sword', 'thunder', 'blade', 'hit', 'crit', 'orb', 'dash', 'hurt', 'levelup', 'realm', 'boss', 'ui']) {
    audio.play(s, 2);
  }
});

test('MC-08', '飞剑曲线历史轨迹 trail、命中斩痕 hitSlashes 与分叉天雷数据正确产出', () => {
  const save = createDefaultSave();
  const eng = createEngine({ saveData: save });
  eng.startRun('sword', { w: 1280, h: 720 });
  eng.state.treasures.sword = 5;
  eng.state.treasures.thunder = 3;
  eng.state.treasureCd.sword = 0;
  eng.state.treasureCd.thunder = 0;

  const m = eng.spawnMonster('toad', { w: 1280, h: 720 });
  m.x = eng.state.player.x + 120;
  m.y = eng.state.player.y;
  m.hp = 500;

  let sawTrail = false;
  let sawSlash = false;
  let sawBolt = false;
  for (let i = 0; i < 40; i++) {
    eng.step(1 / 60, { moveX: 0, moveY: 0 }, { w: 1280, h: 720 });
    if (eng.state.projectiles.some((p) => p.trail && p.trail.length >= 4)) sawTrail = true;
    if (eng.state.hitSlashes.length > 0) sawSlash = true;
    if (eng.state.lightnings.some((l) => l.main?.length >= 6 && l.branches?.length >= 2)) sawBolt = true;
  }
  assert.equal(sawTrail, true, '飞剑应持续积累弯曲轨迹 trail');
  assert.equal(sawSlash, true, '命中妖兽应产出斜向斩痕 hitSlashes');
  assert.equal(sawBolt, true, '天雷应产出多段锯齿主干与分叉支雷');
});

console.log(`凡人修仙录 · 实时版 自测（${cases.length} 条）\n`);
let failed = 0;
for (const c of cases) {
  try {
    c.fn();
    console.log(`  ✓ ${c.id} ${c.name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${c.id} ${c.name}\n    ${err.stack}`);
  }
}
console.log(`\n结果：${cases.length - failed}/${cases.length} 通过`);
if (failed > 0) process.exit(1);
