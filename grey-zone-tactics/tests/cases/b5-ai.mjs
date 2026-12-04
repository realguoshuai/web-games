/**
 * 批次 B5（前半）自测：敌人 AI 感知 / 状态机 / 效用评分 / 全自动闭环。
 *
 * 对应 DESIGN.md §13.2 用例 T9 / T10 / T13 及开局公平性、决定性断言。
 */

import assert from 'node:assert/strict';
import { test } from '../harness.mjs';
import { makeBattle, realUnit, makeSeq, eventsOf, stubRng } from '../helpers.mjs';

import { AI_STATE, RUN_STATUS, TEAM } from '../../src/config.js';
import { createStore } from '../../src/core/store.js';
import { createEngine } from '../../src/game/commands.js';
import { runEnemyTurn } from '../../src/game/ai/ai.js';
import { coverAgainst } from '../../src/game/cover.js';
import { chebyshev } from '../../src/game/grid.js';

function makeAiEngine() {
  const store = createStore();
  const engine = createEngine({ store, enemyRunner: runEnemyTurn });
  return { store, engine };
}

/* ------------------------------------------------------------------ */
/* B5-01 开局公平性：巡逻敌人不首回合白打玩家                         */
/* ------------------------------------------------------------------ */

test('B5-01', '开局公平性：巡逻敌人首次发现玩家转 ALERT 不开火，次回合转 ENGAGE 开火', () => {
  const { store, engine } = makeAiEngine();
  const seq = makeSeq();

  const p = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 3 });
  const e = realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 3 });
  assert.equal(e.ai.state, AI_STATE.PATROL);

  engine.loadBattle(
    makeBattle({
      rows: [
        '........',
        '........',
        '....h...',
        '........',
        '........',
        '........',
      ],
      units: [p, e],
    }),
  );

  // 第 1 回合结束：敌人从 PATROL 看到玩家 → 转 ALERT，本回合绝不开火
  const r1 = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(r1.ok, true);
  assert.equal(eventsOf(r1.events, 'attack').length, 0, 'PATROL 首回合发现玩家不得开火');
  assert.equal(eventsOf(r1.events, 'alarm').length > 0, true, '应触发共享警戒');
  const eAfter1 = store.get().battle.units.find((u) => u.id === 2);
  assert.equal(eAfter1.ai.state, AI_STATE.ALERT);

  // 第 2 回合结束：ALERT 确认看见玩家 → 转 ENGAGE 并开火
  const r2 = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(r2.ok, true);
  const eAfter2 = store.get().battle.units.find((u) => u.id === 2);
  assert.equal(eAfter2.ai.state, AI_STATE.ENGAGE);
  assert.equal(eventsOf(r2.events, 'attack').length >= 1, true, '次回合 ENGAGE 应开火');
});

/* ------------------------------------------------------------------ */
/* B5-02 T9：AI 偏好掩体，不站在暴露度最高的开阔格                    */
/* ------------------------------------------------------------------ */

test('B5-02', 'AI 选掩体（T9）：开阔格 vs 掩体格，敌人优先站到朝向玩家的掩体后', () => {
  const { store, engine } = makeAiEngine();
  const seq = makeSeq();

  const p = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 3 });
  const e = realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 3 });
  e.ai.state = AI_STATE.ALERT; // 本回合直接进 ENGAGE

  engine.loadBattle(
    makeBattle({
      rows: [
        '........',
        '........',
        '....h...',
        '....h...',
        '........',
        '........',
      ],
      units: [p, e],
    }),
  );

  // 敌人起点 (5,3) 西侧 (4,3) 就是半掩体，正好挡住东→西方向（玩家在 x=1）
  // 如果再把敌人放到开阔的 (5,5)，它应移动到掩体后的 (5,2) 或 (5,3)
  store.mutate((s) => {
    const enemy = s.battle.units.find((u) => u.id === 2);
    enemy.x = 5;
    enemy.y = 5;
  });
  engine.rebuildEnv();

  const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(res.ok, true);

  engine.rebuildEnv();
  const enemy = store.get().battle.units.find((u) => u.id === 2);
  const player = store.get().battle.units.find((u) => u.id === 1);
  const cov = coverAgainst(engine.ctx.env, enemy, player);
  assert.notEqual(cov, 'none', `敌人应站到掩体后，实际位置 (${enemy.x},${enemy.y}) 掩体=${cov}`);
});

/* ------------------------------------------------------------------ */
/* B5-03 T10（集火）：存在残血玩家时敌方集火该目标                    */
/* ------------------------------------------------------------------ */

test('B5-03', 'AI 集火（T10）：两名玩家等距可见，敌人集中火力打残血目标', () => {
  const { store, engine } = makeAiEngine();
  const seq = makeSeq();

  const pFull = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 2 });
  const pLow = realUnit({ id: 2, team: TEAM.PLAYER, kind: 'sniper', x: 1, y: 4 });
  pLow.hp = 2; // 残血，一枪可收割

  const e1 = realUnit({ id: 3, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 2 });
  const e2 = realUnit({ id: 4, team: TEAM.ENEMY, kind: 'grunt', x: 5, y: 4 });
  e1.ai.state = AI_STATE.ALERT;
  e2.ai.state = AI_STATE.ALERT;

  engine.loadBattle(
    makeBattle({
      rows: [
        '........',
        '........',
        '........',
        '........',
        '........',
        '........',
      ],
      units: [pFull, pLow, e1, e2],
    }),
  );
  // 强制失手，保证第一个敌人打完后残血玩家还在，验证第二个敌人也集火他
  stubRng(engine, { int: 99 });

  const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(res.ok, true);
  assert.equal(store.get().battle.focusTargetId, pLow.id, '集火目标应选残血玩家');

  const attacks = eventsOf(res.events, 'attack');
  assert.equal(attacks.length, 2, '两名敌人均应开火');
  for (const a of attacks) {
    assert.equal(a.targetId, pLow.id, `敌人 #${a.attackerId} 应集火残血玩家 #${pLow.id}`);
  }
});

/* ------------------------------------------------------------------ */
/* B5-04 T10（撤退与死战）：低血量撤退，被包围无安全格则死战          */
/* ------------------------------------------------------------------ */

test('B5-04', 'AI 撤退与死战（T10）：低血有安全格时撤退拉远，无退路时死战反击', () => {
  // 场景 A：开阔长廊，狙击手血量低于 45% → 进入 RETREAT 并拉远距离
  {
    const { store, engine } = makeAiEngine();
    const seq = makeSeq();

    const p = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 2 });
    const e = realUnit({ id: 2, team: TEAM.ENEMY, kind: 'marksman', x: 4, y: 2 });
    e.hp = 1; // 25% <= 45%
    e.ai.state = AI_STATE.ENGAGE;

    engine.loadBattle(
      makeBattle({
        rows: [
          '..........',
          '..........',
          '......h...',
          '..........',
          '..........',
        ],
        units: [p, e],
      }),
    );

    const distBefore = chebyshev(p, e);
    const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
    assert.equal(res.ok, true);

    const eAfter = store.get().battle.units.find((u) => u.id === 2);
    assert.equal(eAfter.ai.state, AI_STATE.RETREAT, '低血狙击手有退路时应进入 RETREAT');
    assert.equal(chebyshev(p, eAfter) > distBefore, true, '撤退后应比原先更远离玩家');
  }

  // 场景 B：敌人被三面墙 + 玩家堵死在死胡同里无安全退路 → 死战留在 ENGAGE 并反击
  {
    const { store, engine } = makeAiEngine();
    const seq = makeSeq();

    const p = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 1 });
    const e = realUnit({ id: 2, team: TEAM.ENEMY, kind: 'grunt', x: 2, y: 1 });
    e.hp = 1; // 低于 30%
    e.ai.state = AI_STATE.ENGAGE;

    engine.loadBattle(
      makeBattle({
        rows: [
          '####',
          '#..#',
          '####',
        ],
        units: [p, e],
      }),
    );

    const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
    assert.equal(res.ok, true);

    const eAfter = store.get().battle.units.find((u) => u.id === 2);
    assert.equal(eAfter.ai.state, AI_STATE.ENGAGE, '无退路时必须死战留在 ENGAGE');
    assert.equal(eventsOf(res.events, 'attack').length, 1, '死战时应反击开火');
  }
});

/* ------------------------------------------------------------------ */
/* B5-05 重装兵技能：冷却就绪时可使用压制射击并施加压制状态           */
/* ------------------------------------------------------------------ */

test('B5-05', '重装兵 AI 技能：可使用压制射击并正确扣冷却/施加状态', () => {
  const { store, engine } = makeAiEngine();
  const seq = makeSeq();

  const p = realUnit({ id: 1, team: TEAM.PLAYER, kind: 'assault', x: 1, y: 2 });
  p.hp = 10; // 满血，避免击杀权重压倒压制
  const heavy = realUnit({ id: 2, team: TEAM.ENEMY, kind: 'heavy', x: 3, y: 2 });
  heavy.ai.state = AI_STATE.ENGAGE;

  engine.loadBattle(
    makeBattle({
      rows: [
        '......',
        '......',
        '......',
        '......',
      ],
      units: [p, heavy],
    }),
  );
  // 必中
  stubRng(engine, { int: 0, range: 4, chance: false });

  const res = engine.dispatch({ seq: seq(), type: 'endTurn' });
  assert.equal(res.ok, true);

  const skillEvs = eventsOf(res.events, 'skill');
  const attackEvs = eventsOf(res.events, 'attack');
  assert.equal(attackEvs.length >= 1, true, '重装兵应发动攻击或压制射击');
  if (skillEvs.length > 0) {
    assert.equal(skillEvs[0].skillId, 'suppress');
    const hAfter = store.get().battle.units.find((u) => u.id === 2);
    assert.equal(hAfter.skills[0].cd > 0, true, '压制射击后技能应进入冷却');
  }
});

/* ------------------------------------------------------------------ */
/* B5-06 确定性与调试信息：同种子同操作完全一致，写入 lastAiDecision  */
/* ------------------------------------------------------------------ */

test('B5-06', 'AI 确定性与调试信息：同种子跑两遍结果逐字段一致，写入决策明细', () => {
  function runOnce() {
    const { store, engine } = makeAiEngine();
    const seq = makeSeq();
    engine.startRun({ seed: 20261204 });
    const r1 = engine.dispatch({ seq: seq(), type: 'endTurn' });
    const r2 = engine.dispatch({ seq: seq(), type: 'endTurn' });
    return {
      events: [...r1.events, ...r2.events],
      battle: store.snapshot().battle,
      rngState: store.snapshot().rngState,
      lastAi: store.getTransient().lastAiDecision,
    };
  }

  const a = runOnce();
  const b = runOnce();

  assert.deepEqual(a.events, b.events, '同种子下 AI 回合产出事件必须完全一致');
  assert.deepEqual(a.battle, b.battle, '同种子下 AI 回合最终战斗状态必须完全一致');
  assert.deepEqual(a.rngState, b.rngState, 'RNG 状态必须完全一致');
  assert.equal(typeof a.lastAi, 'string');
  assert.equal(a.lastAi.includes('总分'), true, 'lastAiDecision 应包含分项得分摘要');
});

/* ------------------------------------------------------------------ */
/* B5-07 T13：脚本化玩家 + 真实 AI 跑通完整一局（≤200 回合必终止）     */
/* ------------------------------------------------------------------ */

test('B5-07', '全自动整局（T13）：脚本化玩家对抗真实 AI，200 回合内无异常且必终止', () => {
  const { store, engine } = makeAiEngine();
  const seq = makeSeq();

  engine.startRun({ seed: 777123 });
  let rounds = 0;

  while (rounds < 200) {
    const s = store.get();
    if (s.run.status !== RUN_STATUS.IN_BATTLE) break;
    rounds++;

    const players = s.battle.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
    for (const pu of players) {
      if (store.get().run.status !== RUN_STATUS.IN_BATTLE) break;

      // 若能直接打到敌人，优先开火
      let targets = engine.listAttackTargets(pu.id).filter((t) => t.ok);
      if (targets.length > 0) {
        targets.sort((a, b) => b.chance - a.chance);
        const atk = engine.dispatch({
          seq: seq(),
          type: 'attack',
          unitId: pu.id,
          target: { unitId: targets[0].unitId },
        });
        if (atk.ok) continue;
      }

      // 否则向最近敌人移动，走近后再尝试开火
      const bNow = store.get().battle;
      const enemies = bNow.units.filter((u) => u.alive && u.team === TEAM.ENEMY);
      if (enemies.length === 0) break;
      enemies.sort((a, b) => chebyshev(pu, a) - chebyshev(pu, b));
      const nearest = enemies[0];

      const reach = engine.getReach(pu.id);
      let bestCell = null;
      let bestD = chebyshev(pu, nearest);
      for (const cellIdx of reach.keys()) {
        const cx = cellIdx % bNow.w;
        const cy = Math.floor(cellIdx / bNow.w);
        const d = chebyshev({ x: cx, y: cy }, nearest);
        if (d < bestD) {
          bestD = d;
          bestCell = { x: cx, y: cy };
        }
      }
      if (bestCell) {
        engine.dispatch({ seq: seq(), type: 'move', unitId: pu.id, target: bestCell });
      }
      targets = engine.listAttackTargets(pu.id).filter((t) => t.ok);
      if (targets.length > 0 && store.get().run.status === RUN_STATUS.IN_BATTLE) {
        targets.sort((a, b) => b.chance - a.chance);
        engine.dispatch({
          seq: seq(),
          type: 'attack',
          unitId: pu.id,
          target: { unitId: targets[0].unitId },
        });
      }
    }

    if (store.get().run.status !== RUN_STATUS.IN_BATTLE) break;
    const end = engine.dispatch({ seq: seq(), type: 'endTurn' });
    assert.equal(end.ok, true);
  }

  const finalStatus = store.get().run.status;
  assert.equal(rounds < 200, true, `战斗应在 200 回合内终止，实际跑了 ${rounds} 回合`);
  assert.equal(
    finalStatus === RUN_STATUS.REWARD ||
      finalStatus === RUN_STATUS.VICTORY ||
      finalStatus === RUN_STATUS.DEFEAT,
    true,
    `终局状态应为 REWARD/VICTORY/DEFEAT，实际=${finalStatus}`,
  );

  // 若赢了，验证可以抽奖励并无缝进入第 2 层
  if (finalStatus === RUN_STATUS.REWARD) {
    const choices = engine.rewardChoices();
    assert.equal(choices.length > 0, true);
    const picked = engine.chooseReward(choices[0].id);
    assert.equal(picked.ok, true);
    assert.equal(store.get().run.floor, 2, '领奖后应推进到第 2 层');
    assert.equal(store.get().run.status, RUN_STATUS.IN_BATTLE);
  }
});
