/**
 * 存档模块：localStorage 读写、FNV-1a 校验和、Schema 深度校验、版本迁移、坏档隔离备份。
 *
 * 原则（见 DESIGN.md §9）：
 *  - 所有接口永不向 UI 抛异常（白屏防护）；
 *  - 支持依赖注入 storage（Node 无头自测可传内存 Mock）；
 *  - 坏档降级：原文备份到 CORRUPT_KEY（gzt.save.corrupt）→ 清除主档 → 返回 { status:'corrupt' }；
 *  - 只有存在进行中的战局（IN_BATTLE / REWARD）时，hasResumableRun 才为 true。
 *
 * 本文件不依赖 DOM。
 */

import {
  CFG,
  SAVE_KEY,
  CORRUPT_KEY,
  SCHEMA_VERSION,
  TILE,
  TEAM,
  OBJECTIVE,
  RUN_STATUS,
  AI_STATE,
} from '../config.js';

const VALID_OBJECTIVES = new Set(Object.values(OBJECTIVE));
const VALID_RUN_STATUS = new Set(Object.values(RUN_STATUS));
const VALID_TEAMS = new Set(Object.values(TEAM));
const VALID_TILES = new Set(Object.values(TILE));
const VALID_AI_STATES = new Set(Object.values(AI_STATE));

/** 32 位 FNV-1a 哈希 → 8 位十六进制字符串 */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isPlainObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPosInt(v) {
  return Number.isInteger(v) && v >= 1;
}

/**
 * 校验 GameState 结构与关键不变量。
 * @param {unknown} state
 * @returns {{ ok: boolean, reason?: string }}
 */
export function validateState(state) {
  if (!isPlainObj(state)) return { ok: false, reason: 'STATE_NOT_OBJECT' };
  if (!isPosInt(state.schemaVersion)) return { ok: false, reason: 'BAD_SCHEMA_VERSION' };

  /* meta */
  if (!isPlainObj(state.meta)) return { ok: false, reason: 'BAD_META' };
  if (typeof state.meta.runId !== 'string') return { ok: false, reason: 'BAD_RUN_ID' };

  /* settings */
  const set = state.settings;
  if (!isPlainObj(set)) return { ok: false, reason: 'BAD_SETTINGS' };
  if (!CFG.ANIM.SPEEDS.includes(set.animSpeed)) return { ok: false, reason: 'BAD_ANIM_SPEED' };
  if (!isFiniteNum(set.volume) || set.volume < 0 || set.volume > 1) {
    return { ok: false, reason: 'BAD_VOLUME' };
  }
  for (const k of ['showGrid', 'showCoords', 'showDebug', 'showThreat', 'sound', 'tutorialDone']) {
    if (typeof set[k] !== 'boolean') return { ok: false, reason: `BAD_SETTING_${k}` };
  }

  /* run */
  const run = state.run;
  if (!isPlainObj(run)) return { ok: false, reason: 'BAD_RUN' };
  if (!isPosInt(run.floor)) return { ok: false, reason: 'BAD_FLOOR' };
  if (!VALID_OBJECTIVES.has(run.objective)) return { ok: false, reason: 'BAD_OBJECTIVE' };
  if (!VALID_RUN_STATUS.has(run.status)) return { ok: false, reason: 'BAD_RUN_STATUS' };
  if (!Array.isArray(run.upgrades) || !run.upgrades.every((u) => typeof u === 'string')) {
    return { ok: false, reason: 'BAD_UPGRADES' };
  }
  if (!isPlainObj(run.stats)) return { ok: false, reason: 'BAD_STATS' };
  for (const k of ['kills', 'turns', 'shots', 'hits', 'damageDealt', 'damageTaken']) {
    if (!isFiniteNum(run.stats[k]) || run.stats[k] < 0) return { ok: false, reason: `BAD_STAT_${k}` };
  }

  /* rngState */
  const rng = state.rngState;
  if (!isPlainObj(rng) || !isFiniteNum(rng.seed) || !isFiniteNum(rng.s)) {
    return { ok: false, reason: 'BAD_RNG_STATE' };
  }

  /* battle */
  if (run.status === RUN_STATUS.IN_BATTLE && state.battle === null) {
    return { ok: false, reason: 'MISSING_BATTLE' };
  }
  if (state.battle !== null) {
    const bRes = validateBattle(state.battle);
    if (!bRes.ok) return bRes;
  }

  return { ok: true };
}

function validateBattle(b) {
  if (!isPlainObj(b)) return { ok: false, reason: 'BATTLE_NOT_OBJECT' };
  if (!isPosInt(b.floor) || !isPosInt(b.w) || !isPosInt(b.h) || !isPosInt(b.turn)) {
    return { ok: false, reason: 'BAD_BATTLE_HEADER' };
  }
  if (b.w < 2 || b.h < 2 || b.w > 64 || b.h > 64) {
    return { ok: false, reason: 'BAD_BATTLE_DIMS' };
  }
  if (!VALID_OBJECTIVES.has(b.objective)) return { ok: false, reason: 'BAD_BATTLE_OBJECTIVE' };
  if (!VALID_TEAMS.has(b.phase)) return { ok: false, reason: 'BAD_BATTLE_PHASE' };

  if (!Array.isArray(b.tiles) || b.tiles.length !== b.w * b.h) {
    return { ok: false, reason: 'BAD_TILES_LENGTH' };
  }
  for (let i = 0; i < b.tiles.length; i++) {
    if (!VALID_TILES.has(b.tiles[i])) return { ok: false, reason: 'BAD_TILE_VALUE' };
  }

  if (!Array.isArray(b.units)) return { ok: false, reason: 'BAD_UNITS' };
  for (const u of b.units) {
    if (!isPlainObj(u)) return { ok: false, reason: 'BAD_UNIT_OBJECT' };
    if (!isPosInt(u.id) || !VALID_TEAMS.has(u.team) || typeof u.kind !== 'string') {
      return { ok: false, reason: 'BAD_UNIT_ID' };
    }
    if (!Number.isInteger(u.x) || !Number.isInteger(u.y) || u.x < 0 || u.y < 0 || u.x >= b.w || u.y >= b.h) {
      return { ok: false, reason: 'BAD_UNIT_POS' };
    }
    if (!isFiniteNum(u.hp) || !isPosInt(u.maxHp) || u.hp < 0 || u.hp > u.maxHp) {
      return { ok: false, reason: 'BAD_UNIT_HP' };
    }
    if (!isFiniteNum(u.ap) || !isPosInt(u.maxAp) || u.ap < 0) {
      return { ok: false, reason: 'BAD_UNIT_AP' };
    }
    if (typeof u.alive !== 'boolean' || !Array.isArray(u.skills) || !Array.isArray(u.statuses)) {
      return { ok: false, reason: 'BAD_UNIT_FIELDS' };
    }
    if (u.team === TEAM.ENEMY) {
      if (!isPlainObj(u.ai) || !VALID_AI_STATES.has(u.ai.state)) {
        return { ok: false, reason: 'BAD_UNIT_AI' };
      }
    }
  }

  if (!isPlainObj(b.alarm) || typeof b.alarm.raised !== 'boolean') {
    return { ok: false, reason: 'BAD_ALARM' };
  }

  return { ok: true };
}

/** 逐级版本迁移表（v -> v+1）；目前 SCHEMA_VERSION=1，后续升级在此追加 */
const MIGRATORS = Object.freeze({});

function migrateState(state) {
  let cur = state;
  while (cur.schemaVersion < SCHEMA_VERSION) {
    const fn = MIGRATORS[cur.schemaVersion];
    if (typeof fn !== 'function') return { ok: false, reason: 'NO_MIGRATOR' };
    cur = fn(cur);
  }
  return { ok: true, state: cur };
}

/** 判断存档里是否有可继续的对局 */
export function isResumableState(state) {
  if (!state?.run) return false;
  return (
    (state.run.status === RUN_STATUS.IN_BATTLE && state.battle !== null) ||
    state.run.status === RUN_STATUS.REWARD
  );
}

/**
 * 写入存档（带 FNV-1a 校验和）。
 * @param {object} state
 * @param {{ storage?: Storage, key?: string }} [opts]
 * @returns {{ ok: boolean, reason?: string }}
 */
export function saveGame(state, opts = {}) {
  const storage = opts.storage ?? defaultStorage();
  const key = opts.key ?? SAVE_KEY;
  if (!storage) return { ok: false, reason: 'NO_STORAGE' };

  const copy = structuredClone(state);
  if (isPlainObj(copy.meta)) copy.meta.savedAt = Date.now();
  copy.schemaVersion = SCHEMA_VERSION;

  const check = validateState(copy);
  if (!check.ok) return { ok: false, reason: check.reason };

  try {
    const stateJson = JSON.stringify(copy);
    const payload = {
      schemaVersion: SCHEMA_VERSION,
      checksum: fnv1a(stateJson),
      state: copy,
    };
    storage.setItem(key, JSON.stringify(payload));
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'STORAGE_WRITE_FAILED', error: String(err?.message ?? err) };
  }
}

/** 将坏档原文备份到 CORRUPT_KEY 并清除主档，绝不抛异常 */
function quarantineCorrupt(storage, key, corruptKey, raw, reason) {
  try {
    if (typeof raw === 'string') storage.setItem(corruptKey, raw);
  } catch {
    // 备份失败也不得阻断降级
  }
  try {
    storage.removeItem(key);
  } catch {
    // 忽略清理异常
  }
  return { status: 'corrupt', reason, backupKey: corruptKey };
}

/**
 * 读取并校验存档；损坏或版本过高时自动备份降级。
 * @param {{ storage?: Storage, key?: string, corruptKey?: string }} [opts]
 * @returns {{ status: 'empty' } | { status: 'ok', state: object } | { status: 'corrupt', reason: string, backupKey: string }}
 */
export function loadGame(opts = {}) {
  const storage = opts.storage ?? defaultStorage();
  const key = opts.key ?? SAVE_KEY;
  const corruptKey = opts.corruptKey ?? CORRUPT_KEY;
  if (!storage) return { status: 'empty' };

  let raw;
  try {
    raw = storage.getItem(key);
  } catch {
    return { status: 'empty' };
  }
  if (raw === null || raw === undefined) return { status: 'empty' };

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'INVALID_JSON');
  }

  if (!isPlainObj(payload) || !isPosInt(payload.schemaVersion) || typeof payload.checksum !== 'string' || !isPlainObj(payload.state)) {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'BAD_ENVELOPE');
  }

  if (payload.schemaVersion > SCHEMA_VERSION) {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'SCHEMA_TOO_NEW');
  }

  let stateJson;
  try {
    stateJson = JSON.stringify(payload.state);
  } catch {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'STATE_UNSERIALIZABLE');
  }

  if (fnv1a(stateJson) !== payload.checksum) {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'CHECKSUM_MISMATCH');
  }

  let state = payload.state;
  if (state.schemaVersion > SCHEMA_VERSION) {
    return quarantineCorrupt(storage, key, corruptKey, raw, 'SCHEMA_TOO_NEW');
  }
  if (state.schemaVersion < SCHEMA_VERSION) {
    const mig = migrateState(state);
    if (!mig.ok) return quarantineCorrupt(storage, key, corruptKey, raw, mig.reason);
    state = mig.state;
  }

  const check = validateState(state);
  if (!check.ok) {
    return quarantineCorrupt(storage, key, corruptKey, raw, check.reason);
  }

  return { status: 'ok', state };
}

/** 检查是否存在可继续的合法对局（只读探测，不触发坏档清理） */
export function hasSave(opts = {}) {
  const storage = opts.storage ?? defaultStorage();
  const key = opts.key ?? SAVE_KEY;
  if (!storage) return false;
  try {
    const raw = storage.getItem(key);
    if (!raw) return false;
    const payload = JSON.parse(raw);
    if (!isPlainObj(payload) || !isPlainObj(payload.state)) return false;
    if (payload.schemaVersion > SCHEMA_VERSION) return false;
    if (fnv1a(JSON.stringify(payload.state)) !== payload.checksum) return false;
    if (!validateState(payload.state).ok) return false;
    return isResumableState(payload.state);
  } catch {
    return false;
  }
}

/** 删除主存档 */
export function clearSave(opts = {}) {
  const storage = opts.storage ?? defaultStorage();
  const key = opts.key ?? SAVE_KEY;
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // 忽略异常
  }
}
