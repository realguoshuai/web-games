/**
 * 持久化存档（洞府灵石 / 经脉永久强化 / 最佳纪录 / 玩家设置）。
 * 零 DOM 依赖，支持注入 storage 供 Node 无头自测。
 */

import { SAVE_KEY, SCHEMA_VERSION, META_UPGRADES } from '../config.js';

export function createDefaultSave() {
  const upgrades = {};
  for (const u of META_UPGRADES) upgrades[u.id] = 0;
  return {
    version: SCHEMA_VERSION,
    stones: 0,
    upgrades,
    records: {
      bestKills: 0,
      bestTime: 0,
      bestLevel: 1,
      bestBosses: 0,
      totalKills: 0,
      runs: 0,
    },
    settings: {
      autoAttack: true,
      sound: true,
      volume: 0.7,
      fps: false,
    },
  };
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function defaultStorage() {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export function sanitizeSave(raw) {
  const base = createDefaultSave();
  if (!raw || typeof raw !== 'object') return base;

  if (Number.isFinite(raw.stones) && raw.stones >= 0) base.stones = Math.floor(raw.stones);

  if (raw.upgrades && typeof raw.upgrades === 'object') {
    for (const u of META_UPGRADES) {
      const lv = raw.upgrades[u.id];
      if (Number.isInteger(lv) && lv >= 0) base.upgrades[u.id] = Math.min(u.maxLv, lv);
    }
  }

  if (raw.records && typeof raw.records === 'object') {
    for (const k of Object.keys(base.records)) {
      const v = raw.records[k];
      if (Number.isFinite(v) && v >= 0) base.records[k] = v;
    }
  }

  if (raw.settings && typeof raw.settings === 'object') {
    if (typeof raw.settings.autoAttack === 'boolean') base.settings.autoAttack = raw.settings.autoAttack;
    if (typeof raw.settings.sound === 'boolean') base.settings.sound = raw.settings.sound;
    if (typeof raw.settings.fps === 'boolean') base.settings.fps = raw.settings.fps;
    if (Number.isFinite(raw.settings.volume)) {
      base.settings.volume = Math.max(0, Math.min(1, raw.settings.volume));
    }
  }

  return base;
}

export function loadSave(storage = defaultStorage()) {
  if (!storage) return createDefaultSave();
  try {
    const raw = storage.getItem(SAVE_KEY);
    if (!raw) return createDefaultSave();
    const env = JSON.parse(raw);
    if (!env || typeof env !== 'object' || typeof env.checksum !== 'string' || !env.data) {
      return createDefaultSave();
    }
    const payload = JSON.stringify(env.data);
    if (fnv1a(payload) !== env.checksum) return createDefaultSave();
    return sanitizeSave(env.data);
  } catch (_) {
    return createDefaultSave();
  }
}

export function writeSave(data, storage = defaultStorage()) {
  if (!storage) return false;
  try {
    const clean = sanitizeSave(data);
    const payload = JSON.stringify(clean);
    const envelope = JSON.stringify({ checksum: fnv1a(payload), data: clean });
    storage.setItem(SAVE_KEY, envelope);
    return true;
  } catch (_) {
    return false;
  }
}
