/**
 * 单位信息面板：选中/悬停单位的详情、命中率预览、移动预览。
 *
 * 命中率预览直接展示 computeHit 的分项明细 —— 玩家能看清"为什么打不中"，
 * 而不是只看到一个百分比。
 */

import { REASON_TEXT, TEAM } from '../config.js';
import { getWeapon } from '../game/weapons.js';
import { getSkill } from '../game/skills.js';
import { apText } from '../game/turn.js';
import { STATUS } from '../game/units.js';

export function createPanels({ store }) {
  const el = document.getElementById('panel-unit');
  let lastUnitId = null;
  let lastHitKey = '';
  let lastMoveKey = '';

  function clear() {
    el.textContent = '';
    el.hidden = true;
    lastUnitId = null;
  }

  function section(title) {
    const h = document.createElement('h3');
    h.className = 'panel__title';
    h.textContent = title;
    return h;
  }

  function line(text, cls) {
    const p = document.createElement('div');
    if (cls) p.className = cls;
    p.textContent = text;
    return p;
  }

  /**
   * 显示单位详情。
   * @param {object|null} unit
   */
  function showUnit(unit) {
    if (!unit) {
      if (lastUnitId !== null) clear();
      return;
    }
    lastUnitId = unit.id;
    el.hidden = false;
    el.textContent = '';

    el.append(section(unit.name));
    el.append(line(`生命 ${unit.hp}/${unit.maxHp}`));
    el.append(line(`行动点 ${apText(unit.ap)}/${apText(unit.maxAp)}`));

    const weapon = getWeapon(unit.weaponId);
    el.append(line(`${weapon.name} · 射程 ${weapon.minRange}~${weapon.maxRange} · 伤害 ${weapon.dmgMin}~${weapon.dmgMax}`));
    if (unit.armor > 0) el.append(line(`护甲 ${unit.armor}`));
    if (unit.accBonus) el.append(line(`命中 ${unit.accBonus > 0 ? '+' : ''}${unit.accBonus}%`));
    if (unit.dmgBonus) el.append(line(`伤害 +${unit.dmgBonus}`));

    if (unit.statuses.length > 0) {
      const names = unit.statuses.map((s) => `${STATUS[s.id]?.name ?? s.id}(${s.turns})`).join('、');
      el.append(line(`状态：${names}`, 'panel__warn'));
    }

    if (unit.team === TEAM.PLAYER) {
      for (const entry of unit.skills) {
        const skill = getSkill(entry.id);
        el.append(line(`· ${skill.name}（${apText(skill.apCost)} AP）${entry.cd > 0 ? ` 冷却 ${entry.cd}` : ''}`, 'panel__dim'));
      }
    } else if (store.get().settings.showDebug && unit.ai) {
      el.append(line(`AI：${unit.ai.state}（调试）`, 'panel__dim'));
    }

    // 命中率 / 移动预览挂在单位信息下方（由 showHit / showMove 追加）
    el.append(placeholder('hit'));
    el.append(placeholder('move'));
    lastHitKey = '';
    lastMoveKey = '';
  }

  function placeholder(key) {
    const div = document.createElement('div');
    div.dataset.slot = key;
    return div;
  }

  function slot(key) {
    return el.querySelector(`[data-slot="${key}"]`);
  }

  /**
   * 命中率预览。
   * @param {object|null} info engine.previewAttack 的结果
   */
  function showHit(info) {
    const box = slot('hit');
    if (!box) return;
    const key = info ? JSON.stringify(info) : '';
    if (key === lastHitKey) return;
    lastHitKey = key;

    box.textContent = '';
    if (!info) return;

    box.append(section('射击预估'));
    if (!info.ok) {
      box.append(line(REASON_TEXT[info.reason] ?? info.reason, 'panel__warn'));
      if (info.breakdown) {
        box.append(line(`命中率 ${info.chance}%（但当前不可射击）`, 'panel__dim'));
      }
      return;
    }

    const coverLabel = info.cover === 'full' ? '全掩体' : info.cover === 'half' ? '半掩体' : '无掩体';
    box.append(line(`命中率 ${info.chance}% · ${coverLabel}${info.flanked ? ' · 侧袭' : ''}`, 'panel__strong'));
    box.append(line(`暴击 ${info.critChance}% · 期望伤害 ${info.expected} · 消耗 ${apText(info.apCost)} AP`, 'panel__dim'));
    for (const [label, mod] of info.breakdown) {
      box.append(line(`  ${label} ${mod > 0 ? '+' : ''}${mod}`, 'panel__dim'));
    }
  }

  /**
   * 移动预览。
   * @param {object|null} info engine.previewMove 的结果
   */
  function showMove(info) {
    const box = slot('move');
    if (!box) return;
    const key = info ? JSON.stringify(info) : '';
    if (key === lastMoveKey) return;
    lastMoveKey = key;

    box.textContent = '';
    if (!info) return;

    box.append(section('移动'));
    if (info.ok) {
      box.append(line(`消耗 ${apText(info.cost)} AP → 剩余 ${apText(info.apAfter)} AP`, 'panel__dim'));
    } else {
      const extra = info.need ? `（需要 ${apText(info.need)} AP，现有 ${apText(info.have)} AP）` : '';
      box.append(line(`${REASON_TEXT[info.reason] ?? info.reason}${extra}`, 'panel__warn'));
    }
  }

  return { showUnit, showHit, showMove, clear };
}
