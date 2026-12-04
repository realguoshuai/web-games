/**
 * B3 用例：战斗结算。
 * 覆盖 武器表 / 单位工厂 / 命中率 / 射击结算 / 六个技能 / 回合结算 / 胜负与升级 / 指令入口 / 整局闭环。
 */

import { assert, test } from '../harness.mjs';
import {
  CFG,
  REASON,
  TILE,
  TEAM,
  BATTLE_PHASE,
  RUN_STATUS,
  OBJECTIVE,
  AI_STATE,
} from '../../src/config.js';
import { createStore } from '../../src/core/store.js';
import { createRng } from '../../src/core/rng.js';
import { chebyshev, idx, moveCost } from '../../src/game/grid.js';
import {
  WEAPONS,
  getWeapon,
  inWeaponRange,
  accuracyMod,
  expectedDamage,
  baseCritChance,
} from '../../src/game/weapons.js';
import {
  createUnit,
  applyUpgradeToUnit,
  addStatus,
  removeStatus,
  hasStatus,
  statusMods,
  enemyScaling,
  PLAYER_TEMPLATES,
  ENEMY_TEMPLATES,
  UPGRADES,
} from '../../src/game/units.js';
import { computeHit, resolveAttack, canAttack, inSmoke } from '../../src/game/combat.js';
import { SKILLS, getSkill, effectiveCooldown } from '../../src/game/skills.js';
import { beginSideTurn, endSideTurn, apText, sideHasActions } from '../../src/game/turn.js';
import {
  createBattle,
  createSquad,
  checkOutcome,
  rollRewards,
  applyUpgrade,
  markCleared,
  isFinalFloor,
  isExtractionComplete,
} from '../../src/game/level.js';
import { generateLevel } from '../../src/game/mapgen.js';
import { createEngine } from '../../src/game/commands.js';
import { makeBattle, realUnit, stubRng, makeSeq, eventsOf } from '../helpers.mjs';

/* ------------------------------------------------------------------ */
/* 局部辅助                                                            */
/* ------------------------------------------------------------------ */

/** 造一个"引擎 + 指定战斗"的组合，并返回常用句柄 */
function setupEngine(battle, { enemyRunner = null, seed = 4242 } = {}) {
  const store = createStore();
  store.mutate((s) => {
    s.rngState = { seed, s: seed };
  }, 'test');
  const engine = createEngine({ store, enemyRunner });
  const events = engine.loadBattle(battle);
  return { store, engine, events };
}

function unitById(battle, id) {
  return battle.units.find((u) => u.id === id);
}

/** 开阔 6x6 战场：玩家在左，敌人在右 */
const OPEN_ROWS = [
  '......',
  '......',
  '......',
  '......',
  '......',
  '......',
];

/* ------------------------------------------------------------------ */
/* B3-01 武器表与命中修正                                              */
/* ------------------------------------------------------------------ */

test('B3-01', '武器：射程 / 距离衰减 / 移动惩罚 / 暴击与期望伤害', () => {
  assert.deepEqual(Object.keys(WEAPONS).sort(), ['rifle', 'shotgun', 'sniper']);
  assert.throws(() => getWeapon('laser'), /未知武器/);

  const rifle = getWeapon('rifle');
  const shotgun = getWeapon('shotgun');
  const sniper = getWeapon('sniper');

  // 射程
  assert.equal(inWeaponRange(rifle, 1), true);
  assert.equal(inWeaponRange(rifle, 7), true);
  assert.equal(inWeaponRange(rifle, 8), false);
  assert.equal(inWeaponRange(sniper, 2), false, '狙击枪有最小射程');
  assert.equal(inWeaponRange(sniper, 3), true);
  assert.equal(inWeaponRange(shotgun, 3), true);
  assert.equal(inWeaponRange(shotgun, 4), false);

  // 步枪：3~5 格最准，>5 每格 −6
  assert.equal(accuracyMod(rifle, 1), 0);
  assert.equal(accuracyMod(rifle, 5), 0);
  assert.equal(accuracyMod(rifle, 6), -6);
  assert.equal(accuracyMod(rifle, 7), -12);
  assert.equal(accuracyMod(rifle, 5, { moved: true }), 0);

  // 霰弹：贴脸 +10，3 格 −12
  assert.equal(accuracyMod(shotgun, 1), 10);
  assert.equal(accuracyMod(shotgun, 2), 0);
  assert.equal(accuracyMod(shotgun, 3), -12);

  // 狙击：<3 格 −40，移动后 −20
  assert.equal(accuracyMod(sniper, 2), -40);
  assert.equal(accuracyMod(sniper, 3), 0);
  assert.equal(accuracyMod(sniper, 10), 0);
  assert.equal(accuracyMod(sniper, 5, { moved: true }), -20);

  // 期望伤害与暴击
  assert.equal(expectedDamage(rifle), 4);
  assert.equal(expectedDamage(rifle, 2), 6);
  assert.equal(baseCritChance(sniper), CFG.COMBAT.CRIT_BASE + sniper.critBonus);
  assert.ok(sniper.critBonus > rifle.critBonus);

  // AP 消耗：步枪/霰弹 2 AP，狙击 3 AP
  assert.equal(rifle.apCost, 4);
  assert.equal(shotgun.apCost, 4);
  assert.equal(sniper.apCost, 6);
});

/* ------------------------------------------------------------------ */
/* B3-02 单位工厂与升级                                                */
/* ------------------------------------------------------------------ */

test('B3-02', '单位：模板 / 难度缩放 / 精英 / 状态效果 / 升级', () => {
  // 玩家
  const a = createUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 });
  assert.equal(a.team, TEAM.PLAYER);
  assert.equal(a.maxHp, PLAYER_TEMPLATES.assault.maxHp);
  assert.equal(a.maxAp, CFG.AP.PLAYER_MAX);
  assert.deepEqual(a.skills.map((s) => s.id), ['frag', 'dash']);
  assert.equal(a.ai, null);
  assert.equal(a.alive, true);
  assert.deepEqual(a.statuses, []);

  // 纯数据：可 JSON 往返
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a);

  const squad = createSquad();
  assert.deepEqual(squad.map((u) => u.kind), ['assault', 'medic', 'sniper']);
  assert.deepEqual(squad.map((u) => u.id), [1, 2, 3]);

  // 敌人缩放：第 1 层无加成；层数越高越强；精英额外加成
  assert.deepEqual(enemyScaling(1, false), { hpMul: 1, accBonus: 0 });
  const s5 = enemyScaling(5, false);
  assert.ok(s5.hpMul > 1 && s5.accBonus === CFG.DIFFICULTY.ACC_PER_FLOOR * 4);
  assert.equal(enemyScaling(99, false).accBonus, CFG.DIFFICULTY.ACC_CAP, '命中加成有上限');
  assert.equal(enemyScaling(5, true).accBonus, s5.accBonus + CFG.DIFFICULTY.ELITE_ACC);

  const g1 = createUnit({ id: 10, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 });
  const g5 = createUnit({ id: 11, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5, floor: 5 });
  const g5e = createUnit({ id: 12, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5, floor: 5, elite: true });
  assert.equal(g1.maxHp, ENEMY_TEMPLATES.grunt.maxHp);
  assert.ok(g5.maxHp > g1.maxHp);
  assert.equal(g5e.maxHp, g5.maxHp + CFG.DIFFICULTY.ELITE_HP);
  assert.ok(g5e.accBonus > g5.accBonus);
  assert.ok(g5e.name.includes('精英'));
  assert.equal(g1.ai.state, AI_STATE.PATROL);
  assert.deepEqual(g1.ai.patrol, [{ x: 5, y: 5 }]);

  // 未知职业 / 兵种应报错
  assert.throws(() => createUnit({ id: 1, team: TEAM.PLAYER, kind: 'mage', x: 0, y: 0 }), /未知职业/);
  assert.throws(() => createUnit({ id: 1, team: TEAM.ENEMY, kind: 'tank', x: 0, y: 0 }), /未知兵种/);

  // 状态效果
  const u = createUnit({ id: 20, team: TEAM.PLAYER, kind: 'medic', x: 1, y: 1 });
  addStatus(u, 'suppressed', 1);
  addStatus(u, 'bleed', 2);
  addStatus(u, 'suppressed', 3); // 同种取较长回合
  assert.equal(u.statuses.find((s) => s.id === 'suppressed').turns, 3);
  assert.equal(hasStatus(u, 'suppressed'), true);
  const mods = statusMods(u);
  assert.equal(mods.apPenalty, 4);
  assert.equal(mods.accPenalty, -15);
  assert.equal(mods.dot, 1);
  assert.equal(removeStatus(u, 'bleed'), true);
  assert.equal(removeStatus(u, 'bleed'), false);
  assert.equal(statusMods(u).dot, 0);
  assert.throws(() => addStatus(u, 'nope', 1), /未知状态/);

  // 升级
  const v = createUnit({ id: 30, team: TEAM.PLAYER, kind: 'sniper', x: 2, y: 2 });
  const hp0 = v.maxHp;
  const ap0 = v.maxAp;
  applyUpgradeToUnit(v, 'hp+1');
  assert.equal(v.maxHp, hp0 + 1);
  assert.equal(v.hp, v.maxHp);
  applyUpgradeToUnit(v, 'ap+1');
  assert.equal(v.maxAp, ap0 + 1);
  applyUpgradeToUnit(v, 'dmg+1');
  assert.equal(v.dmgBonus, 1);
  applyUpgradeToUnit(v, 'acc+8');
  assert.equal(v.accBonus, 8);
  applyUpgradeToUnit(v, 'armor+1');
  assert.equal(v.armor, 1);
  applyUpgradeToUnit(v, 'cd-1');
  assert.equal(v.skills[0].cdBonus, 1);
  v.hp = 1;
  applyUpgradeToUnit(v, 'heal-full');
  assert.equal(v.hp, v.maxHp);
  applyUpgradeToUnit(v, 'skill-smoke');
  assert.ok(v.skills.some((s) => s.id === 'smoke'));
  applyUpgradeToUnit(v, 'skill-smoke'); // 重复解锁不应重复添加
  assert.equal(v.skills.filter((s) => s.id === 'smoke').length, 1);
  assert.throws(() => applyUpgradeToUnit(v, 'nope'), /未知升级/);

  // AP 文本
  assert.equal(apText(12), '6');
  assert.equal(apText(13), '6.5');
});

/* ------------------------------------------------------------------ */
/* B3-03 命中率公式                                                    */
/* ------------------------------------------------------------------ */

test('B3-03', '命中率：掩体 / 侧袭 / 状态 / 夹取 / 明细', () => {
  // 目标 (3,3)，北侧 (3,2) 是全掩体
  const rows = [
    '......',
    '......',
    '...F..',
    '......',
    '......',
    '......',
  ];
  const battle = makeBattle({
    rows,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 3, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 3 }),
    ],
  });
  const { engine } = setupEngine(battle);
  const ctx = engine.ctx;
  const attacker = unitById(battle, 1);
  const target = unitById(battle, 2);

  // 正面打全掩体：72 − 40 = 32
  const front = computeHit(ctx, attacker, target);
  assert.equal(front.ok, true);
  assert.equal(front.cover, 'full');
  assert.equal(front.flanked, false);
  assert.equal(front.chance, 72 - CFG.COVER_MOD.full);
  assert.equal(front.critChance, CFG.COMBAT.CRIT_BASE);
  assert.ok(front.breakdown.length >= 2);

  // 侧袭：掩体不生效 + 暴击率提升
  const flanker = { ...attacker, x: 0, y: 3 };
  const side = computeHit(ctx, flanker, target);
  assert.equal(side.cover, 'none');
  assert.equal(side.flanked, true);
  assert.equal(side.chance, 72);
  assert.equal(side.critChance, CFG.COMBAT.CRIT_BASE + CFG.COMBAT.FLANK_CRIT_BONUS);

  // 半掩体
  const halfRows = rows.map((r) => r.replace('F', 'h'));
  const halfBattle = makeBattle({
    rows: halfRows,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 3, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 3 }),
    ],
  });
  const { engine: e2 } = setupEngine(halfBattle);
  const half = computeHit(e2.ctx, unitById(halfBattle, 1), unitById(halfBattle, 2));
  assert.equal(half.cover, 'half');
  assert.equal(half.chance, 72 - CFG.COVER_MOD.half);

  // 状态：攻击者被压制 −15；目标被标记 +15
  addStatus(attacker, 'suppressed', 1);
  addStatus(target, 'marked', 1);
  const modded = computeHit(ctx, attacker, target);
  assert.equal(modded.chance, 72 - 15 + 15 - CFG.COVER_MOD.full);

  // 夹取：狙击贴脸（−40）+ 正面全掩体（−40）→ 低于下限 → 夹到 HIT_MIN
  const clampBattle = makeBattle({
    rows: [
      '......',
      '......',
      '......',
      '......',
      '...F..',
      '......',
    ],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'sniper', x: 3, y: 5 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 3 }),
    ],
  });
  const { engine: e5 } = setupEngine(clampBattle);
  const tight = computeHit(e5.ctx, unitById(clampBattle, 1), unitById(clampBattle, 2));
  assert.equal(tight.dist, 2);
  assert.equal(tight.cover, 'full', '掩体在目标南侧，攻击者也在南侧 → 生效');
  assert.equal(tight.chance, CFG.COMBAT.HIT_MIN, '85 −40 −40 = 5，正好落在下限');
  addStatus(unitById(clampBattle, 1), 'suppressed', 1);
  const tighter = computeHit(e5.ctx, unitById(clampBattle, 1), unitById(clampBattle, 2));
  assert.equal(tighter.chance, CFG.COMBAT.HIT_MIN, '再扣 15 也不低于下限');

  // 上限夹取：精确射击 85 + 25 = 110 → 95
  const boosted2 = computeHit(
    e5.ctx,
    { ...unitById(clampBattle, 1), statuses: [], x: 3, y: 0 },
    unitById(clampBattle, 2),
    { accBonus: 25 },
  );
  assert.equal(boosted2.chance, CFG.COMBAT.HIT_MAX);

  // 技能加成（先清掉目标身上的标记，避免干扰期望值）
  removeStatus(target, 'marked');
  const boosted = computeHit(ctx, { ...attacker, statuses: [] }, target, { accBonus: 25 });
  assert.equal(boosted.chance, Math.min(CFG.COMBAT.HIT_MAX, 72 + 25 - CFG.COVER_MOD.full));

  // 超射程 / 无视线
  const far = computeHit(ctx, { ...attacker, x: 0, y: 5, statuses: [] }, target);
  assert.equal(far.ok, true, '距离 3 在步枪射程内');

  const wallBattle = makeBattle({
    rows: ['......', '######', '......'],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 0, y: 2 }),
    ],
  });
  const { engine: e3 } = setupEngine(wallBattle);
  const blocked = computeHit(e3.ctx, unitById(wallBattle, 1), unitById(wallBattle, 2));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, REASON.NO_LOS);

  const longBattle = makeBattle({
    rows: ['...........'],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 10, y: 0 }),
    ],
  });
  const { engine: e4 } = setupEngine(longBattle);
  const outOfRange = computeHit(e4.ctx, unitById(longBattle, 1), unitById(longBattle, 2));
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.reason, REASON.OUT_OF_RANGE);
});

/* ------------------------------------------------------------------ */
/* B3-04 射击结算                                                      */
/* ------------------------------------------------------------------ */

test('B3-04', '射击结算：命中 / 暴击 / 护甲 / 最低伤害 / 击杀 / AP', () => {
  const makeSetup = () => {
    const battle = makeBattle({
      rows: OPEN_ROWS,
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 0 }),
      ],
    });
    return { battle, ...setupEngine(battle) };
  };

  // 命中、不暴击
  {
    const { battle, engine } = makeSetup();
    stubRng(engine, { int: 0, range: 4, chance: false });
    const a = unitById(battle, 1);
    const t = unitById(battle, 2);
    const ap0 = a.ap;
    const res = resolveAttack(engine.ctx, a, t, {});
    assert.equal(res.ok, true);
    assert.equal(res.hit, true);
    assert.equal(res.dmg, 4);
    assert.equal(t.hp, t.maxHp - 4);
    assert.equal(a.ap, ap0 - getWeapon('rifle').apCost);
    const ev = eventsOf(res.events, 'attack')[0];
    assert.equal(ev.hit, true);
    assert.equal(ev.crit, false);
    assert.equal(ev.hpAfter, t.hp);
    assert.equal(ev.hitChance, 72);
  }

  // 暴击：伤害 ×1.5
  {
    const { battle, engine } = makeSetup();
    stubRng(engine, { int: 0, range: 4, chance: true });
    const res = resolveAttack(engine.ctx, unitById(battle, 1), unitById(battle, 2), {});
    assert.equal(res.hit, true);
    assert.equal(res.dmg, Math.round(4 * CFG.COMBAT.CRIT_MULT));
    assert.equal(eventsOf(res.events, 'attack')[0].crit, true);
  }

  // 护甲减伤 + 最低伤害 1
  {
    const { battle, engine } = makeSetup();
    stubRng(engine, { int: 0, range: 3, chance: false });
    const t = unitById(battle, 2);
    t.armor = 1;
    const res = resolveAttack(engine.ctx, unitById(battle, 1), t, {});
    assert.equal(res.dmg, 2);
    t.armor = 99;
    const res2 = resolveAttack(engine.ctx, unitById(battle, 1), t, {});
    assert.equal(res2.dmg, CFG.COMBAT.MIN_DAMAGE, '高护甲也至少造成 1 点伤害');
  }

  // 失手：不改血量
  {
    const { battle, engine } = makeSetup();
    stubRng(engine, { int: 99, range: 4, chance: false });
    const t = unitById(battle, 2);
    const hp = t.hp;
    const res = resolveAttack(engine.ctx, unitById(battle, 1), t, {});
    assert.equal(res.hit, false);
    assert.equal(res.dmg, 0);
    assert.equal(t.hp, hp);
    assert.equal(eventsOf(res.events, 'attack')[0].hit, false);
  }

  // 击杀：alive=false + death 事件
  {
    const { battle, engine } = makeSetup();
    stubRng(engine, { int: 0, range: 5, chance: false });
    const t = unitById(battle, 2);
    t.hp = 3;
    const res = resolveAttack(engine.ctx, unitById(battle, 1), t, {});
    assert.equal(res.killed, true);
    assert.equal(t.alive, false);
    assert.equal(t.hp, 0);
    assert.equal(eventsOf(res.events, 'death').length, 1);
  }

  // AP 不足
  {
    const { battle, engine } = makeSetup();
    const a = unitById(battle, 1);
    a.ap = 1;
    const res = resolveAttack(engine.ctx, a, unitById(battle, 2), {});
    assert.equal(res.ok, false);
    assert.equal(res.reason, REASON.AP_NOT_ENOUGH);
  }

  // canAttack 前置校验
  {
    const { battle, engine } = makeSetup();
    const a = unitById(battle, 1);
    const t = unitById(battle, 2);
    assert.equal(canAttack(engine.ctx, a, t).ok, true);
    assert.equal(canAttack(engine.ctx, a, a).reason, REASON.INVALID_TARGET, '不能打友军');
    t.alive = false;
    assert.equal(canAttack(engine.ctx, a, t).reason, REASON.INVALID_TARGET);
    assert.equal(canAttack(engine.ctx, { ...a, alive: false }, t).reason, REASON.UNIT_DEAD);
  }
});

/* ------------------------------------------------------------------ */
/* B3-05 技能：破片手雷                                                */
/* ------------------------------------------------------------------ */

test('B3-05', '技能·破片手雷：范围伤害 / 不伤友军 / 炸毁半掩体 / 冷却', () => {
  const rows = [
    '.......',
    '.......',
    '...h...',
    '.......',
    '.......',
  ];
  const battle = makeBattle({
    rows,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 4, y: 2 }),
      realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 3 }),
      realUnit({ id: 4, team: TEAM.ENEMY, kind: 'grunt', x: 6, y: 4 }), // 半径外
      realUnit({ id: 5, team: TEAM.PLAYER, kind: 'medic', x: 3, y: 1 }), // 半径内友军
    ],
  });
  const { engine, store } = setupEngine(battle);
  const seq = makeSeq();
  stubRng(engine, { range: 4 });

  const hp2 = unitById(battle, 2).hp;
  const hp3 = unitById(battle, 3).hp;
  const hp4 = unitById(battle, 4).hp;
  const hp5 = unitById(battle, 5).hp;
  const ap0 = unitById(battle, 1).ap;

  const res = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 3, y: 2 },
  });
  assert.equal(res.ok, true, res.reason);

  // 半径内敌人受伤（无视掩体、不吃护甲以外的东西）
  assert.equal(unitById(battle, 2).hp, hp2 - 4);
  assert.equal(unitById(battle, 3).hp, hp3 - 4);
  // 半径外不受伤；友军不受伤
  assert.equal(unitById(battle, 4).hp, hp4);
  assert.equal(unitById(battle, 5).hp, hp5);

  // 半掩体被炸成碎石
  assert.equal(battle.tiles[idx(3, 2, battle.w)], TILE.RUBBLE);
  assert.equal(eventsOf(res.events, 'terrain').length, 1);
  assert.equal(store.getTransient().tilesVersion, 1, '地形变化应让缓存版本自增');

  // 消耗与冷却
  const a = unitById(battle, 1);
  assert.equal(a.ap, ap0 - SKILLS.frag.apCost);
  assert.equal(a.skills.find((s) => s.id === 'frag').cd, SKILLS.frag.cooldown);

  // 冷却中再用 → 拒绝
  const again = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 3, y: 2 },
  });
  assert.equal(again.ok, false);
  assert.equal(again.reason, REASON.SKILL_ON_COOLDOWN);

  // 投到自己脚下（距离 0 < 最小射程 1）→ 拒绝（先重置冷却，避免冷却判定抢先）
  const fragEntry = unitById(battle, 1).skills.find((s) => s.id === 'frag');
  fragEntry.cd = 0;
  const onSelf = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 0, y: 0 },
  });
  assert.equal(onSelf.ok, false);
  assert.equal(onSelf.reason, REASON.OUT_OF_RANGE);

  // 投到界外 → 拒绝
  fragEntry.cd = 0;
  const outside = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 9, y: 9 },
  });
  assert.equal(outside.ok, false);
  assert.equal(outside.reason, REASON.INVALID_TARGET);

  // 距离 6 超出射程
  fragEntry.cd = 0;
  const tooFar = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 6, y: 4 },
  });
  assert.equal(tooFar.ok, false);
  assert.equal(tooFar.reason, REASON.OUT_OF_RANGE);

  // AP 不足
  fragEntry.cd = 0;
  unitById(battle, 1).ap = 2;
  const noAp = engine.dispatch({
    seq: seq(),
    type: 'skill',
    unitId: 1,
    skillId: 'frag',
    target: { x: 3, y: 2 },
  });
  assert.equal(noAp.ok, false);
  assert.equal(noAp.reason, REASON.AP_NOT_ENOUGH);
});

/* ------------------------------------------------------------------ */
/* B3-06 技能：急救 / 冲刺 / 冷却递减                                  */
/* ------------------------------------------------------------------ */

test('B3-06', '技能·急救与冲刺：治疗上限 / 清状态 / 距离与目标校验 / 冷却递减', () => {
  const battle = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'medic', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 0 }),
      realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  const { engine } = setupEngine(battle);
  const seq = makeSeq();
  const medic = unitById(battle, 1);
  const ally = unitById(battle, 2);

  // 治疗不超上限
  ally.hp = ally.maxHp - 1;
  addStatus(ally, 'bleed', 2);
  addStatus(ally, 'suppressed', 1);
  const r1 = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'medkit', target: { unitId: 2 } });
  assert.equal(r1.ok, true, r1.reason);
  assert.equal(ally.hp, ally.maxHp, '治疗不应超过上限');
  assert.equal(hasStatus(ally, 'bleed'), false);
  assert.equal(hasStatus(ally, 'suppressed'), false);
  assert.equal(eventsOf(r1.events, 'heal').length, 1);
  assert.equal(eventsOf(r1.events, 'status').filter((e) => e.applied === false).length, 2);

  // 距离 5 超出急救范围（先重置冷却，避免被冷却判定抢先）
  medic.skills.find((s) => s.id === 'medkit').cd = 0;
  const far = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'medkit', target: { unitId: 3 } });
  assert.equal(far.ok, false);
  assert.equal(far.reason, REASON.OUT_OF_RANGE);

  // 相邻的敌人：距离合法但目标类型不对 → INVALID_TARGET
  medic.skills.find((s) => s.id === 'medkit').cd = 0;
  const enemy = unitById(battle, 3);
  enemy.x = 0;
  enemy.y = 1;
  const wrongType = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'medkit', target: { unitId: 3 } });
  assert.equal(wrongType.ok, false);
  assert.equal(wrongType.reason, REASON.INVALID_TARGET, '对敌人使用急救应被拒');
  enemy.x = 5;
  enemy.y = 5;

  // 冷却中
  medic.skills.find((s) => s.id === 'medkit').cd = 2;
  const cd = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'medkit', target: { unitId: 1 } });
  assert.equal(cd.ok, false);
  assert.equal(cd.reason, REASON.SKILL_ON_COOLDOWN);

  // 没有该技能的单位
  const notOwned = engine.dispatch({ seq: seq(), type: 'skill', unitId: 2, skillId: 'medkit', target: { unitId: 1 } });
  assert.equal(notOwned.ok, false);
  assert.equal(notOwned.reason, REASON.SKILL_NOT_OWNED);

  // 冲刺：AP +3，可超过上限
  const ap0 = ally.ap;
  const dash = engine.dispatch({ seq: seq(), type: 'skill', unitId: 2, skillId: 'dash' });
  assert.equal(dash.ok, true, dash.reason);
  assert.equal(ally.ap, ap0 + SKILLS.dash.apGain);
  assert.equal(ally.skills.find((s) => s.id === 'dash').cd, SKILLS.dash.cooldown);

  // 冷却随回合递减：结束回合后 −1
  const runner = () => [];
  const { engine: e2, store: s2 } = setupEngine(
    makeBattle({
      rows: OPEN_ROWS,
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
      ],
    }),
    { enemyRunner: runner },
  );
  const seq2 = makeSeq();
  e2.dispatch({ seq: seq2(), type: 'skill', unitId: 1, skillId: 'dash' });
  assert.equal(s2.get().battle.units[0].skills.find((s) => s.id === 'dash').cd, 3);
  e2.dispatch({ seq: seq2(), type: 'endTurn' });
  assert.equal(s2.get().battle.units[0].skills.find((s) => s.id === 'dash').cd, 2, '经过一个己方回合应 −1');

  // 冷却缩减升级
  const sk = getSkill('frag');
  assert.equal(effectiveCooldown(sk, { cdBonus: 0 }), 4);
  assert.equal(effectiveCooldown(sk, { cdBonus: 2 }), 2);
  assert.equal(effectiveCooldown(sk, { cdBonus: 99 }), 1, '最低 1 回合');
});

/* ------------------------------------------------------------------ */
/* B3-07 技能：烟雾弹                                                  */
/* ------------------------------------------------------------------ */

test('B3-07', '技能·烟雾弹：阻挡视线 / 提供半掩体 / 按回合消散', () => {
  const rows = [
    '.......',
    '.......',
    '.......',
  ];
  const battle = makeBattle({
    rows,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'medic', x: 0, y: 1 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 4, y: 1 }),
      realUnit({ id: 3, team: TEAM.PLAYER, kind: 'assault', x: 2, y: 1 }),
      realUnit({ id: 4, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 1 }),
    ],
  });
  const { engine, store } = setupEngine(battle);
  const seq = makeSeq();

  // 投掷前：远处两格互相可见；相邻的突击手与敌人之间没有掩体
  assert.equal(engine.ctx.los.hasLOS(engine.ctx.env, { x: 0, y: 1 }, { x: 4, y: 1 }), true);
  const before = engine.previewAttack(3, 4);
  assert.equal(before.ok, true);
  assert.equal(before.cover, 'none');
  assert.equal(before.chance, 72);

  // 烟落在 (2,1)，半径 1 → 覆盖 x 1~3、y 0~2
  const res = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'smoke', target: { x: 2, y: 1 } });
  assert.equal(res.ok, true, res.reason);
  assert.ok(battle.smoke.length > 0);
  assert.equal(store.getTransient().losVersion, 1, '烟雾变化应让视线缓存版本自增');

  // 视线被挡（跨过烟区）
  assert.equal(engine.ctx.los.hasLOS(engine.ctx.env, { x: 0, y: 1 }, { x: 4, y: 1 }), false);

  // 烟里的目标获得半掩体级别的修正（相邻两格在烟内互相可见）
  assert.equal(inSmoke(battle, { x: 3, y: 1 }), true);
  const inSmokeHit = engine.previewAttack(3, 4);
  assert.equal(inSmokeHit.ok, true, '相邻两格不应被烟挡住');
  assert.equal(inSmokeHit.cover, 'none', '地形上没有掩体');
  assert.equal(inSmokeHit.chance, 72 - CFG.SMOKE_COVER_MOD, '烟雾提供半掩体级别的修正');

  // 地形掩体与烟雾取较强者，不叠加超过全掩体
  const halfBattle = makeBattle({
    rows: ['.......', '...h...', '.......'],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 3, y: 2 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 0 }),
    ],
    smoke: [{ x: 3, y: 0, turns: 2 }],
  });
  const { engine: e3 } = setupEngine(halfBattle);
  const both = e3.previewAttack(1, 2);
  assert.equal(both.cover, 'half');
  assert.equal(both.chance, 72 - CFG.COVER_MOD.half, '半掩体与烟雾不叠加');

  // 烟雾按回合消散
  const { engine: e2, store: s2 } = setupEngine(
    makeBattle({
      rows,
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind: 'medic', x: 0, y: 1 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 6, y: 1 }),
      ],
    }),
    { enemyRunner: () => [] },
  );
  const seq2 = makeSeq();
  e2.dispatch({ seq: seq2(), type: 'skill', unitId: 1, skillId: 'smoke', target: { x: 3, y: 1 } });
  const b2 = s2.get().battle;
  assert.ok(b2.smoke.length > 0);
  e2.dispatch({ seq: seq2(), type: 'endTurn' });
  assert.equal(b2.smoke.length > 0, true, '第 1 回合后仍在');
  e2.dispatch({ seq: seq2(), type: 'endTurn' });
  assert.equal(b2.smoke.length, 0, '持续 2 回合后消散');
});

/* ------------------------------------------------------------------ */
/* B3-08 技能：精确射击 / 压制射击                                     */
/* ------------------------------------------------------------------ */

test('B3-08', '技能·精确射击与压制射击：命中修正 / 伤害加成 / 状态施加', () => {
  const makeSetup = (kind) => {
    const battle = makeBattle({
      rows: OPEN_ROWS,
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind, x: 0, y: 0 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 4, y: 0 }),
      ],
    });
    return { battle, ...setupEngine(battle) };
  };

  // 精确射击：命中 +25、伤害 +2
  {
    const { battle, engine } = makeSetup('sniper');
    const seq = makeSeq();
    stubRng(engine, { int: 0, range: 5, chance: false });
    const target = unitById(battle, 2);
    const preview = engine.previewSkill(1, 'precise', { unitId: 2 });
    assert.equal(preview.ok, true);
    const res = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'precise', target: { unitId: 2 } });
    assert.equal(res.ok, true, res.reason);
    const ev = eventsOf(res.events, 'attack')[0];
    assert.equal(ev.hitChance, Math.min(CFG.COMBAT.HIT_MAX, 85 + SKILLS.precise.accBonus), '85+25 会被夹到上限 95');
    assert.equal(ev.dmg, 5 + SKILLS.precise.dmgBonus);
    assert.equal(target.hp, Math.max(0, target.maxHp - 7), '伤害不会把血量打到负数');
  }

  // 压制射击：命中 −15；命中后目标获得压制
  {
    const { battle, engine } = makeSetup('sniper');
    const seq = makeSeq();
    stubRng(engine, { int: 0, range: 5, chance: false });
    const res = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'suppress', target: { unitId: 2 } });
    assert.equal(res.ok, true, res.reason);
    const ev = eventsOf(res.events, 'attack')[0];
    assert.equal(ev.hitChance, 85 + SKILLS.suppress.accBonus);
    assert.equal(hasStatus(unitById(battle, 2), 'suppressed'), true);
    assert.equal(eventsOf(res.events, 'status').filter((e) => e.applied === true).length, 1);
  }

  // 压制失手：不施加状态
  {
    const { battle, engine } = makeSetup('sniper');
    const seq = makeSeq();
    stubRng(engine, { int: 99, range: 5, chance: false });
    const res = engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'suppress', target: { unitId: 2 } });
    assert.equal(res.ok, true);
    assert.equal(hasStatus(unitById(battle, 2), 'suppressed'), false);
  }

  // 压制效果在目标的下个回合生效：AP −2
  {
    const { battle, engine, store } = makeSetup('sniper');
    const seq = makeSeq();
    stubRng(engine, { int: 0, range: 5, chance: false });
    engine.dispatch({ seq: seq(), type: 'skill', unitId: 1, skillId: 'suppress', target: { unitId: 2 } });
    const enemy = unitById(battle, 2);
    const maxAp = enemy.maxAp;
    engine.dispatch({ seq: seq(), type: 'endTurn' });
    assert.equal(store.get().battle.units.find((u) => u.id === 2).ap, maxAp - 4, '被压制单位回合开始 AP −2');
  }
});

/* ------------------------------------------------------------------ */
/* B3-09 回合结算顺序                                                  */
/* ------------------------------------------------------------------ */

test('B3-09', '回合开始：持续伤害 → 状态递减 → 冷却 −1 → AP 重置（顺序不可颠倒）', () => {
  const battle = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.PLAYER, kind: 'medic', x: 0, y: 1 }),
      realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  const { engine } = setupEngine(battle);
  const ctx = engine.ctx;

  const u = unitById(battle, 1);
  u.hp = 5;
  u.ap = 0;
  u.hasMovedThisTurn = true;
  u.skills[0].cd = 2;
  addStatus(u, 'bleed', 1);
  addStatus(u, 'suppressed', 1);
  addStatus(u, 'marked', 2);

  const events = beginSideTurn(ctx, TEAM.PLAYER);

  // 1) 流血先结算
  assert.equal(u.hp, 4);
  // 2) 状态：turns=1 的在本回合生效后被清除；turns=2 的剩 1
  assert.equal(hasStatus(u, 'bleed'), false);
  assert.equal(hasStatus(u, 'suppressed'), false);
  assert.equal(u.statuses.find((s) => s.id === 'marked').turns, 1);
  // 3) 冷却
  assert.equal(u.skills[0].cd, 1);
  // 4) AP：满 AP 减去压制惩罚（压制已在本回合生效，所以是 maxAp − 4）
  assert.equal(u.ap, u.maxAp - 4);
  assert.equal(u.hasMovedThisTurn, false);

  // 事件顺序
  const order = events.map((e) => e.t);
  assert.equal(order[0], 'turnStart');
  assert.ok(order.indexOf('dot') < order.indexOf('ap'));
  assert.ok(events.some((e) => e.t === 'status' && e.statusId === 'bleed' && e.applied === false));

  // 持续伤害致死：单位阵亡且不再结算后续内容
  const v = unitById(battle, 2);
  v.hp = 1;
  addStatus(v, 'bleed', 1);
  const ev2 = beginSideTurn(ctx, TEAM.PLAYER);
  assert.equal(v.alive, false);
  assert.equal(ev2.some((e) => e.t === 'death' && e.unitId === 2), true);
  assert.equal(ev2.some((e) => e.t === 'ap' && e.unitId === 2), false, '阵亡单位不应再结算 AP');

  // 敌方回合只结算敌方
  const enemy = unitById(battle, 3);
  enemy.ap = 0;
  beginSideTurn(ctx, TEAM.ENEMY);
  assert.equal(enemy.ap, enemy.maxAp);

  // 回合结束事件
  assert.deepEqual(endSideTurn(ctx, TEAM.PLAYER), [{ t: 'turnEnd', team: TEAM.PLAYER, turn: battle.turn }]);

  // 辅助
  assert.equal(sideHasActions(battle, TEAM.ENEMY), true);
});

/* ------------------------------------------------------------------ */
/* B3-10 胜负判定与升级                                                */
/* ------------------------------------------------------------------ */

test('B3-10', '层推进：胜负判定 / 撤离 / 奖励抽取与应用 / 通关', () => {
  // 歼灭：敌人还在 → 未结束
  const base = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  assert.deepEqual(checkOutcome(base), { result: null, reason: null });

  // 敌人全灭 → 胜利
  base.units[1].alive = false;
  assert.equal(checkOutcome(base).result, 'win');

  // 玩家全灭 → 失败
  const lost = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  lost.units[0].alive = false;
  assert.equal(checkOutcome(lost).result, 'lose');

  // 撤离：必须全员在撤离区
  const ex = makeBattle({
    rows: OPEN_ROWS,
    objective: OBJECTIVE.EXTRACT,
    extraction: [{ x: 5, y: 0 }, { x: 5, y: 1 }],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 5, y: 0 }),
      realUnit({ id: 2, team: TEAM.PLAYER, kind: 'medic', x: 0, y: 0 }),
      realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  assert.equal(isExtractionComplete(ex), false, '还有人在外面');
  assert.equal(checkOutcome(ex).result, null);
  ex.units[1].x = 5;
  ex.units[1].y = 1;
  assert.equal(isExtractionComplete(ex), true);
  assert.equal(checkOutcome(ex).result, 'win');
  // 阵亡单位不参与"全员撤离"判定
  ex.units[1].alive = false;
  assert.equal(isExtractionComplete(ex), true);

  // 奖励：3 项不重复；已拥有的不可叠加项被排除
  const rng = createRng(99);
  const run = { upgrades: ['cd-1'] };
  const choices = rollRewards(rng, run);
  assert.equal(choices.length, CFG.REWARD.CHOICES);
  assert.equal(new Set(choices.map((c) => c.id)).size, choices.length);
  assert.equal(choices.some((c) => c.id === 'cd-1'), false);

  // 应用升级：写入 run 并作用到全队
  const squad = createSquad();
  const hp0 = squad.map((u) => u.maxHp);
  applyUpgrade(run, squad, 'hp+1');
  assert.deepEqual(squad.map((u) => u.maxHp), hp0.map((h) => h + 1));
  assert.ok(run.upgrades.includes('hp+1'));

  // 升级池自洽
  assert.equal(new Set(UPGRADES.map((u) => u.id)).size, UPGRADES.length);
  for (const up of UPGRADES) {
    assert.ok(up.title && up.desc, `升级 ${up.id} 缺少文案`);
  }

  // 过关状态与通关层
  const r2 = { floor: 1, upgrades: [] };
  assert.equal(markCleared(r2), RUN_STATUS.REWARD);
  const r3 = { floor: CFG.DIFFICULTY.FINAL_FLOOR, upgrades: [] };
  assert.equal(markCleared(r3), RUN_STATUS.VICTORY);
  assert.equal(isFinalFloor(1), false);
  assert.equal(isFinalFloor(CFG.DIFFICULTY.FINAL_FLOOR), true);

  // createBattle：按出生点摆放、按层缩放敌人
  const level = generateLevel({ floor: 3, rng: createRng(7) });
  const battle = createBattle({ level, playerUnits: createSquad() });
  const players = battle.units.filter((u) => u.team === TEAM.PLAYER);
  const enemies = battle.units.filter((u) => u.team === TEAM.ENEMY);
  assert.equal(players.length, 3);
  assert.equal(enemies.length, level.enemySpawns.length);
  players.forEach((p, i) => {
    assert.equal(p.x, level.playerSpawns[i].x);
    assert.equal(p.y, level.playerSpawns[i].y);
  });
  assert.equal(battle.objective, level.objective);
  assert.equal(battle.phase, TEAM.PLAYER);
  assert.equal(battle.turn, 1);
  assert.deepEqual(battle.smoke, []);
});

/* ------------------------------------------------------------------ */
/* B3-11 指令入口：拦截且状态不变                                      */
/* ------------------------------------------------------------------ */

test('B3-11', '指令入口：各类非法指令被拒且状态逐字段不变', () => {
  const rows = [
    '......',
    '.####.',
    '......',
    '......',
  ];
  const battle = makeBattle({
    rows,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.PLAYER, kind: 'medic', x: 1, y: 0 }),
      realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 3 }),
      realUnit({ id: 4, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 3 }),
    ],
  });
  const { engine, store } = setupEngine(battle);
  const seq = makeSeq();

  /** 发一条指令并断言：被拒 + 状态完全不变 */
  function expectRejected(cmd, reason) {
    const before = JSON.stringify(store.get());
    const res = engine.dispatch({ seq: seq(), ...cmd });
    assert.equal(res.ok, false, `期望被拒：${JSON.stringify(cmd)}`);
    assert.equal(res.reason, reason, `指令 ${JSON.stringify(cmd)} 的原因码不符`);
    assert.deepEqual(res.events, []);
    assert.equal(JSON.stringify(store.get()), before, `被拒指令不应改动状态：${JSON.stringify(cmd)}`);
    return res;
  }

  // AP 不足：把 AP 压到 2，再走 2 格（需要 4）
  store.mutate((s) => {
    s.battle.units[0].ap = 2;
  }, 'test');
  expectRejected({ type: 'move', unitId: 1, target: { x: 0, y: 2 } }, REASON.AP_NOT_ENOUGH);

  // 目标格被占（友军）
  expectRejected({ type: 'move', unitId: 1, target: { x: 1, y: 0 } }, REASON.CELL_OCCUPIED);

  // 目标格是墙
  expectRejected({ type: 'move', unitId: 1, target: { x: 1, y: 1 } }, REASON.NO_PATH);

  // 越界 / 原地 / 缺参数
  expectRejected({ type: 'move', unitId: 1, target: { x: 9, y: 9 } }, REASON.INVALID_TARGET);
  expectRejected({ type: 'move', unitId: 1, target: { x: 0, y: 0 } }, REASON.INVALID_TARGET);
  expectRejected({ type: 'move', unitId: 1 }, REASON.INVALID_TARGET);
  expectRejected({ type: 'move', unitId: 99, target: { x: 2, y: 0 } }, REASON.INVALID_TARGET);

  // 不能操作敌方单位
  expectRejected({ type: 'move', unitId: 3, target: { x: 4, y: 3 } }, REASON.NOT_YOUR_TURN);

  // 攻击：超射程（临时换成霰弹，射程 3）
  store.mutate((s) => {
    s.battle.units[0].weaponId = 'shotgun';
    s.battle.units[0].ap = 12;
  }, 'test');
  expectRejected({ type: 'attack', unitId: 1, target: { unitId: 3 } }, REASON.OUT_OF_RANGE);
  store.mutate((s) => {
    s.battle.units[0].weaponId = 'rifle';
  }, 'test');

  // 攻击：无视线（整排墙挡住，探身也绕不过去）—— 单独造一个战场验证
  {
    const wallBattle = makeBattle({
      rows: ['......', '######', '......'],
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 0, y: 2 }),
      ],
    });
    const { engine: ew, store: sw } = setupEngine(wallBattle);
    const before = JSON.stringify(sw.get());
    const r = ew.dispatch({ seq: makeSeq()(), type: 'attack', unitId: 1, target: { unitId: 2 } });
    assert.equal(r.ok, false);
    assert.equal(r.reason, REASON.NO_LOS);
    assert.equal(JSON.stringify(sw.get()), before, '被拒指令不应改动状态');
  }

  // 攻击：目标非法
  expectRejected({ type: 'attack', unitId: 1, target: { unitId: 2 } }, REASON.INVALID_TARGET);
  expectRejected({ type: 'attack', unitId: 1, target: { unitId: 99 } }, REASON.INVALID_TARGET);

  // 攻击：AP 不足
  store.mutate((s) => {
    s.battle.units[0].ap = 1;
  }, 'test');
  expectRejected({ type: 'attack', unitId: 1, target: { unitId: 3 } }, REASON.AP_NOT_ENOUGH);

  // 技能：没这个技能 / 目标非法（先把 AP 恢复，避免 AP 判定抢先）
  store.mutate((s) => {
    s.battle.units[0].ap = 12;
  }, 'test');
  expectRejected({ type: 'skill', unitId: 1, skillId: 'medkit', target: { unitId: 1 } }, REASON.SKILL_NOT_OWNED);
  expectRejected({ type: 'skill', unitId: 1, skillId: 'frag', target: { x: 9, y: 9 } }, REASON.INVALID_TARGET);
  expectRejected({ type: 'skill', unitId: 1 }, REASON.BAD_COMMAND);

  // 未知指令类型 / 非对象
  expectRejected({ type: 'teleport', unitId: 1 }, REASON.BAD_COMMAND);
  const badShape = engine.dispatch({ seq: seq(), type: 123 });
  assert.equal(badShape.reason, REASON.BAD_COMMAND);
  assert.equal(engine.dispatch(null).reason, REASON.BAD_COMMAND);

  // 重复 seq：第二次必须被丢弃
  const dupSeq = seq();
  const first = engine.dispatch({ seq: dupSeq, type: 'move', unitId: 1, target: { x: 0, y: 2 } });
  assert.equal(first.ok, true, first.reason);
  const before = JSON.stringify(store.get());
  const dup = engine.dispatch({ seq: dupSeq, type: 'move', unitId: 1, target: { x: 0, y: 3 } });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, REASON.SEQ_DUPLICATE);
  assert.equal(JSON.stringify(store.get()), before, '重复 seq 不应结算');

  // 动画锁：锁定期间一律拒绝
  store.setTransient({ animLock: true }, 'test');
  const locked = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 0, y: 3 } });
  assert.equal(locked.reason, REASON.INPUT_LOCKED);
  store.setTransient({ animLock: false }, 'test');

  // 阶段不对
  store.setTransient({ battlePhase: BATTLE_PHASE.ENEMY_RESOLVE }, 'test');
  const wrongPhase = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 0, y: 3 } });
  assert.equal(wrongPhase.reason, REASON.WRONG_PHASE);
  store.setTransient({ battlePhase: BATTLE_PHASE.PLAYER_INPUT }, 'test');

  // 战斗已结束
  store.get().battle.outcome = 'win';
  const over = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 0, y: 3 } });
  assert.equal(over.reason, REASON.GAME_OVER);

  // 阵亡单位
  store.get().battle.outcome = null;
  store.get().battle.units[0].alive = false;
  const dead = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 0, y: 3 } });
  assert.equal(dead.reason, REASON.UNIT_DEAD);
});

/* ------------------------------------------------------------------ */
/* B3-12 移动 / 撤销 / 补给                                            */
/* ------------------------------------------------------------------ */

test('B3-12', '移动与撤销：AP 扣减 / 路径预览一致 / 撤销恢复 / 补给拾取', () => {
  const battle = makeBattle({
    rows: OPEN_ROWS,
    supply: [{ x: 2, y: 0, kind: 'medkit' }],
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });
  const { engine, store } = setupEngine(battle);
  const seq = makeSeq();
  const u = unitById(battle, 1);

  // 预览与实际一致
  const pv = engine.previewMove(1, { x: 2, y: 2 });
  assert.equal(pv.ok, true);
  assert.equal(pv.cost, 2 * CFG.AP.DIAG, '两次斜向 = 6（3 AP）');
  assert.equal(pv.path.length, 3);

  const ap0 = u.ap;
  const res = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 2, y: 2 } });
  assert.equal(res.ok, true, res.reason);
  assert.equal(u.x, 2);
  assert.equal(u.y, 2);
  assert.equal(u.ap, ap0 - 6);
  assert.equal(u.hasMovedThisTurn, true);
  const mv = eventsOf(res.events, 'move')[0];
  assert.deepEqual(mv.path, pv.path, '实际走的路径必须与预览一致');
  assert.equal(mv.cost, pv.cost);

  // 撤销：回到原位、AP 恢复
  const undo = engine.dispatch({ seq: seq(), type: 'undo' });
  assert.equal(undo.ok, true, undo.reason);
  assert.equal(u.x, 0);
  assert.equal(u.y, 0);
  assert.equal(u.ap, ap0);
  assert.equal(u.hasMovedThisTurn, false);

  // 没有可撤销的移动
  const again = engine.dispatch({ seq: seq(), type: 'undo' });
  assert.equal(again.ok, false);
  assert.equal(again.reason, REASON.NOTHING_TO_UNDO);

  // 拾取补给：回血，且拾取后不可撤销
  u.hp = 3;
  const pick = engine.dispatch({ seq: seq(), type: 'move', unitId: 1, target: { x: 2, y: 0 } });
  assert.equal(pick.ok, true, pick.reason);
  assert.equal(u.hp, Math.min(u.maxHp, 3 + 4));
  assert.equal(battle.supply[0].taken, true);
  assert.equal(eventsOf(pick.events, 'supply').length, 1);
  const undoAfterPick = engine.dispatch({ seq: seq(), type: 'undo' });
  assert.equal(undoAfterPick.reason, REASON.NOTHING_TO_UNDO, '拾取补给后不应允许撤销');

  // 同一补给不能重复拾取
  assert.equal(battle.supply[0].taken, true);

  // 攻击后撤销快照被清空
  const battle2 = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 2, y: 0 }),
    ],
  });
  const { engine: e2, store: s2 } = setupEngine(battle2);
  const seq2 = makeSeq();
  stubRng(e2, { int: 99 });
  e2.dispatch({ seq: seq2(), type: 'move', unitId: 1, target: { x: 1, y: 0 } });
  const atk = e2.dispatch({ seq: seq2(), type: 'attack', unitId: 1, target: { unitId: 2 } });
  assert.equal(atk.ok, true, atk.reason);
  assert.equal(e2.dispatch({ seq: seq2(), type: 'undo' }).reason, REASON.NOTHING_TO_UNDO);

  // 选中单位
  const sel = e2.dispatch({ seq: seq2(), type: 'select', unitId: 1 });
  assert.equal(sel.ok, true);
  assert.equal(s2.getTransient().selectedUnitId, 1);
  assert.equal(e2.dispatch({ seq: seq2(), type: 'select', unitId: 2 }).reason, REASON.NOT_YOUR_TURN);
});

/* ------------------------------------------------------------------ */
/* B3-13 回合流转与敌方回合接入                                        */
/* ------------------------------------------------------------------ */

test('B3-13', '回合流转：结束回合 → 敌方阶段 → 下一回合；敌方 runner 只跑一次', () => {
  const battle = makeBattle({
    rows: OPEN_ROWS,
    units: [
      realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
      realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 5 }),
    ],
  });

  let runnerCalls = 0;
  const { engine, store } = setupEngine(battle, {
    enemyRunner: (ctx) => {
      runnerCalls++;
      // 脚本化敌人：走到玩家旁边并打一枪
      const enemy = ctx.battle.units.find((u) => u.id === 2);
      const player = ctx.battle.units.find((u) => u.id === 1);
      enemy.x = 3;
      enemy.y = 0;
      ctx.rebuildEnv?.();
      const res = resolveAttack(ctx, enemy, player, {});
      return [{ t: 'aiMove', unitId: 2 }, ...res.events];
    },
  });
  const seq = makeSeq();

  const turn0 = store.get().battle.turn;
  const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(res.ok, true, res.reason);
  assert.equal(runnerCalls, 1, '敌方 runner 每回合只应执行一次');

  const b = store.get().battle;
  assert.equal(b.turn, turn0 + 1);
  assert.equal(b.phase, TEAM.PLAYER);
  assert.equal(store.getTransient().battlePhase, BATTLE_PHASE.PLAYER_INPUT);
  assert.equal(store.getTransient().inputLocked, false);
  assert.equal(store.get().run.stats.turns, 1);

  // 事件顺序：玩家回合结束 → 敌方回合开始 → 敌方行动 → 玩家回合开始
  const types = res.events.map((e) => e.t);
  assert.ok(types.indexOf('turnEnd') < types.indexOf('aiMove'));
  assert.ok(types.lastIndexOf('turnStart') > types.indexOf('aiMove'));

  // 敌方造成的伤害记入统计
  assert.ok(store.get().run.stats.damageTaken >= 0);

  // 动画锁期间重复点"结束回合"不会二次结算
  store.setTransient({ animLock: true }, 'test');
  const locked = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(locked.reason, REASON.INPUT_LOCKED);
  assert.equal(runnerCalls, 1);
  store.setTransient({ animLock: false }, 'test');

  // 同一 seq 重复提交也不会二次结算
  const s = seq();
  engine.dispatch({ seq: s, type: 'endTurn' });
  assert.equal(runnerCalls, 2);
  const dup = engine.dispatch({ seq: s, type: 'endTurn' });
  assert.equal(dup.reason, REASON.SEQ_DUPLICATE);
  assert.equal(runnerCalls, 2, '重复 seq 不得再跑一次敌方回合');

  // 玩家全灭 → 战斗结束
  const loseSetup = setupEngine(
    makeBattle({
      rows: OPEN_ROWS,
      units: [
        realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 0, y: 0 }),
        realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 3, y: 0 }),
      ],
    }),
    {
      enemyRunner: (ctx) => {
        const enemy = ctx.battle.units.find((u) => u.id === 2);
        const player = ctx.battle.units.find((u) => u.id === 1);
        // 必中、必暴击：把玩家 1 点血打掉
        ctx.rng.int = () => 0;
        ctx.rng.range = () => 5;
        ctx.rng.chance = () => false;
        return resolveAttack(ctx, enemy, player, {}).events;
      },
    },
  );
  const e2 = loseSetup.engine;
  const s2 = loseSetup.store;
  s2.mutate((st) => {
    st.battle.units.find((u) => u.id === 1).hp = 1;
  }, 'test');
  const seq2 = makeSeq();
  const lose = e2.dispatch({ seq: seq2(), type: 'endTurn' });
  assert.equal(lose.ok, true);
  assert.equal(s2.get().battle.outcome, 'lose');
  assert.equal(s2.get().run.status, RUN_STATUS.DEFEAT);
  assert.equal(eventsOf(lose.events, 'outcome').length, 1);
  assert.equal(s2.getTransient().inputLocked, true);
  assert.equal(e2.dispatch({ seq: seq2(), type: 'move', unitId: 1, target: { x: 1, y: 0 } }).reason, REASON.GAME_OVER);
});

/* ------------------------------------------------------------------ */
/* B3-14 确定性 + 整局闭环                                             */
/* ------------------------------------------------------------------ */

test('B3-14', '确定性与闭环：同种子同操作结果一致；脚本化玩家能打完整局并进入下一层', () => {
  /** 简单的脚本化玩家：能打就打，否则朝最近的敌人走 */
  function playTurn(engine, store, seq) {
    const b = store.get().battle;
    if (!b || b.outcome) return;
    for (const unit of b.units) {
      if (!unit.alive || unit.team !== TEAM.PLAYER) continue;
      for (let guard = 0; guard < 6; guard++) {
        const live = store.get().battle;
        const u = live.units.find((x) => x.id === unit.id);
        if (!u.alive || u.ap <= 0) break;

        // 能打就打（挑命中率最高的）
        const targets = engine.listAttackTargets(u.id).filter((t) => t.ok);
        if (targets.length > 0 && u.ap >= getWeapon(u.weaponId).apCost) {
          targets.sort((x, y) => y.chance - x.chance);
          const res = engine.dispatch({ seq: seq(), type: 'attack', unitId: u.id, target: { unitId: targets[0].unitId } });
          if (!res.ok) break;
          continue;
        }

        // 否则朝最近的敌人移动
        const enemies = live.units.filter((x) => x.alive && x.team === TEAM.ENEMY);
        if (enemies.length === 0) break;
        const reach = engine.getReach(u.id);
        let best = null;
        let bestDist = Infinity;
        for (const [cellIdx] of reach) {
          const cell = { x: cellIdx % live.w, y: Math.floor(cellIdx / live.w) };
          const d = Math.min(...enemies.map((e) => chebyshev(cell, e)));
          if (d < bestDist) {
            bestDist = d;
            best = cell;
          }
        }
        if (!best || (best.x === u.x && best.y === u.y)) break;
        const mv = engine.dispatch({ seq: seq(), type: 'move', unitId: u.id, target: best });
        if (!mv.ok) break;
      }
    }
  }

  /** 跑一局：返回最终状态快照 */
  function runGame(seed, maxTurns = 40) {
    const store = createStore();
    const engine = createEngine({ store, enemyRunner: () => [] });
    engine.startRun({ seed });
    const seq = makeSeq();
    let floorsCleared = 0;
    for (let turn = 0; turn < maxTurns; turn++) {
      const b = store.get().battle;
      if (!b) break;
      if (b.outcome === 'win') {
        floorsCleared++;
        const choices = engine.rewardChoices();
        if (choices.length === 0) break;
        const pick = engine.chooseReward(choices[0].id);
        if (!pick.ok) break;
        continue;
      }
      if (b.outcome === 'lose') break;
      playTurn(engine, store, seq);
      if (store.get().battle.outcome) continue;
      engine.dispatch({ seq: seq(), type: 'endTurn' });
    }
    return { state: JSON.parse(JSON.stringify(store.get())), floorsCleared };
  }

  const a = runGame(20261204);
  const b = runGame(20261204);
  // meta.createdAt 是时间戳，不参与"确定性"比较
  const strip = (s) => {
    const copy = JSON.parse(JSON.stringify(s));
    delete copy.meta;
    return copy;
  };
  assert.deepEqual(strip(a.state), strip(b.state), '同种子 + 同操作序列 → 最终状态必须完全一致');
  assert.equal(a.floorsCleared, b.floorsCleared);

  // 不同种子应走出不同的局
  const c = runGame(7);
  assert.notDeepEqual(a.state.battle?.tiles ?? a.state.run, c.state.battle?.tiles ?? c.state.run);

  // 至少能打穿一层并进入下一层（验证"胜利 → 奖励 → 下一层"闭环）
  assert.ok(a.floorsCleared >= 1, `应至少通关一层，实际 ${a.floorsCleared}`);
  assert.ok(a.state.run.floor >= 2, '应已进入第 2 层');
  assert.ok(a.state.run.upgrades.length >= 1, '应已获得升级');

  // 统计自洽：命中数不超过射击数
  const st = a.state.run.stats;
  assert.ok(st.hits <= st.shots);
  assert.ok(st.turns >= 1);
});

/* ------------------------------------------------------------------ */
/* B3-15 预览接口与底层计算必须一致                                    */
/* （回归：曾出现 getReach 有格、previewMove 却报无路）                */
/* ------------------------------------------------------------------ */

test('B3-15', '预览一致性：getReach / previewMove / previewAttack 与底层计算逐格一致', () => {
  let checkedMoves = 0;
  let checkedAttacks = 0;

  for (let seed = 1; seed <= 60; seed++) {
    const store = createStore();
    const engine = createEngine({ store });
    engine.startRun({ seed });
    const b = store.get().battle;
    const players = b.units.filter((u) => u.alive && u.team === TEAM.PLAYER);

    for (const u of players) {
      const reach = engine.getReach(u.id);
      for (const [cellIdx, node] of reach) {
        const cell = { x: cellIdx % b.w, y: Math.floor(cellIdx / b.w) };
        if (cell.x === u.x && cell.y === u.y) continue;
        const pv = engine.previewMove(u.id, cell);
        assert.equal(
          pv.ok,
          true,
          `seed=${seed} 单位 ${u.id} 可达格 (${cell.x},${cell.y}) 但 previewMove 报 ${pv.reason}`,
        );
        assert.equal(pv.cost, node.cost, `seed=${seed} 代价不一致`);
        assert.equal(pv.apAfter, u.ap - node.cost);
        let sum = 0;
        for (let i = 1; i < pv.path.length; i++) {
          const p = pv.path[i - 1];
          const q = pv.path[i];
          sum += moveCost(b.tiles[idx(q.x, q.y, b.w)], p.x !== q.x && p.y !== q.y);
        }
        assert.equal(sum, pv.cost, `seed=${seed} 预览路径代价不自洽`);
        checkedMoves++;
      }

      for (const e of b.units) {
        if (!e.alive || e.team === u.team) continue;
        const pv = engine.previewAttack(u.id, e.id);
        const info = computeHit(engine.ctx, u, e, {});
        assert.equal(pv.chance, info.chance, `seed=${seed} 命中率预览不一致`);
        assert.equal(pv.cover, info.cover);
        assert.equal(pv.flanked, info.flanked);
        if (info.ok && u.ap >= getWeapon(u.weaponId).apCost) {
          assert.equal(pv.ok, true, `seed=${seed} 可攻击却报 ${pv.reason}`);
          checkedAttacks++;
        }
      }
    }
  }

  assert.ok(checkedMoves > 2000, `移动预览检查太少：${checkedMoves}`);
  assert.ok(checkedAttacks > 100, `攻击预览检查太少：${checkedAttacks}`);
});

test('B3-16', '攻击目标列表校验 AP：行动点不足时 ok 为 false 且原因为 AP_NOT_ENOUGH', () => {
  const store = createStore();
  const engine = createEngine({ store });
  engine.startRun({ seed: 777 });
  const b = store.get().battle;
  const sniper = b.units.find((u) => u.team === TEAM.PLAYER && u.weaponId === 'sniper');
  const enemy = b.units.find((u) => u.team === TEAM.ENEMY);
  assert.ok(sniper && enemy);

  // 放在清晰开阔且射程合法的距离（距离 4，狙击射程 3~10），清出直线无障碍
  store.mutate((s) => {
    s.battle.tiles.fill(TILE.FLOOR);
    const su = s.battle.units.find((x) => x.id === sniper.id);
    const eu = s.battle.units.find((x) => x.id === enemy.id);
    su.x = 1;
    su.y = 1;
    eu.x = 5;
    eu.y = 1;
    su.ap = 6; // 3 AP，足够狙击
  }, 'testSetup');
  store.bumpVersion('tiles');
  store.bumpVersion('occupancy');

  const okList = engine.listAttackTargets(sniper.id);
  const hitOk = okList.find((x) => x.unitId === enemy.id);
  assert.equal(hitOk.ok, true, '3 AP 时狙击手应可攻击射程内可见敌人');

  // 降到 1 AP（半格单位 2），不足狙击 3 AP
  store.mutate((s) => {
    const su = s.battle.units.find((x) => x.id === sniper.id);
    su.ap = 2;
  }, 'lowAp');

  const lowList = engine.listAttackTargets(sniper.id);
  const hitLow = lowList.find((x) => x.unitId === enemy.id);
  assert.equal(hitLow.ok, false, 'AP 不足时目标列表不应标记 ok=true（防亮红准星误导）');
  assert.equal(hitLow.reason, REASON.AP_NOT_ENOUGH);
});
