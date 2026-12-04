/**
 * 层推进：战斗状态组装、胜负判定、升级奖励。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, OBJECTIVE, RUN_STATUS, TEAM } from '../config.js';
import { createUnit, PLAYER_SQUAD, UPGRADES, applyUpgradeToUnit } from './units.js';

/**
 * 由地图生成结果 + 单位列表组装 BattleState。
 *
 * @param {object} p
 * @param {object} p.level  generateLevel() 的结果
 * @param {Array<object>} p.playerUnits 已创建好的玩家单位（会按出生点摆放）
 * @param {object} [p.run] 传入 run 以便继承已获得的升级
 * @returns {object} BattleState
 */
export function createBattle({ level, playerUnits, run = null }) {
  const units = [];

  // 玩家：按固定编成顺序对应出生点
  playerUnits.forEach((u, i) => {
    const spawn = level.playerSpawns[i] ?? level.playerSpawns[0];
    u.x = spawn.x;
    u.y = spawn.y;
    units.push(u);
  });

  let nextId = playerUnits.reduce((m, u) => Math.max(m, u.id), 0) + 1;

  // 敌人：按层数缩放，精英带标记
  for (const e of level.enemySpawns) {
    units.push(
      createUnit({
        id: nextId++,
        team: TEAM.ENEMY,
        kind: e.kind,
        x: e.x,
        y: e.y,
        floor: level.floor,
        elite: e.elite,
        patrol: e.patrol,
      }),
    );
  }

  return {
    floor: level.floor,
    w: level.w,
    h: level.h,
    seed: level.seed,
    tiles: level.tiles,
    objective: level.objective,
    extraction: level.extraction,
    supply: level.supply.map((s) => ({ ...s })),
    smoke: [],
    units,
    nextUnitId: nextId,
    turn: 1,
    phase: TEAM.PLAYER,
    activeUnitId: null,
    alarm: { raised: false, turn: 0, lastKnown: null },
    focusTargetId: null,
    outcome: null,
    outcomeReason: null,
  };
}

/**
 * 生成一局新游戏的玩家小队（3 名单位）。
 * @param {Array<string>} [upgrades] 已获得的升级 id 列表（新局为空）
 */
export function createSquad(upgrades = []) {
  return PLAYER_SQUAD.map((kind, i) => {
    const u = createUnit({ id: i + 1, team: TEAM.PLAYER, kind, x: 0, y: 0 });
    for (const up of upgrades) applyUpgradeToUnit(u, up);
    return u;
  });
}

/** 存活单位是否全部站在撤离区 */
export function isExtractionComplete(battle) {
  if (battle.objective !== OBJECTIVE.EXTRACT || !battle.extraction) return false;
  const alive = battle.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
  if (alive.length === 0) return false;
  return alive.every((u) => battle.extraction.some((c) => c.x === u.x && c.y === u.y));
}

/**
 * 胜负判定。
 *
 * 胜利条件（任一满足）：
 *  - 敌人全灭（无论哪种目标：没有敌人阻拦，行动自然完成）；
 *  - 撤离目标下，所有存活玩家单位都在撤离区。
 * 失败条件：玩家单位全灭。
 *
 * @returns {{result:'win'|'lose'|null, reason:string|null}}
 */
export function checkOutcome(battle) {
  const players = battle.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
  const enemies = battle.units.filter((u) => u.alive && u.team === TEAM.ENEMY);

  if (players.length === 0) return { result: 'lose', reason: '全队阵亡' };
  if (enemies.length === 0) return { result: 'win', reason: '敌人已肃清' };
  if (isExtractionComplete(battle)) return { result: 'win', reason: '全员撤离' };
  return { result: null, reason: null };
}

/** 是否已通关全部层 */
export function isFinalFloor(floor) {
  return floor >= CFG.DIFFICULTY.FINAL_FLOOR;
}

/**
 * 抽取升级奖励（不重复；不可叠加的已拥有项会被排除）。
 * @param {object} rng
 * @param {object} run
 * @returns {Array<object>} 最多 CFG.REWARD.CHOICES 项
 */
export function rollRewards(rng, run) {
  const owned = new Set(run?.upgrades ?? []);
  const pool = UPGRADES.filter((u) => u.stackable || !owned.has(u.id));
  const shuffled = rng.shuffle(pool);
  return shuffled.slice(0, Math.min(CFG.REWARD.CHOICES, shuffled.length));
}

/**
 * 应用一项升级：记录到 run，并作用到所有玩家单位。
 * @param {object} run
 * @param {Array<object>} units 玩家单位（跨层保留的那批）
 * @param {string} upgradeId
 */
export function applyUpgrade(run, units, upgradeId) {
  run.upgrades.push(upgradeId);
  for (const u of units) {
    if (u.team === TEAM.PLAYER) applyUpgradeToUnit(u, upgradeId);
  }
  return run;
}

/** 过关后的状态迁移：run.status → REWARD 或 VICTORY */
export function markCleared(run) {
  run.status = isFinalFloor(run.floor) ? RUN_STATUS.VICTORY : RUN_STATUS.REWARD;
  return run.status;
}
