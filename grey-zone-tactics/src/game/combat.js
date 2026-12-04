/**
 * 战斗结算：命中率、掩体修正、暴击、护甲、伤害。
 *
 * 命中率公式（全部为百分点）：
 *   武器基础 + 单位命中加成 + 距离修正 + 攻击者状态修正 + 目标暴露修正
 *   + 技能修正 − 掩体修正（地形掩体与烟雾取较强者，不叠加超过全掩体）
 *   → 夹到 [HIT_MIN, HIT_MAX]
 *
 * 掩体规则见 cover.js；视线规则见 los.js。
 * 所有随机走 ctx.rng（可复现）。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, REASON, TEAM } from '../config.js';
import { chebyshev } from './grid.js';
import { coverAgainst, isFlanked } from './cover.js';
import { getWeapon, inWeaponRange, accuracyMod, baseCritChance } from './weapons.js';
import { statusMods } from './units.js';

/** 目标是否处在烟雾格 */
export function inSmoke(battle, cell) {
  if (!battle?.smoke) return false;
  return battle.smoke.some((s) => s.x === cell.x && s.y === cell.y);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 计算一次射击的命中率与各项明细（不掷骰，纯计算，UI 与 AI 都用它）。
 *
 * @param {object} ctx  { battle, env, los, rng }
 * @param {object} attacker
 * @param {object} target
 * @param {object} [opts]
 * @param {number} [opts.accBonus=0]   技能带来的命中加成
 * @param {boolean} [opts.ignoreCover=false] 无视掩体（手雷等）
 * @param {boolean} [opts.moved]  覆盖"本回合是否移动过"（默认读单位状态）
 * @returns {{
 *   ok:boolean, reason?:string,
 *   dist:number, inRange:boolean, hasLos:boolean,
 *   cover:string, flanked:boolean, critChance:number,
 *   chance:number, breakdown:Array<[string, number]>,
 * }}
 */
export function computeHit(ctx, attacker, target, opts = {}) {
  const weapon = getWeapon(attacker.weaponId);
  const dist = chebyshev(attacker, target);
  const inRange = inWeaponRange(weapon, dist);
  const hasLos = ctx.los.hasLOS(ctx.env, attacker, target);

  const cover = opts.ignoreCover ? 'none' : coverAgainst(ctx.env, target, attacker);
  const flanked = !opts.ignoreCover && isFlanked(ctx.env, target, attacker);

  const breakdown = [];
  let chance = weapon.baseAcc;
  breakdown.push([`${weapon.name}基础`, weapon.baseAcc]);

  if (attacker.accBonus) {
    chance += attacker.accBonus;
    breakdown.push(['命中加成', attacker.accBonus]);
  }

  const moved = opts.moved ?? attacker.hasMovedThisTurn;
  const distMod = accuracyMod(weapon, dist, { moved });
  if (distMod !== 0) {
    chance += distMod;
    breakdown.push([moved && weapon.movedPenalty ? '距离/移动' : '距离', distMod]);
  }

  const aMods = statusMods(attacker);
  if (aMods.accPenalty !== 0) {
    chance += aMods.accPenalty;
    breakdown.push(['攻击者状态', aMods.accPenalty]);
  }

  const tMods = statusMods(target);
  if (tMods.exposedAcc !== 0) {
    chance += tMods.exposedAcc;
    breakdown.push(['目标状态', tMods.exposedAcc]);
  }

  if (opts.accBonus) {
    chance += opts.accBonus;
    breakdown.push(['技能', opts.accBonus]);
  }

  // 掩体：地形掩体与烟雾取较强者
  let coverMod = CFG.COVER_MOD[cover] ?? 0;
  if (!opts.ignoreCover && inSmoke(ctx.battle, target)) {
    coverMod = Math.max(coverMod, CFG.SMOKE_COVER_MOD);
    if (coverMod === CFG.SMOKE_COVER_MOD && cover === 'none') breakdown.push(['烟雾', -coverMod]);
  }
  if (coverMod !== 0) {
    chance -= coverMod;
    breakdown.push([cover === 'full' ? '全掩体' : cover === 'half' ? '半掩体' : '掩体', -coverMod]);
  }

  chance = clamp(Math.round(chance), CFG.COMBAT.HIT_MIN, CFG.COMBAT.HIT_MAX);

  const critChance = clamp(
    baseCritChance(weapon) + (flanked ? CFG.COMBAT.FLANK_CRIT_BONUS : 0),
    0,
    100,
  );

  let ok = true;
  let reason;
  if (!inRange) {
    ok = false;
    reason = REASON.OUT_OF_RANGE;
  } else if (!hasLos) {
    ok = false;
    reason = REASON.NO_LOS;
  }

  return { ok, reason, dist, inRange, hasLos, cover, flanked, critChance, chance, breakdown };
}

/**
 * 结算一次射击：扣 AP、掷骰、改目标状态、产事件。
 * 直接修改 attacker / target（调用方负责包在 store.mutate 里）。
 *
 * @param {object} ctx { battle, env, los, rng }
 * @param {object} attacker
 * @param {object} target
 * @param {object} [opts]
 * @param {number} [opts.accBonus=0]
 * @param {number} [opts.dmgBonus=0]
 * @param {boolean} [opts.ignoreCover=false]
 * @param {boolean} [opts.free=false]   不消耗 AP（AI 的反应射击等）
 * @param {boolean} [opts.apCost]       覆盖 AP 消耗
 * @param {string}  [opts.label]        事件里的动作名（技能名）
 * @returns {{ok:boolean, reason?:string, events:Array<object>, hit:boolean, dmg:number, killed:boolean}}
 */
export function resolveAttack(ctx, attacker, target, opts = {}) {
  const weapon = getWeapon(attacker.weaponId);
  const info = computeHit(ctx, attacker, target, opts);
  if (!info.ok) return { ok: false, reason: info.reason, events: [], hit: false, dmg: 0, killed: false };

  const apCost = opts.free ? 0 : opts.apCost ?? weapon.apCost;
  if (attacker.ap < apCost) {
    return { ok: false, reason: REASON.AP_NOT_ENOUGH, events: [], hit: false, dmg: 0, killed: false };
  }

  attacker.ap -= apCost;
  const events = [];

  const roll = ctx.rng.int(100);
  const hit = roll < info.chance;
  let dmg = 0;
  let crit = false;
  let killed = false;

  if (hit) {
    crit = ctx.rng.chance(info.critChance);
    const raw = ctx.rng.range(weapon.dmgMin, weapon.dmgMax) + (attacker.dmgBonus ?? 0) + (opts.dmgBonus ?? 0);
    dmg = Math.round(raw * (crit ? CFG.COMBAT.CRIT_MULT : 1)) - target.armor;
    dmg = Math.max(CFG.COMBAT.MIN_DAMAGE, dmg);

    const before = target.hp;
    target.hp = Math.max(0, target.hp - dmg);
    if (target.hp === 0) {
      target.alive = false;
      killed = true;
    }

    events.push({
      t: 'attack',
      attackerId: attacker.id,
      targetId: target.id,
      label: opts.label ?? weapon.name,
      hitChance: info.chance,
      roll,
      hit: true,
      crit,
      dmg,
      hpBefore: before,
      hpAfter: target.hp,
      killed,
      cover: info.cover,
      flanked: info.flanked,
    });

    if (killed) {
      events.push({ t: 'death', unitId: target.id, by: attacker.id });
    }
  } else {
    events.push({
      t: 'attack',
      attackerId: attacker.id,
      targetId: target.id,
      label: opts.label ?? weapon.name,
      hitChance: info.chance,
      roll,
      hit: false,
      crit: false,
      dmg: 0,
      hpBefore: target.hp,
      hpAfter: target.hp,
      killed: false,
      cover: info.cover,
      flanked: info.flanked,
    });
  }

  return { ok: true, events, hit, dmg, killed };
}

/**
 * 合法目标列表（UI 高亮与 AI 候选生成共用）。
 * @param {object} ctx
 * @param {object} attacker
 * @param {object} [opts] { from?: {x,y} 假设从该格开火（AI 评估走位用） }
 * @returns {Array<{unit:object, info:object}>}
 */
export function listTargets(ctx, attacker, opts = {}) {
  const from = opts.from ?? attacker;
  const out = [];
  for (const u of ctx.battle.units) {
    if (!u.alive || u.team === attacker.team) continue;
    const info = computeHit(ctx, { ...attacker, x: from.x, y: from.y }, u, opts);
    if (info.ok) out.push({ unit: u, info });
  }
  return out;
}

/** 攻击是否被允许（AP / 目标有效性等前置校验，不含视线与射程） */
export function canAttack(ctx, attacker, target) {
  if (!attacker.alive) return { ok: false, reason: REASON.UNIT_DEAD };
  if (!target || !target.alive) return { ok: false, reason: REASON.INVALID_TARGET };
  if (target.team === attacker.team) return { ok: false, reason: REASON.INVALID_TARGET };
  if (ctx.battle.phase !== (attacker.team === TEAM.PLAYER ? 'player' : 'enemy')) {
    return { ok: false, reason: REASON.WRONG_PHASE };
  }
  const weapon = getWeapon(attacker.weaponId);
  if (attacker.ap < weapon.apCost) return { ok: false, reason: REASON.AP_NOT_ENOUGH };
  return { ok: true };
}
