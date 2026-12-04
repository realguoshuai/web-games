/**
 * 指令入口（引擎）：**唯一的状态写入口**。
 *
 * 所有玩家操作都必须走 dispatch(cmd)：
 *   校验 → 变更（包在 store.mutate 里）→ 收集 GameEvent[] → 广播
 * UI 层永远不直接改状态。
 *
 * 三道防重复结算的闸：
 *  1. 指令带单调 seq：seq <= 已受理的最后一个 seq → SEQ_DUPLICATE；
 *  2. 只有 battlePhase === PLAYER_INPUT 且没有动画锁（transient.animLock）才受理；
 *  3. 逻辑瞬时结算，动画由 UI 另行回放 —— 调速/跳过动画不影响结果。
 *
 * 随机性：每次指令前把 state.rngState 灌进 rng，结算后写回，
 * 因此"同一个存档 + 同样的操作"必然得到同样的结果（可复现、可复盘）。
 *
 * 本文件不依赖 DOM。
 */

import {
  CFG,
  REASON,
  TEAM,
  BATTLE_PHASE,
  RUN_STATUS,
  OBJECTIVE,
} from '../config.js';
import { createRng, normalizeSeed } from '../core/rng.js';
import { makeEnv, idx, inBounds, isPassable } from './grid.js';
import { createNav } from './pathfinding.js';
import { createLos } from './los.js';
import { computeHit, resolveAttack, canAttack } from './combat.js';
import { validateSkill, useSkill, getSkill } from './skills.js';
import { beginSideTurn, endSideTurn } from './turn.js';
import {
  checkOutcome,
  createBattle,
  createSquad,
  rollRewards,
  applyUpgrade,
  markCleared,
  isFinalFloor,
} from './level.js';
import { generateLevel } from './mapgen.js';
import { getWeapon } from './weapons.js';
import { threatCells } from './vision.js';

/** 补给效果 */
const SUPPLY_EFFECT = Object.freeze({
  medkit: { heal: 4 },
  ammo: { cdReduce: 1 },
});

export function createEngine({ store, enemyRunner = null }) {
  const nav = createNav();
  const los = createLos();
  const rng = createRng(1);
  let envRef = null;

  /** 引擎上下文：战斗结算模块通过它读取环境 */
  const ctx = {
    store,
    nav,
    los,
    rng,
    get battle() {
      return store.get().battle;
    },
    get env() {
      return envRef;
    },
  };

  /* ---------------- 基础设施 ---------------- */

  function fail(reason, detail) {
    return { ok: false, reason, detail, events: [] };
  }

  function findUnit(battle, id) {
    return battle.units.find((u) => u.id === id) ?? null;
  }

  /** 烟雾格集合（作为额外视线阻挡） */
  function smokeCells(battle) {
    const set = new Set();
    if (!battle?.smoke) return set;
    for (const s of battle.smoke) {
      if (s.turns > 0) set.add(idx(s.x, s.y, battle.w));
    }
    return set;
  }

  /** 依据当前状态重建环境（寻路 / 视线 / 掩体的统一输入） */
  function rebuildEnv() {
    const b = ctx.battle;
    if (!b) {
      envRef = null;
      return;
    }
    const t = store.getTransient();
    envRef = makeEnv({
      w: b.w,
      h: b.h,
      tiles: b.tiles,
      units: b.units,
      tilesVersion: t.tilesVersion,
      occupancyVersion: t.occupancyVersion,
      losVersion: t.losVersion,
      extraBlockers: smokeCells(b),
    });
  }

  function syncRngIn() {
    rng.setState(store.get().rngState);
  }

  function syncRngOut() {
    const st = rng.getState();
    store.mutate((s) => {
      s.rngState = { seed: st.seed, s: st.s };
    }, 'rng');
  }

  /* ---------------- 开局 / 进层 ---------------- */

  /**
   * 开一局新游戏。
   * @param {{seed?:number|string}} [opts]
   * @returns {Array<object>} 开局事件
   */
  function startRun({ seed } = {}) {
    store.reset('newRun');
    const sd = normalizeSeed(seed ?? Date.now());
    store.mutate((s) => {
      s.meta.runId = `gzt-${sd.toString(36)}`;
      s.meta.createdAt = Date.now();
      s.rngState = { seed: sd, s: sd };
      s.run.floor = 1;
      s.run.status = RUN_STATUS.IN_BATTLE;
    }, 'newRun');
    const squad = createSquad();
    return startBattle(1, squad);
  }

  /**
   * 生成并进入某一层。
   * @param {number} floor
   * @param {Array<object>} playerUnits 玩家单位（跨层保留，含阵亡者）
   * @returns {Array<object>} 事件
   */
  function startBattle(floor, playerUnits) {
    syncRngIn();
    const level = generateLevel({ floor, rng: rng.fork(`map:${floor}`) });
    const battle = createBattle({ level, playerUnits });

    store.mutate((s) => {
      s.battle = battle;
      s.run.floor = floor;
      s.run.objective = level.objective;
      s.run.status = RUN_STATUS.IN_BATTLE;
    }, 'startBattle');

    store.resetTransient();
    nav.invalidate();
    los.invalidate();
    rebuildEnv();

    const events = [{ t: 'battleStart', floor, objective: level.objective }];
    events.push(...beginSideTurn(ctx, TEAM.PLAYER));

    const firstPlayer = battle.units.find((u) => u.alive && u.team === TEAM.PLAYER);
    store.setTransient(
      {
        battlePhase: BATTLE_PHASE.PLAYER_INPUT,
        inputLocked: false,
        selectedUnitId: firstPlayer?.id ?? null,
      },
      'phase',
    );
    syncRngOut();
    return events;
  }

  /**
   * 直接载入一个战斗状态（读档 / 自测用），跳过地图生成。
   * @param {object} battle
   */
  function loadBattle(battle) {
    store.mutate((s) => {
      s.battle = battle;
      s.run.floor = battle.floor;
      s.run.objective = battle.objective;
      s.run.status = RUN_STATUS.IN_BATTLE;
    }, 'loadBattle');
    store.resetTransient();
    nav.invalidate();
    los.invalidate();
    rebuildEnv();
    const events = beginSideTurn(ctx, TEAM.PLAYER);
    const firstPlayer = battle.units.find((u) => u.alive && u.team === TEAM.PLAYER);
    store.setTransient(
      {
        battlePhase: BATTLE_PHASE.PLAYER_INPUT,
        inputLocked: false,
        selectedUnitId: firstPlayer?.id ?? null,
      },
      'phase',
    );
    return events;
  }

  /**
   * 读档恢复：不重新结算 beginSideTurn，原样保留各单位 AP / HP / 冷却 / 状态。
   * 调用方已先用 store.replaceState(savedState) 写入状态。
   */
  function resumeFromState() {
    store.resetTransient();
    nav.invalidate();
    los.invalidate();
    rebuildEnv();
    const s = store.get();
    if (s.run.status === RUN_STATUS.IN_BATTLE && s.battle) {
      const firstPlayer = s.battle.units.find((u) => u.alive && u.team === TEAM.PLAYER);
      store.setTransient(
        {
          battlePhase: BATTLE_PHASE.PLAYER_INPUT,
          inputLocked: false,
          selectedUnitId: firstPlayer?.id ?? null,
        },
        'phase',
      );
    } else if (s.run.status === RUN_STATUS.REWARD) {
      store.setTransient(
        {
          battlePhase: BATTLE_PHASE.LEVEL_CLEAR,
          inputLocked: true,
          selectedUnitId: null,
        },
        'phase',
      );
    }
  }

  /** 过关后选一项升级并进入下一层 */
  function chooseReward(upgradeId) {
    const s0 = store.get();
    if (s0.run.status !== RUN_STATUS.REWARD) return fail(REASON.WRONG_PHASE);
    const players = s0.battle ? s0.battle.units.filter((u) => u.team === TEAM.PLAYER) : [];
    store.mutate((s) => {
      applyUpgrade(s.run, players, upgradeId);
    }, 'reward');
    const nextFloor = store.get().run.floor + 1;
    const events = startBattle(nextFloor, players);
    return { ok: true, events };
  }

  /* ---------------- 指令分发 ---------------- */

  /**
   * 处理一条玩家指令。
   * @param {object} cmd { seq, type, unitId, target, skillId }
   * @returns {{ok:boolean, reason?:string, detail?:string, events:Array<object>}}
   */
  function dispatch(cmd) {
    if (!cmd || typeof cmd !== 'object' || typeof cmd.type !== 'string') {
      return fail(REASON.BAD_COMMAND);
    }

    const t0 = store.getTransient();

    // ① seq 去重（先记录，避免动画期间堆积的重复点击在解锁后一起执行）
    if (typeof cmd.seq === 'number') {
      if (cmd.seq <= t0.lastSeq) return fail(REASON.SEQ_DUPLICATE);
      store.setTransient({ lastSeq: cmd.seq }, 'seq');
    }

    // ② 战斗是否已结束（先于阶段判断：结束后任何指令都应报 GAME_OVER，而不是 WRONG_PHASE）
    const battle = ctx.battle;
    if (!battle || battle.outcome) return fail(REASON.GAME_OVER);

    // ③ 输入锁 / 阶段
    if (t0.animLock) return fail(REASON.INPUT_LOCKED);
    if (t0.battlePhase !== BATTLE_PHASE.PLAYER_INPUT) return fail(REASON.WRONG_PHASE);

    if (cmd.type === 'select') return doSelect(cmd);
    if (cmd.type === 'endTurn') return doEndTurn();
    if (cmd.type === 'undo') return doUndo();

    if (cmd.type !== 'move' && cmd.type !== 'attack' && cmd.type !== 'skill') {
      return fail(REASON.BAD_COMMAND);
    }

    syncRngIn();
    rebuildEnv();

    let result;
    if (cmd.type === 'move') result = doMove(cmd);
    else if (cmd.type === 'attack') result = doAttack(cmd);
    else result = doSkill(cmd);

    if (!result.ok) return result;

    // ③ 结算后：重建环境、判定胜负、同步随机状态
    afterCommand(result);
    return result;
  }

  /** 指令结算后的公共收尾 */
  function afterCommand(result) {
    const b = ctx.battle;

    // 地形 / 烟雾变化会让缓存失效
    if (result.tilesChanged) store.bumpVersion('tiles');
    if (result.smokeChanged) store.bumpVersion('los');
    if (result.unitsMoved) store.bumpVersion('occupancy');

    const out = checkOutcome(b);
    if (out.result) {
      b.outcome = out.result;
      b.outcomeReason = out.reason;
      result.events.push({ t: 'outcome', result: out.result, reason: out.reason });
      const s = store.get();
      if (out.result === 'win') {
        markCleared(s.run);
      } else {
        s.run.status = RUN_STATUS.DEFEAT;
      }
      store.setTransient(
        { battlePhase: out.result === 'win' ? BATTLE_PHASE.LEVEL_CLEAR : BATTLE_PHASE.DEFEAT, inputLocked: true },
        'phase',
      );
    }

    rebuildEnv();
    syncRngOut();
    store.emit('command:done', { result, events: result.events });
  }

  /* ---------------- select ---------------- */

  function doSelect(cmd) {
    const b = ctx.battle;
    const unit = findUnit(b, cmd.unitId);
    if (!unit) return fail(REASON.INVALID_TARGET);
    if (!unit.alive) return fail(REASON.UNIT_DEAD);
    if (unit.team !== TEAM.PLAYER) return fail(REASON.NOT_YOUR_TURN);
    store.setTransient({ selectedUnitId: unit.id }, 'select');
    return { ok: true, events: [{ t: 'select', unitId: unit.id }] };
  }

  /* ---------------- move ---------------- */

  function doMove(cmd) {
    const b = ctx.battle;
    const unit = findUnit(b, cmd.unitId);
    if (!unit) return fail(REASON.INVALID_TARGET);
    if (!unit.alive) return fail(REASON.UNIT_DEAD);
    if (unit.team !== TEAM.PLAYER) return fail(REASON.NOT_YOUR_TURN);

    const to = cmd.target;
    if (!to || !Number.isInteger(to.x) || !Number.isInteger(to.y)) return fail(REASON.INVALID_TARGET);
    if (!inBounds(to.x, to.y, b.w, b.h)) return fail(REASON.INVALID_TARGET);

    const from = { x: unit.x, y: unit.y };
    if (to.x === from.x && to.y === from.y) return fail(REASON.INVALID_TARGET, '已在该格');

    const opts = { team: unit.team, ignoreId: unit.id };
    const reach = nav.reachable(envRef, from, unit.ap, opts);
    const cell = idx(to.x, to.y, b.w);
    const node = reach.get(cell);

    if (!node || !node.stop) {
      // 区分失败原因，让 UI 能给出准确提示
      if (envRef.occ.has(cell)) return fail(REASON.CELL_OCCUPIED);
      if (!isPassable(b.tiles, cell)) return fail(REASON.NO_PATH);
      const probe = nav.findPath(envRef, from, to, { ...opts, allowOccupiedTarget: true });
      if (!probe.path) return fail(probe.reason ?? REASON.NO_PATH);
      return fail(REASON.AP_NOT_ENOUGH, { need: probe.cost, have: unit.ap });
    }

    const path = nav.pathFromReach(envRef, reach, from, to);
    if (!path) return fail(REASON.NO_PATH);

    const events = [];
    let pickedSupply = false;

    store.mutate((s) => {
      const u = findUnit(s.battle, unit.id);
      const snapshot = { unitId: u.id, x: u.x, y: u.y, ap: u.ap, hasMoved: u.hasMovedThisTurn };
      u.x = to.x;
      u.y = to.y;
      u.ap -= node.cost;
      u.hasMovedThisTurn = true;
      events.push({ t: 'move', unitId: u.id, from, to: { x: to.x, y: to.y }, path, cost: node.cost, apAfter: u.ap });

      // 补给：踩上去即拾取
      const supply = s.battle.supply.find((sp) => !sp.taken && sp.x === to.x && sp.y === to.y);
      if (supply) {
        supply.taken = true;
        pickedSupply = true;
        applySupply(u, supply, events);
      }

      // 撤离区提示（真正判定胜负在 checkOutcome）
      if (s.battle.objective === OBJECTIVE.EXTRACT && s.battle.extraction?.some((c) => c.x === to.x && c.y === to.y)) {
        events.push({ t: 'extraction', unitId: u.id, x: to.x, y: to.y });
      }

      store.setTransient({ undoMove: pickedSupply ? null : snapshot }, 'undo');
    }, 'move');

    return { ok: true, events, unitsMoved: true };
  }

  function applySupply(unit, supply, events) {
    const eff = SUPPLY_EFFECT[supply.kind];
    if (supply.kind === 'medkit') {
      const before = unit.hp;
      unit.hp = Math.min(unit.maxHp, unit.hp + eff.heal);
      events.push({ t: 'supply', kind: supply.kind, x: supply.x, y: supply.y, unitId: unit.id });
      events.push({ t: 'heal', unitId: unit.id, by: null, amount: unit.hp - before, hpBefore: before, hpAfter: unit.hp });
    } else if (supply.kind === 'ammo') {
      for (const sk of unit.skills) {
        if (sk.cd > 0) sk.cd = Math.max(0, sk.cd - eff.cdReduce);
      }
      events.push({ t: 'supply', kind: supply.kind, x: supply.x, y: supply.y, unitId: unit.id });
    }
  }

  /* ---------------- undo ---------------- */

  function doUndo() {
    const t = store.getTransient();
    const snap = t.undoMove;
    if (!snap) return fail(REASON.NOTHING_TO_UNDO);
    const b = ctx.battle;
    const unit = findUnit(b, snap.unitId);
    if (!unit || !unit.alive) {
      store.setTransient({ undoMove: null }, 'undo');
      return fail(REASON.NOTHING_TO_UNDO);
    }

    const events = [];
    store.mutate((s) => {
      const u = findUnit(s.battle, snap.unitId);
      const from = { x: u.x, y: u.y };
      u.x = snap.x;
      u.y = snap.y;
      u.ap = snap.ap;
      u.hasMovedThisTurn = snap.hasMoved;
      events.push({ t: 'undo', unitId: u.id, from, to: { x: u.x, y: u.y }, apAfter: u.ap });
    }, 'undo');
    store.setTransient({ undoMove: null }, 'undo');

    rebuildEnv();
    return { ok: true, events, unitsMoved: true };
  }

  /* ---------------- attack ---------------- */

  function doAttack(cmd) {
    const b = ctx.battle;
    const unit = findUnit(b, cmd.unitId);
    if (!unit) return fail(REASON.INVALID_TARGET);
    const targetId = cmd.target?.unitId ?? cmd.targetId;
    const target = findUnit(b, targetId);
    if (!target) return fail(REASON.INVALID_TARGET);

    const pre = canAttack(ctx, unit, target);
    if (!pre.ok) return fail(pre.reason);

    const events = [];
    let res;
    store.mutate((s) => {
      const u = findUnit(s.battle, unit.id);
      const tg = findUnit(s.battle, target.id);
      res = resolveAttack(ctx, u, tg, {});
      if (!res.ok) return;
      events.push(...res.events);
      recordStats(s.run.stats, res, u, tg);
      store.setTransient({ undoMove: null }, 'undo');
    }, 'attack');

    if (!res.ok) return fail(res.reason);
    return { ok: true, events, unitsMoved: false };
  }

  function recordStats(stats, res, attacker, target) {
    if (attacker.team === TEAM.PLAYER) {
      stats.shots += 1;
      if (res.hit) {
        stats.hits += 1;
        stats.damageDealt += res.dmg;
        if (res.killed) stats.kills += 1;
      }
    }
    if (target.team === TEAM.PLAYER && res.hit) {
      stats.damageTaken += res.dmg;
    }
  }

  /* ---------------- skill ---------------- */

  function doSkill(cmd) {
    const b = ctx.battle;
    const unit = findUnit(b, cmd.unitId);
    if (!unit) return fail(REASON.INVALID_TARGET);
    if (!unit.alive) return fail(REASON.UNIT_DEAD);
    if (unit.team !== TEAM.PLAYER) return fail(REASON.NOT_YOUR_TURN);
    if (typeof cmd.skillId !== 'string') return fail(REASON.BAD_COMMAND);

    const check = validateSkill(ctx, unit, cmd.skillId, cmd.target);
    if (!check.ok) return fail(check.reason, check.detail);

    const events = [];
    let res;
    store.mutate((s) => {
      const u = findUnit(s.battle, unit.id);
      res = useSkill(ctx, u, cmd.skillId, cmd.target);
      if (!res.ok) return;
      events.push(...res.events);
      store.setTransient({ undoMove: null }, 'undo');
    }, 'skill');

    if (!res.ok) return fail(res.reason);
    return {
      ok: true,
      events,
      tilesChanged: res.tilesChanged === true,
      smokeChanged: res.smokeChanged === true,
      unitsMoved: false,
    };
  }

  /* ---------------- endTurn ---------------- */

  function doEndTurn() {
    const events = [];
    store.setTransient({ battlePhase: BATTLE_PHASE.PLAYER_RESOLVE, inputLocked: true, undoMove: null }, 'phase');

    // 玩家回合结束
    events.push(...endSideTurn(ctx, TEAM.PLAYER));

    // 敌方回合
    store.mutate((s) => {
      s.battle.phase = TEAM.ENEMY;
    }, 'phase');
    store.setTransient({ battlePhase: BATTLE_PHASE.ENEMY_TURN_START }, 'phase');
    events.push(...beginSideTurn(ctx, TEAM.ENEMY));
    rebuildEnv();

    if (enemyRunner) {
      store.setTransient({ battlePhase: BATTLE_PHASE.ENEMY_RESOLVE }, 'phase');
      syncRngIn();
      const enemyEvents = enemyRunner(ctx) ?? [];
      events.push(...enemyEvents);
      syncRngOut();
      rebuildEnv();
    }

    // 胜负判定（敌方行动可能导致玩家全灭）
    const b = ctx.battle;
    const out = checkOutcome(b);
    if (out.result) {
      b.outcome = out.result;
      b.outcomeReason = out.reason;
      events.push({ t: 'outcome', result: out.result, reason: out.reason });
      const s = store.get();
      if (out.result === 'win') markCleared(s.run);
      else s.run.status = RUN_STATUS.DEFEAT;
      store.setTransient(
        { battlePhase: out.result === 'win' ? BATTLE_PHASE.LEVEL_CLEAR : BATTLE_PHASE.DEFEAT, inputLocked: true },
        'phase',
      );
      store.emit('command:done', { result: { ok: true, events }, events });
      return { ok: true, events };
    }

    // 回到玩家回合
    store.mutate((s) => {
      s.battle.turn += 1;
      s.battle.phase = TEAM.PLAYER;
      s.run.stats.turns += 1;
      tickSmoke(s.battle, events);
    }, 'turn');
    events.push(...beginSideTurn(ctx, TEAM.PLAYER));
    rebuildEnv();

    const firstPlayer = b.units.find((u) => u.alive && u.team === TEAM.PLAYER);
    store.setTransient(
      {
        battlePhase: BATTLE_PHASE.PLAYER_INPUT,
        inputLocked: false,
        selectedUnitId: firstPlayer?.id ?? null,
      },
      'phase',
    );

    store.emit('command:done', { result: { ok: true, events }, events });
    return { ok: true, events };
  }

  /** 烟雾按"回合"递减，失效移除 */
  function tickSmoke(battle, events) {
    if (!battle.smoke || battle.smoke.length === 0) return;
    for (const s of battle.smoke) s.turns -= 1;
    const expired = battle.smoke.filter((s) => s.turns <= 0);
    battle.smoke = battle.smoke.filter((s) => s.turns > 0);
    if (expired.length > 0) {
      events.push({ t: 'smokeEnd', cells: expired.map((s) => ({ x: s.x, y: s.y })) });
      store.bumpVersion('los');
    }
  }

  /* ---------------- 预览（只读，UI 用） ---------------- */

  /** 某单位的可达范围（只含可停留的格子，Map<格子下标, {cost, prev}>） */
  function getReach(unitId) {
    const b = ctx.battle;
    if (!b) return new Map();
    const unit = findUnit(b, unitId);
    if (!unit || !unit.alive) return new Map();
    rebuildEnv();
    return nav.stoppable(
      nav.reachable(envRef, { x: unit.x, y: unit.y }, unit.ap, { team: unit.team, ignoreId: unit.id }),
    );
  }

  /** 移动预览：路径、代价、剩余 AP；不可行时给出原因 */
  function previewMove(unitId, to) {
    const b = ctx.battle;
    const unit = b && findUnit(b, unitId);
    if (!unit || !unit.alive) return { ok: false, reason: REASON.INVALID_TARGET };
    if (!to || !inBounds(to.x, to.y, b.w, b.h)) return { ok: false, reason: REASON.INVALID_TARGET };
    rebuildEnv();
    const opts = { team: unit.team, ignoreId: unit.id };
    const reach = nav.reachable(envRef, unit, unit.ap, opts);
    const cell = idx(to.x, to.y, b.w);
    const node = reach.get(cell);
    if (!node || !node.stop) {
      if (envRef.occ.has(cell)) return { ok: false, reason: REASON.CELL_OCCUPIED };
      const probe = nav.findPath(envRef, unit, to, { ...opts, allowOccupiedTarget: true });
      if (!probe.path) return { ok: false, reason: probe.reason ?? REASON.NO_PATH };
      return { ok: false, reason: REASON.AP_NOT_ENOUGH, need: probe.cost, have: unit.ap };
    }
    const path = nav.pathFromReach(envRef, reach, unit, to);
    if (!path) return { ok: false, reason: REASON.NO_PATH };
    return { ok: true, path, cost: node.cost, apAfter: unit.ap - node.cost };
  }

  /** 攻击预览：命中率、掩体、明细、期望伤害 */
  function previewAttack(unitId, targetId) {
    const b = ctx.battle;
    const unit = b && findUnit(b, unitId);
    const target = b && findUnit(b, targetId);
    if (!unit || !target) return { ok: false, reason: REASON.INVALID_TARGET };
    if (!unit.alive) return { ok: false, reason: REASON.UNIT_DEAD };
    if (!target.alive) return { ok: false, reason: REASON.INVALID_TARGET };
    if (target.team === unit.team) return { ok: false, reason: REASON.INVALID_TARGET };
    rebuildEnv();
    const info = computeHit(ctx, unit, target, {});
    const weapon = getWeapon(unit.weaponId);
    if (!info.ok) return { ...info, ok: false, apCost: weapon.apCost };
    if (unit.ap < weapon.apCost) {
      return { ...info, ok: false, reason: REASON.AP_NOT_ENOUGH, apCost: weapon.apCost };
    }
    const expected = (weapon.dmgMin + weapon.dmgMax) / 2 + (unit.dmgBonus ?? 0) - target.armor;
    return { ...info, ok: true, apCost: weapon.apCost, expected: Math.max(CFG.COMBAT.MIN_DAMAGE, expected) };
  }

  /** 技能预览：是否可用 + 作用范围 */
  function previewSkill(unitId, skillId, target) {
    const b = ctx.battle;
    const unit = b && findUnit(b, unitId);
    if (!unit) return { ok: false, reason: REASON.INVALID_TARGET };
    rebuildEnv();
    const check = validateSkill(ctx, unit, skillId, target);
    if (!check.ok) return check;
    const skill = getSkill(skillId);
    let cells = null;
    if (skill.target === 'cell' && target && Number.isInteger(target.x)) {
      cells = [];
      for (let y = Math.max(0, target.y - skill.radius); y <= Math.min(b.h - 1, target.y + skill.radius); y++) {
        for (let x = Math.max(0, target.x - skill.radius); x <= Math.min(b.w - 1, target.x + skill.radius); x++) {
          cells.push({ x, y });
        }
      }
    }
    return { ok: true, skill, cells };
  }

  /** 全部可攻击目标及其命中率（UI 高亮用；同时校验 AP 是否足够开火） */
  function listAttackTargets(unitId) {
    const b = ctx.battle;
    const unit = b && findUnit(b, unitId);
    if (!unit || !unit.alive) return [];
    rebuildEnv();
    const weapon = getWeapon(unit.weaponId);
    const hasAp = unit.ap >= weapon.apCost;
    const out = [];
    for (const u of b.units) {
      if (!u.alive || u.team === unit.team) continue;
      const info = computeHit(ctx, unit, u, {});
      if (info.ok && !hasAp) {
        out.push({ unitId: u.id, ...info, ok: false, reason: REASON.AP_NOT_ENOUGH, apCost: weapon.apCost });
      } else {
        out.push({ unitId: u.id, ...info, apCost: weapon.apCost });
      }
    }
    return out;
  }

  /**
   * 所有"已被发现"敌人的警戒范围并集（危险区）。
   * @param {(unit:object)=>boolean} [filter] 只统计满足条件的敌人（UI 用它过滤未发现的敌人，
   *        避免把未探索区域的情报泄露给玩家）
   */
  function threatZones(filter = null) {
    const b = ctx.battle;
    const out = new Set();
    if (!b) return out;
    rebuildEnv();
    for (const u of b.units) {
      if (!u.alive || u.team !== TEAM.ENEMY) continue;
      if (filter && !filter(u)) continue;
      const weapon = getWeapon(u.weaponId);
      for (const i of threatCells(envRef, { x: u.x, y: u.y }, {
        nav,
        los,
        range: weapon.maxRange,
        budget: u.maxAp,
        team: u.team,
        ignoreId: u.id,
      })) {
        out.add(i);
      }
    }
    return out;
  }

  /** 当前可选的升级项（过关后，纯只读不推进 rngState，读档前后选项一致） */
  function rewardChoices() {
    const s = store.get();
    if (s.run.status !== RUN_STATUS.REWARD) return [];
    const baseSeed = s.rngState?.seed ?? s.battle?.seed ?? 1;
    const rewardRng = createRng(baseSeed).fork(`reward:${s.run.floor}`);
    return rollRewards(rewardRng, s.run);
  }

  return {
    ctx,
    nav,
    los,
    dispatch,
    startRun,
    startBattle,
    loadBattle,
    resumeFromState,
    chooseReward,
    rebuildEnv,
    getReach,
    previewMove,
    previewAttack,
    previewSkill,
    listAttackTargets,
    threatZones,
    rewardChoices,
    isFinalFloor,
  };
}
