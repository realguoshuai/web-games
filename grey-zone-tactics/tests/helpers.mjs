/**
 * 测试共享工具：字符画地图、单位桩、战斗状态、随机数桩。
 */

import { TILE, TEAM } from '../src/config.js';
import { idx, makeEnv } from '../src/game/grid.js';
import { createUnit } from '../src/game/units.js';

const CH = { '.': TILE.FLOOR, '#': TILE.WALL, h: TILE.HALF_COVER, F: TILE.FULL_COVER, '~': TILE.RUBBLE };

/** 字符画 → 地图（'.' 地板 / '#' 墙 / 'h' 半掩体 / 'F' 全掩体 / '~' 碎石） */
export function parseMap(rows) {
  const h = rows.length;
  const w = rows[0].length;
  const tiles = new Array(w * h);
  rows.forEach((row, y) => {
    if (row.length !== w) throw new Error(`第 ${y} 行宽度不一致：${row}`);
    for (let x = 0; x < w; x++) {
      const t = CH[row[x]];
      if (t === undefined) throw new Error(`未知地形字符 "${row[x]}"`);
      tiles[idx(x, y, w)] = t;
    }
  });
  return { w, h, tiles };
}

export function envOf(map, units = [], extra = {}) {
  return makeEnv({ w: map.w, h: map.h, tiles: map.tiles, units, ...extra });
}

/** 最小单位桩（寻路 / 视线 / 掩体测试用） */
export function unit(id, team, x, y) {
  return { id, team, x, y, alive: true };
}

/** 真实单位（战斗结算测试用） */
export function realUnit({ id, team, kind, x, y, floor = 1, elite = false }) {
  return createUnit({ id, team, kind, x, y, floor, elite });
}

/**
 * 手搓一个战斗状态（跳过地图生成），配合 engine.loadBattle 使用。
 */
export function makeBattle({
  rows,
  units,
  objective = 'eliminate',
  extraction = null,
  supply = [],
  floor = 1,
  smoke = [],
}) {
  const map = parseMap(rows);
  return {
    floor,
    w: map.w,
    h: map.h,
    seed: 1,
    tiles: map.tiles,
    objective,
    extraction,
    supply: supply.map((s) => ({ taken: false, ...s })),
    smoke: smoke.map((s) => ({ ...s })),
    units,
    nextUnitId: units.reduce((m, u) => Math.max(m, u.id), 0) + 1,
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
 * 给引擎的 rng 打桩，让"命中 / 暴击 / 伤害"变成确定性。
 * 只覆盖指定方法，其余（getState/setState）保持真实实现。
 */
export function stubRng(engine, { int: intVal, range: rangeVal, chance: chanceVal } = {}) {
  const r = engine.ctx.rng;
  if (intVal !== undefined) r.int = () => intVal;
  if (rangeVal !== undefined) r.range = () => rangeVal;
  if (chanceVal !== undefined) r.chance = () => chanceVal;
  return r;
}

/** 递增指令序号（模拟 UI 每次点击生成新 seq） */
export function makeSeq() {
  let n = 0;
  return () => ++n;
}

/** 事件里按类型筛选 */
export function eventsOf(events, type) {
  return events.filter((e) => e.t === type);
}
