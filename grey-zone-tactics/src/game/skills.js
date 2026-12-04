/**
 * 技能系统：数据表 + 校验 + 结算。
 *
 * 每个技能都有：AP 消耗、冷却、范围、目标类型、效果。
 * 目标类型：
 *   - 'self'  ：作用于自身（不需要选目标）
 *   - 'cell'  ：选一个地面格（范围技能）
 *   - 'ally'  ：选一个友军（含自身）
 *   - 'enemy' ：选一个敌人
 *
 * 校验与结算分离：UI 用 validateSkill 做即时提示，指令层用 useSkill 真正结算。
 * 所有随机走 ctx.rng。
 *
 * 本文件不依赖 DOM。
 */

import { CFG, REASON, TILE } from '../config.js';
import { chebyshev, inBounds, isPassable, cellsInRange } from './grid.js';
import { getWeapon, inWeaponRange } from './weapons.js';
import { resolveAttack } from './combat.js';
import { addStatus, removeStatus } from './units.js';

/**
 * 字段说明：
 *  - apCost    ：消耗（半格单位）
 *  - cooldown  ：基础冷却回合（实际冷却 = max(1, cooldown − cdBonus)）
 *  - target    ：目标类型
 *  - minRange / maxRange：选目标时的距离限制（切比雪夫）
 *  - usesWeaponRange    ：射程改用武器射程
 *  - needsLos  ：是否需要视线
 */
export const SKILLS = Object.freeze({
  frag: Object.freeze({
    id: 'frag',
    name: '破片手雷',
    desc: '抛投到 5 格内的地面，半径 1 范围伤害 3~5，无视掩体，可炸毁半掩体',
    apCost: 6, // 3 AP
    cooldown: 4,
    target: 'cell',
    minRange: 1,
    maxRange: 5,
    needsLos: false,
    radius: 1,
    dmgMin: 3,
    dmgMax: 5,
    destroysHalfCover: true,
  }),
  dash: Object.freeze({
    id: 'dash',
    name: '战术冲刺',
    desc: '本回合立即获得 3 AP（可超过上限，下回合恢复）',
    apCost: 0,
    cooldown: 3,
    target: 'self',
    needsLos: false,
    apGain: 6, // 3 AP
  }),
  medkit: Object.freeze({
    id: 'medkit',
    name: '战地急救',
    desc: '为自身或相邻友军回复 4 点生命，并清除流血与压制',
    apCost: 4, // 2 AP
    cooldown: 2,
    target: 'ally',
    minRange: 0,
    maxRange: 1,
    needsLos: false,
    heal: 4,
    clears: Object.freeze(['bleed', 'suppressed']),
  }),
  smoke: Object.freeze({
    id: 'smoke',
    name: '烟雾弹',
    desc: '在 4 格内的地面制造半径 1 的烟雾，持续 2 回合：阻挡视线并提供半掩体',
    apCost: 4, // 2 AP
    cooldown: 4,
    target: 'cell',
    minRange: 1,
    maxRange: 4,
    needsLos: false,
    radius: 1,
    turns: 2,
  }),
  precise: Object.freeze({
    id: 'precise',
    name: '精确射击',
    desc: '一次瞄准射击：命中 +25%，伤害 +2',
    apCost: 6, // 3 AP
    cooldown: 3,
    target: 'enemy',
    usesWeaponRange: true,
    needsLos: true,
    accBonus: 25,
    dmgBonus: 2,
  }),
  suppress: Object.freeze({
    id: 'suppress',
    name: '压制射击',
    desc: '命中 −15%；若命中，目标下回合行动点 −2 AP 且命中 −15%',
    apCost: 4, // 2 AP
    cooldown: 3,
    target: 'enemy',
    usesWeaponRange: true,
    needsLos: true,
    accBonus: -15,
    applies: Object.freeze({ status: 'suppressed', turns: 1 }),
  }),
});

export function getSkill(id) {
  const s = SKILLS[id];
  if (!s) throw new Error(`getSkill: 未知技能 "${id}"`);
  return s;
}

/** 实际冷却：基础冷却减去升级带来的缩减，最低 1 回合 */
export function effectiveCooldown(skill, entry) {
  return Math.max(1, skill.cooldown - (entry?.cdBonus ?? 0));
}

/** 单位是否拥有该技能 */
export function ownsSkill(unit, skillId) {
  return unit.skills.some((s) => s.id === skillId);
}

/**
 * 把指令里的 target 归一化。
 * @returns {{cell:{x:number,y:number}|null, unit:object|null}}
 */
export function normalizeTarget(ctx, unit, skill, target) {
  if (skill.target === 'self') {
    return { cell: { x: unit.x, y: unit.y }, unit };
  }
  if (!target) return { cell: null, unit: null };
  if (target.unitId !== undefined && target.unitId !== null) {
    const u = ctx.battle.units.find((x) => x.id === target.unitId) ?? null;
    return { cell: u ? { x: u.x, y: u.y } : null, unit: u };
  }
  if (target.x !== undefined && target.y !== undefined) {
    const cell = { x: target.x, y: target.y };
    const u = ctx.battle.units.find((x) => x.alive && x.x === cell.x && x.y === cell.y) ?? null;
    return { cell, unit: u };
  }
  return { cell: null, unit: null };
}

/**
 * 校验技能是否可用（不改变任何状态）。
 * @returns {{ok:boolean, reason?:string, detail?:string}}
 */
export function validateSkill(ctx, unit, skillId, target) {
  if (!unit.alive) return { ok: false, reason: REASON.UNIT_DEAD };
  const entry = unit.skills.find((s) => s.id === skillId);
  if (!entry) return { ok: false, reason: REASON.SKILL_NOT_OWNED };
  const skill = getSkill(skillId);
  if (entry.cd > 0) return { ok: false, reason: REASON.SKILL_ON_COOLDOWN, detail: `剩余 ${entry.cd} 回合` };
  if (unit.ap < skill.apCost) return { ok: false, reason: REASON.AP_NOT_ENOUGH };

  const { cell, unit: targetUnit } = normalizeTarget(ctx, unit, skill, target);

  if (skill.target === 'self') return { ok: true };

  if (!cell) return { ok: false, reason: REASON.INVALID_TARGET };
  const { w, h } = ctx.env;
  if (!inBounds(cell.x, cell.y, w, h)) return { ok: false, reason: REASON.INVALID_TARGET };

  const dist = chebyshev(unit, cell);
  if (skill.usesWeaponRange) {
    const weapon = getWeapon(unit.weaponId);
    if (!inWeaponRange(weapon, dist)) return { ok: false, reason: REASON.OUT_OF_RANGE };
  } else if (dist < skill.minRange || dist > skill.maxRange) {
    return { ok: false, reason: REASON.OUT_OF_RANGE };
  }

  if (skill.target === 'cell') {
    // 只要求在界内：手雷可以往掩体/墙根扔（炸毁半掩体就是靠这个），
    // 烟雾会自动跳过不可通行的格子。
    return { ok: true };
  }

  // ally / enemy：必须是活着的对应阵营单位
  if (!targetUnit || !targetUnit.alive) return { ok: false, reason: REASON.INVALID_TARGET };
  if (skill.target === 'ally' && targetUnit.team !== unit.team) {
    return { ok: false, reason: REASON.INVALID_TARGET, detail: '只能对友军使用' };
  }
  if (skill.target === 'enemy' && targetUnit.team === unit.team) {
    return { ok: false, reason: REASON.INVALID_TARGET, detail: '只能对敌人使用' };
  }
  if (skill.needsLos && !ctx.los.hasLOS(ctx.env, unit, targetUnit)) {
    return { ok: false, reason: REASON.NO_LOS };
  }
  return { ok: true };
}

/**
 * 结算技能：扣 AP、设冷却、应用效果、产事件。
 * 直接修改状态（调用方负责包在 store.mutate 里）。
 *
 * @returns {{ok:boolean, reason?:string, events:Array<object>, tilesChanged?:boolean, smokeChanged?:boolean}}
 */
export function useSkill(ctx, unit, skillId, target) {
  const check = validateSkill(ctx, unit, skillId, target);
  if (!check.ok) return { ok: false, reason: check.reason, events: [] };

  const entry = unit.skills.find((s) => s.id === skillId);
  const skill = getSkill(skillId);
  const { cell, unit: targetUnit } = normalizeTarget(ctx, unit, skill, target);

  unit.ap -= skill.apCost;
  entry.cd = effectiveCooldown(skill, entry);

  const events = [
    {
      t: 'skill',
      unitId: unit.id,
      skillId,
      name: skill.name,
      target: cell,
      targetUnitId: targetUnit?.id ?? null,
    },
  ];

  let tilesChanged = false;
  let smokeChanged = false;

  switch (skillId) {
    case 'dash': {
      unit.ap += skill.apGain;
      events.push({ t: 'ap', unitId: unit.id, ap: unit.ap, delta: skill.apGain });
      break;
    }

    case 'medkit': {
      const before = targetUnit.hp;
      targetUnit.hp = Math.min(targetUnit.maxHp, targetUnit.hp + skill.heal);
      events.push({
        t: 'heal',
        unitId: targetUnit.id,
        by: unit.id,
        amount: targetUnit.hp - before,
        hpBefore: before,
        hpAfter: targetUnit.hp,
      });
      for (const sid of skill.clears) {
        if (removeStatus(targetUnit, sid)) {
          events.push({ t: 'status', unitId: targetUnit.id, statusId: sid, applied: false });
        }
      }
      break;
    }

    case 'smoke': {
      const { w, h, tiles } = ctx.env;
      if (!ctx.battle.smoke) ctx.battle.smoke = [];
      const cells = [];
      for (const i of cellsInRange(w, h, cell.x, cell.y, skill.radius, false)) {
        if (!isPassable(tiles, i)) continue;
        const c = { x: i % w, y: Math.floor(i / w) };
        ctx.battle.smoke.push({ x: c.x, y: c.y, turns: skill.turns });
        cells.push(c);
      }
      smokeChanged = true;
      events.push({ t: 'smoke', cells, turns: skill.turns });
      break;
    }

    case 'frag': {
      const { w, h, tiles } = ctx.env;
      const affected = [];
      for (const u of ctx.battle.units) {
        if (!u.alive || u.team === unit.team) continue; // 不误伤友军
        if (chebyshev(u, cell) > skill.radius) continue;
        const raw = ctx.rng.range(skill.dmgMin, skill.dmgMax);
        const dmg = Math.max(CFG.COMBAT.MIN_DAMAGE, raw - u.armor);
        const before = u.hp;
        u.hp = Math.max(0, u.hp - dmg);
        const killed = u.hp === 0;
        if (killed) u.alive = false;
        affected.push({ unitId: u.id, dmg, hpBefore: before, hpAfter: u.hp, killed });
        events.push({
          t: 'attack',
          attackerId: unit.id,
          targetId: u.id,
          label: skill.name,
          hitChance: 100,
          roll: 0,
          hit: true,
          crit: false,
          dmg,
          hpBefore: before,
          hpAfter: u.hp,
          killed,
          cover: 'none',
          flanked: false,
        });
        if (killed) events.push({ t: 'death', unitId: u.id, by: unit.id });
      }

      // 炸毁半径内的半掩体 → 碎石
      if (skill.destroysHalfCover) {
        const terrain = [];
        for (const i of cellsInRange(w, h, cell.x, cell.y, skill.radius, false)) {
          if (tiles[i] !== TILE.HALF_COVER) continue;
          tiles[i] = TILE.RUBBLE;
          terrain.push({ x: i % w, y: Math.floor(i / w), from: TILE.HALF_COVER, to: TILE.RUBBLE });
        }
        if (terrain.length > 0) {
          tilesChanged = true;
          events.push({ t: 'terrain', changes: terrain });
        }
      }
      events.push({ t: 'explosion', cell, radius: skill.radius, affected });
      break;
    }

    case 'precise':
    case 'suppress': {
      // 走标准射击结算（命中/掩体/暴击/护甲），只是带技能修正
      const res = resolveAttack(ctx, unit, targetUnit, {
        accBonus: skill.accBonus,
        dmgBonus: skill.dmgBonus ?? 0,
        apCost: 0, // AP 已在上面按技能消耗扣过
        label: skill.name,
      });
      events.push(...res.events);
      if (res.ok && res.hit && skill.applies && targetUnit.alive) {
        addStatus(targetUnit, skill.applies.status, skill.applies.turns);
        events.push({
          t: 'status',
          unitId: targetUnit.id,
          statusId: skill.applies.status,
          turns: skill.applies.turns,
          applied: true,
        });
      }
      break;
    }

    default:
      throw new Error(`useSkill: 技能 "${skillId}" 没有实现结算逻辑`);
  }

  return { ok: true, events, tilesChanged, smokeChanged };
}

/** 技能的射程描述（UI 提示用） */
export function describeRange(unit, skill) {
  if (skill.usesWeaponRange) {
    const w = getWeapon(unit.weaponId);
    return `${w.minRange}~${w.maxRange} 格（武器射程）`;
  }
  if (skill.target === 'self') return '自身';
  return `${skill.minRange}~${skill.maxRange} 格`;
}

/** 某技能的 AP 消耗（AP 单位，用于 UI 文案） */
export function apCostText(skill) {
  return `${skill.apCost / 2} AP`;
}
