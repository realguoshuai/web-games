/**
 * 单位模型：玩家职业 / 敌人兵种模板、单位工厂、状态效果、升级应用。
 *
 * 单位是**纯数据对象**（可 JSON 序列化），所有行为都在别的模块里。
 * 本文件不依赖 DOM。
 */

import { CFG, TEAM, AI_STATE } from '../config.js';

/* ------------------------------------------------------------------ */
/* 状态效果                                                            */
/* ------------------------------------------------------------------ */

/**
 * 状态效果表。
 *  - apPenalty  ：回合开始时扣减的行动点（半格单位）
 *  - accPenalty ：自身攻击时的命中修正（负数）
 *  - exposedAcc ：被攻击时攻击者获得的命中修正（正数，如"标记"）
 *  - dot        ：回合开始时受到的伤害
 */
export const STATUS = Object.freeze({
  suppressed: Object.freeze({
    id: 'suppressed',
    name: '压制',
    desc: '行动点 −2 AP，命中 −15%',
    apPenalty: 4,
    accPenalty: -15,
    exposedAcc: 0,
    dot: 0,
  }),
  marked: Object.freeze({
    id: 'marked',
    name: '标记',
    desc: '被攻击时对方命中 +15%',
    apPenalty: 0,
    accPenalty: 0,
    exposedAcc: 15,
    dot: 0,
  }),
  bleed: Object.freeze({
    id: 'bleed',
    name: '流血',
    desc: '每回合开始损失 1 点生命',
    apPenalty: 0,
    accPenalty: 0,
    exposedAcc: 0,
    dot: 1,
  }),
});

export function hasStatus(unit, statusId) {
  return unit.statuses.some((s) => s.id === statusId && s.turns > 0);
}

/** 施加状态：同种状态取较长剩余回合，不叠加强度 */
export function addStatus(unit, statusId, turns) {
  if (!STATUS[statusId]) throw new Error(`addStatus: 未知状态 "${statusId}"`);
  const existing = unit.statuses.find((s) => s.id === statusId);
  if (existing) {
    existing.turns = Math.max(existing.turns, turns);
  } else {
    unit.statuses.push({ id: statusId, turns });
  }
  return unit;
}

export function removeStatus(unit, statusId) {
  const before = unit.statuses.length;
  unit.statuses = unit.statuses.filter((s) => s.id !== statusId);
  return unit.statuses.length !== before;
}

/** 某状态当前提供的修正合计（供战斗结算读取） */
export function statusMods(unit) {
  let apPenalty = 0;
  let accPenalty = 0;
  let exposedAcc = 0;
  let dot = 0;
  for (const s of unit.statuses) {
    if (s.turns <= 0) continue;
    const def = STATUS[s.id];
    if (!def) continue;
    apPenalty += def.apPenalty;
    accPenalty += def.accPenalty;
    exposedAcc += def.exposedAcc;
    dot += def.dot;
  }
  return { apPenalty, accPenalty, exposedAcc, dot };
}

/* ------------------------------------------------------------------ */
/* 模板                                                                */
/* ------------------------------------------------------------------ */

/**
 * 玩家职业（3 名单位）。
 *  - maxAp 用半格单位：12 = 6 AP
 *  - vision：视野半径
 */
export const PLAYER_TEMPLATES = Object.freeze({
  assault: Object.freeze({
    kind: 'assault',
    name: '突击手',
    role: '火力与机动',
    maxHp: 10,
    maxAp: CFG.AP.PLAYER_MAX,
    armor: 0,
    weaponId: 'rifle',
    skills: Object.freeze(['frag', 'dash']),
    vision: CFG.VISION.PLAYER,
    accBonus: 0,
  }),
  medic: Object.freeze({
    kind: 'medic',
    name: '医疗兵',
    role: '治疗与掩护',
    maxHp: 9,
    maxAp: CFG.AP.PLAYER_MAX,
    armor: 0,
    weaponId: 'shotgun',
    skills: Object.freeze(['medkit', 'smoke']),
    vision: CFG.VISION.PLAYER,
    accBonus: 0,
  }),
  sniper: Object.freeze({
    kind: 'sniper',
    name: '狙击手',
    role: '远程点杀',
    maxHp: 7,
    maxAp: CFG.AP.PLAYER_MAX,
    armor: 0,
    weaponId: 'sniper',
    skills: Object.freeze(['precise', 'suppress']),
    vision: CFG.VISION.PLAYER,
    accBonus: 0,
  }),
});

/** 玩家代号（按职业固定，便于日志与面板显示） */
const CALLSIGNS = Object.freeze({
  assault: '灰雀',
  medic: '白泽',
  sniper: '夜枭',
});

/**
 * 敌人兵种。
 *  - vision      ：感知半径
 *  - retreatAt   ：生命比例低于该值时考虑撤退（AI 用）
 *  - prefRange   ：偏好交战距离 [min,max]（AI 用）
 */
export const ENEMY_TEMPLATES = Object.freeze({
  grunt: Object.freeze({
    kind: 'grunt',
    name: '步枪兵',
    role: '主力，会找掩体与包抄',
    maxHp: 6,
    maxAp: 12,
    armor: 0,
    weaponId: 'rifle',
    skills: Object.freeze([]),
    vision: 7,
    retreatAt: 0.3,
    prefRange: Object.freeze([3, 5]),
    accBonus: 0,
  }),
  marksman: Object.freeze({
    kind: 'marksman',
    name: '狙击手',
    role: '远距离压制，被贴近会撤',
    maxHp: 4,
    maxAp: 12,
    armor: 0,
    weaponId: 'sniper',
    skills: Object.freeze([]),
    vision: 10,
    retreatAt: 0.45,
    prefRange: Object.freeze([6, 9]),
    accBonus: 0,
  }),
  heavy: Object.freeze({
    kind: 'heavy',
    name: '重装兵',
    role: '缓慢推进，用压制封锁走位',
    maxHp: 11,
    maxAp: 10,
    armor: 1,
    weaponId: 'shotgun',
    skills: Object.freeze(['suppress']),
    vision: 6,
    retreatAt: 0.2,
    prefRange: Object.freeze([1, 2]),
    accBonus: 0,
  }),
});

/* ------------------------------------------------------------------ */
/* 难度缩放                                                            */
/* ------------------------------------------------------------------ */

/**
 * 敌人随层数的数值缩放。
 * @param {number} floor
 * @param {boolean} elite
 * @returns {{hpMul:number, accBonus:number}}
 */
export function enemyScaling(floor, elite) {
  const d = CFG.DIFFICULTY;
  const f = Math.max(1, floor);
  return {
    hpMul: 1 + d.HP_GROWTH * (f - 1),
    accBonus: Math.min(d.ACC_PER_FLOOR * (f - 1), d.ACC_CAP) + (elite ? d.ELITE_ACC : 0),
  };
}

/* ------------------------------------------------------------------ */
/* 工厂                                                                */
/* ------------------------------------------------------------------ */

/**
 * 创建一个单位（纯数据）。
 * @param {object} p
 * @param {number} p.id
 * @param {string} p.team   TEAM.PLAYER | TEAM.ENEMY
 * @param {string} p.kind   模板 key
 * @param {number} p.x
 * @param {number} p.y
 * @param {number} [p.floor=1]   敌人缩放用
 * @param {boolean} [p.elite=false]
 * @param {Array<{x:number,y:number}>} [p.patrol] 敌人巡逻点
 */
export function createUnit({ id, team, kind, x, y, floor = 1, elite = false, patrol = null }) {
  const isPlayer = team === TEAM.PLAYER;
  const tpl = isPlayer ? PLAYER_TEMPLATES[kind] : ENEMY_TEMPLATES[kind];
  if (!tpl) throw new Error(`createUnit: 未知${isPlayer ? '职业' : '兵种'} "${kind}"`);

  let maxHp = tpl.maxHp;
  let accBonus = tpl.accBonus;
  let name = isPlayer ? `${tpl.name}·${CALLSIGNS[kind] ?? ''}` : tpl.name;

  if (!isPlayer) {
    const scale = enemyScaling(floor, elite);
    maxHp = Math.round(tpl.maxHp * scale.hpMul) + (elite ? CFG.DIFFICULTY.ELITE_HP : 0);
    accBonus = tpl.accBonus + scale.accBonus;
    if (elite) name = `精英${tpl.name}`;
  }

  return {
    id,
    team,
    kind,
    name,
    x,
    y,
    hp: maxHp,
    maxHp,
    ap: tpl.maxAp,
    maxAp: tpl.maxAp,
    armor: tpl.armor,
    weaponId: tpl.weaponId,
    accBonus,
    dmgBonus: 0, // 升级「弹药改良」累积
    skills: tpl.skills.map((sid) => ({ id: sid, cd: 0, cdBonus: 0 })),
    statuses: [],
    alive: true,
    hasMovedThisTurn: false,
    vision: tpl.vision,
    elite,
    ai: isPlayer
      ? null
      : {
          state: AI_STATE.PATROL,
          patrol: patrol && patrol.length > 0 ? patrol.map((p) => ({ x: p.x, y: p.y })) : [{ x, y }],
          patrolIdx: 0,
          lastSeen: null,
          targetId: null,
          stateTurns: 0,
          retreatAt: tpl.retreatAt,
          prefRange: [tpl.prefRange[0], tpl.prefRange[1]],
        },
  };
}

/** 玩家三人的固定编成（顺序固定：1/2/3 键对应） */
export const PLAYER_SQUAD = Object.freeze(['assault', 'medic', 'sniper']);

export function getTemplate(unit) {
  return unit.team === TEAM.PLAYER ? PLAYER_TEMPLATES[unit.kind] : ENEMY_TEMPLATES[unit.kind];
}

/** 单位的技能冷却剩余回合（没有该技能返回 null） */
export function skillCooldown(unit, skillId) {
  const s = unit.skills.find((x) => x.id === skillId);
  return s ? s.cd : null;
}

/* ------------------------------------------------------------------ */
/* 升级                                                                */
/* ------------------------------------------------------------------ */

/**
 * 升级奖励池。kind 决定作用范围：
 *  - 'unit'  ：作用于单个单位（应用时对全队生效，见 level.applyUpgrade）
 *  - 'run'   ：只影响 run 统计/规则
 */
export const UPGRADES = Object.freeze([
  Object.freeze({ id: 'hp+1', title: '体能强化', desc: '全队最大生命 +1，并回满生命', stackable: true }),
  Object.freeze({ id: 'ap+1', title: '战术呼吸', desc: '全队每回合行动点 +0.5 AP', stackable: true }),
  Object.freeze({ id: 'dmg+1', title: '弹药改良', desc: '全队武器伤害 +1', stackable: true }),
  Object.freeze({ id: 'acc+8', title: '光学瞄具', desc: '全队命中 +8%', stackable: true }),
  Object.freeze({ id: 'armor+1', title: '防弹插板', desc: '全队护甲 +1（每次受击 −1 伤害）', stackable: true }),
  Object.freeze({ id: 'cd-1', title: '快速冷却', desc: '全队所有技能冷却 −1 回合（最低 1）', stackable: false }),
  Object.freeze({ id: 'heal-full', title: '战地休整', desc: '全队立即回满生命', stackable: true }),
  Object.freeze({ id: 'skill-smoke', title: '解锁：烟雾弹', desc: '全队获得技能「烟雾弹」', stackable: false }),
  Object.freeze({ id: 'skill-suppress', title: '解锁：压制射击', desc: '全队获得技能「压制射击」', stackable: false }),
]);

export function getUpgrade(id) {
  const u = UPGRADES.find((x) => x.id === id);
  if (!u) throw new Error(`getUpgrade: 未知升级 "${id}"`);
  return u;
}

/**
 * 把一项升级应用到单个单位上（直接修改）。
 * 数值型升级可叠加多次（run.upgrades 里记录次数）。
 */
export function applyUpgradeToUnit(unit, upgradeId) {
  switch (upgradeId) {
    case 'hp+1':
      unit.maxHp += 1;
      unit.hp = unit.maxHp;
      break;
    case 'ap+1':
      unit.maxAp += 1; // +0.5 AP（半格单位）
      unit.ap = unit.maxAp;
      break;
    case 'dmg+1':
      unit.dmgBonus = (unit.dmgBonus ?? 0) + 1;
      break;
    case 'acc+8':
      unit.accBonus += 8;
      break;
    case 'armor+1':
      unit.armor += 1;
      break;
    case 'cd-1':
      // 冷却缩减在使用技能时生效：实际冷却 = max(1, 基础冷却 − cdBonus)
      for (const s of unit.skills) {
        s.cdBonus = (s.cdBonus ?? 0) + 1;
      }
      break;
    case 'heal-full':
      unit.hp = unit.maxHp;
      break;
    case 'skill-smoke':
      if (!unit.skills.some((s) => s.id === 'smoke')) unit.skills.push({ id: 'smoke', cd: 0 });
      break;
    case 'skill-suppress':
      if (!unit.skills.some((s) => s.id === 'suppress')) unit.skills.push({ id: 'suppress', cd: 0 });
      break;
    default:
      throw new Error(`applyUpgradeToUnit: 未知升级 "${upgradeId}"`);
  }
  return unit;
}
