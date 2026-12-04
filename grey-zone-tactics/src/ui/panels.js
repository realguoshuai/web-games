/**
 * 单位信息面板：选中/悬停单位的详情、可视化血量/AP条、命中率预览、移动预览。
 *
 * 命中率预览直接展示 computeHit 的分项明细 —— 玩家能看清"为什么打不中"，
 * 而不是只看到一个百分比。
 */

import { REASON_TEXT, TEAM } from '../config.js';
import { getWeapon } from '../game/weapons.js';
import { getSkill } from '../game/skills.js';
import { apText } from '../game/turn.js';
import { STATUS } from '../game/units.js';
import { portraitUrl } from './assets.js';

export function createPanels({ store }) {
  const el = document.getElementById('panel-unit');
  let lastUnitId = null;
  let lastHitKey = '';
  let lastMoveKey = '';
  let lastTerrainKey = '';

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

  function meter(label, valueText, ratio, fillClass) {
    const wrap = document.createElement('div');
    wrap.className = 'meter';

    const row = document.createElement('div');
    row.className = 'meter__row';
    const k = document.createElement('span');
    k.textContent = label;
    const v = document.createElement('strong');
    v.textContent = valueText;
    row.append(k, v);

    const track = document.createElement('div');
    track.className = 'meter__track';
    const fill = document.createElement('div');
    fill.className = `meter__fill ${fillClass}`;
    fill.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
    track.append(fill);

    wrap.append(row, track);
    return wrap;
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

    // 战术档案头部：角色立绘头像 + 名称 + 阵营胶囊
    const isPlayer = unit.team === TEAM.PLAYER;
    const head = document.createElement('div');
    head.className = 'panel__head';

    const pSrc = portraitUrl(unit.kind);
    if (pSrc) {
      const portrait = document.createElement('img');
      portrait.className = `panel__portrait ${isPlayer ? 'panel__portrait--player' : unit.elite ? 'panel__portrait--elite' : 'panel__portrait--enemy'}`;
      portrait.src = pSrc;
      portrait.alt = unit.name;
      portrait.decoding = 'async';
      head.append(portrait);
    }

    const identity = document.createElement('div');
    identity.className = 'panel__identity';
    const name = document.createElement('h3');
    name.className = 'panel__name';
    name.textContent = unit.name;
    const tag = document.createElement('span');
    tag.className = `panel__tag ${isPlayer ? 'panel__tag--player' : unit.elite ? 'panel__tag--elite' : 'panel__tag--enemy'}`;
    tag.textContent = isPlayer ? '友军特勤' : unit.elite ? '精英敌军' : '敌方单位';
    identity.append(name, tag);
    head.append(identity);
    el.append(head);

    // 血量与 AP 可视化进度条
    const bars = document.createElement('div');
    bars.className = 'panel__bars';
    const hpRatio = unit.hp / Math.max(1, unit.maxHp);
    const hpClass =
      hpRatio > 0.6 ? 'meter__fill--hp-ok' : hpRatio > 0.3 ? 'meter__fill--hp-mid' : 'meter__fill--hp-low';
    bars.append(meter('生命 HP', `${unit.hp}/${unit.maxHp}`, hpRatio, hpClass));
    bars.append(meter('行动 AP', `${apText(unit.ap)}/${apText(unit.maxAp)}`, unit.ap / Math.max(1, unit.maxAp), 'meter__fill--ap'));
    el.append(bars);

    // 武器与属性摘要卡
    const weapon = getWeapon(unit.weaponId);
    const extras = [];
    if (unit.armor > 0) extras.push(`护甲 ${unit.armor}`);
    if (unit.accBonus) extras.push(`命中 ${unit.accBonus > 0 ? '+' : ''}${unit.accBonus}%`);
    if (unit.dmgBonus) extras.push(`伤害 +${unit.dmgBonus}`);
    const weaponBox = document.createElement('div');
    weaponBox.className = 'panel__weapon';
    weaponBox.textContent =
      `${weapon.name} · 射程 ${weapon.minRange}~${weapon.maxRange} · 伤害 ${weapon.dmgMin}~${weapon.dmgMax}` +
      (extras.length ? ` · ${extras.join(' · ')}` : '');
    el.append(weaponBox);

    if (unit.statuses.length > 0) {
      const names = unit.statuses.map((s) => `${STATUS[s.id]?.name ?? s.id}(${s.turns})`).join('、');
      el.append(line(`状态：${names}`, 'panel__warn'));
    }

    if (isPlayer) {
      for (const entry of unit.skills) {
        const skill = getSkill(entry.id);
        const row = document.createElement('div');
        row.className = 'panel__skill';
        const left = document.createElement('span');
        left.textContent = `${skill.name}（${apText(skill.apCost)} AP）`;
        const right = document.createElement('span');
        right.className = entry.cd > 0 ? 'panel__skill-cd' : 'panel__dim';
        right.textContent = entry.cd > 0 ? `冷却 ${entry.cd}` : '就绪';
        row.append(left, right);
        el.append(row);
      }
    } else if (store.get().settings.showDebug && unit.ai) {
      el.append(line(`AI：${unit.ai.state}（调试）`, 'panel__dim'));
    }

    el.append(placeholder('hit'));
    el.append(placeholder('move'));
    el.append(placeholder('terrain'));
    lastHitKey = '';
    lastMoveKey = '';
    lastTerrainKey = '';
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
        box.append(line(`命中率 ${info.chance}%（当前不可射击）`, 'panel__dim'));
      }
      return;
    }

    const coverLabel = info.cover === 'full' ? '全掩体' : info.cover === 'half' ? '半掩体' : '无掩体';
    box.append(line(`命中 ${info.chance}% · ${coverLabel}${info.flanked ? ' · 侧袭!' : ''}`, 'panel__strong'));
    box.append(line(`暴击 ${info.critChance}% · 均伤 ${info.expected} · 消耗 ${apText(info.apCost)} AP`, 'panel__dim'));
    for (const [label, mod] of info.breakdown) {
      const row = document.createElement('div');
      row.className = 'panel__breakdown';
      const k = document.createElement('span');
      k.className = 'panel__dim';
      k.textContent = label;
      const v = document.createElement('span');
      v.className = mod > 0 ? 'panel__pos' : mod < 0 ? 'panel__neg' : 'panel__dim';
      v.textContent = `${mod > 0 ? '+' : ''}${mod}%`;
      row.append(k, v);
      box.append(row);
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

    box.append(section('移动预览'));
    if (info.ok) {
      box.append(line(`消耗 ${apText(info.cost)} AP → 剩余 ${apText(info.apAfter)} AP`, 'panel__dim'));
    } else {
      const extra = info.need ? `（需 ${apText(info.need)} AP，现有 ${apText(info.have)} AP）` : '';
      box.append(line(`${REASON_TEXT[info.reason] ?? info.reason}${extra}`, 'panel__warn'));
    }
  }

  /**
   * 地形说明（悬停格子时显示）。
   * @param {{coord:string,title:string,desc:string}|null} info
   */
  function showTerrain(info) {
    const box = slot('terrain');
    if (!box) return;
    const key = info ? `${info.coord}|${info.title}|${info.desc}` : '';
    if (key === lastTerrainKey) return;
    lastTerrainKey = key;

    box.textContent = '';
    if (!info) return;

    box.append(section(`格位 ${info.coord}`));
    box.append(line(info.title, 'panel__strong'));
    box.append(line(info.desc, 'panel__dim'));
  }

  return { showUnit, showHit, showMove, showTerrain, clear };
}
