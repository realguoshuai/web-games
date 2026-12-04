/**
 * 修为成长、境界判定、升级三选一构筑与洞府永久强化。
 * 纯函数 / 零 DOM 依赖，可完整无头单测。
 */

import { REALMS, TREASURES, TREASURE_ORDER, PERKS, META_UPGRADES } from '../config.js';

/** 升至下一级所需修为（前快后稳，开局 10 秒即可迎来首轮三选一） */
export function xpForLevel(level) {
  return Math.round(36 + (level - 1) * 26 + Math.pow(Math.max(0, level - 1), 1.38) * 9);
}

/** 按当前等级获取对应修仙境界 */
export function realmForLevel(level) {
  let res = REALMS[0];
  for (const r of REALMS) {
    if (level >= r.minLevel) res = r;
  }
  return res;
}

/** 洞府经脉强化当前升下一级所需灵石 */
export function upgradeCost(def, currentLv) {
  return def.baseCost + currentLv * def.stepCost;
}

/** 尝试购买一次洞府永久强化 */
export function buyMetaUpgrade(saveData, upgradeId) {
  const def = META_UPGRADES.find((u) => u.id === upgradeId);
  if (!def) return { ok: false, reason: '未知经脉' };
  const lv = saveData.upgrades[upgradeId] ?? 0;
  if (lv >= def.maxLv) return { ok: false, reason: '已臻圆满' };
  const cost = upgradeCost(def, lv);
  if (saveData.stones < cost) return { ok: false, reason: '灵石不足' };
  saveData.stones -= cost;
  saveData.upgrades[upgradeId] = lv + 1;
  return { ok: true, level: lv + 1, cost };
}

/**
 * 为当前局生成 3 张不重复的「破境三选一」卡片（法宝解锁 / 法宝进阶 / 仙法词条）。
 * @param {{treasures:Record<string,number>, perkStacks:Record<string,number>}} runState
 * @param {()=>number} [rand]
 */
export function rollLevelChoices(runState, rand = Math.random) {
  const pool = [];

  for (const id of TREASURE_ORDER) {
    const def = TREASURES[id];
    const lv = runState.treasures[id] ?? 0;
    if (lv >= def.maxLv) continue;
    const nextLv = lv + 1;
    const spec = def.levels[nextLv - 1];
    pool.push({
      kind: 'treasure',
      id,
      nextLv,
      tag: lv === 0 ? '新法宝' : nextLv === def.maxLv ? '大圆满' : `进阶 Lv.${nextLv}`,
      name: def.name,
      desc: spec.desc,
      color: def.color,
      iconId: id,
      weight: lv === 0 ? 15 : 18,
    });
  }

  for (const perk of PERKS) {
    const stack = runState.perkStacks[perk.id] ?? 0;
    if (stack >= perk.maxStack) continue;
    pool.push({
      kind: 'perk',
      id: perk.id,
      nextLv: stack + 1,
      tag: stack === 0 ? '仙法词条' : `精进 Lv.${stack + 1}`,
      name: perk.name,
      desc: perk.desc,
      color: '#f5c96a',
      glyph: perk.icon,
      weight: 10,
    });
  }

  const picked = [];
  const available = [...pool];
  while (picked.length < 3 && available.length > 0) {
    let total = 0;
    for (const item of available) total += item.weight;
    let r = rand() * total;
    let idx = available.length - 1;
    for (let i = 0; i < available.length; i++) {
      r -= available[i].weight;
      if (r <= 0) {
        idx = i;
        break;
      }
    }
    picked.push(available.splice(idx, 1)[0]);
  }

  // 所有法宝与词条均已满级时的兜底奖励：真元灌顶
  while (picked.length < 3) {
    picked.push({
      kind: 'heal',
      id: `elixir_${picked.length}`,
      nextLv: 1,
      tag: '仙露回春',
      name: '九转灵丹',
      desc: '立即回复 50% 气血，并获得 15 灵石',
      color: '#34d399',
      glyph: '✦',
    });
  }

  return picked;
}
