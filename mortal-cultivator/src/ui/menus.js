/**
 * 菜单层：开场三修士立绘选人 / 破境三选一 / 洞府经脉 / 设置 / 暂停 / 结算。
 */

import { HEROES, META_UPGRADES } from '../config.js';
import { upgradeCost } from '../game/progression.js';
import { HERO_CARD_SRC, ICON_SRC } from './assets.js';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function createMenus({ saveData, actions }) {
  const $ = (id) => document.getElementById(id);

  const overlay = $('overlay');
  const sections = {
    title: $('menu-title'),
    levelup: $('menu-levelup'),
    sanctuary: $('menu-sanctuary'),
    settings: $('menu-settings'),
    pause: $('menu-pause'),
    gameover: $('menu-gameover'),
  };

  let selectedHero = 'sword';
  let current = null;
  let prevMenu = 'title';

  function show(name) {
    if (name && name !== current && (name === 'sanctuary' || name === 'settings')) {
      prevMenu = current ?? 'none';
    }
    current = name;
    overlay.hidden = !name;
    document.getElementById('app').dataset.screen = name ?? 'battle';
    for (const [k, el] of Object.entries(sections)) {
      el.hidden = k !== name;
    }
    if (name === 'title') renderTitle();
    if (name === 'sanctuary') renderSanctuary();
    if (name === 'settings') syncSettings();
  }

  function hide() {
    show(null);
  }

  /* ---------------- 开场三修士立绘选人 ---------------- */

  function renderTitle() {
    $('title-stones').textContent = String(saveData.stones);
    const grid = $('hero-grid');
    grid.textContent = '';

    for (const h of HEROES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `hero-card hero-card--${h.id}${selectedHero === h.id ? ' hero-card--sel' : ''}`;
      card.dataset.heroId = h.id;
      card.setAttribute('aria-pressed', String(selectedHero === h.id));

      const frame = document.createElement('div');
      frame.className = 'hero-card__art';
      const img = document.createElement('img');
      img.src = HERO_CARD_SRC[h.id];
      img.alt = h.name;
      img.decoding = 'async';
      frame.append(img);

      const meta = document.createElement('div');
      meta.className = 'hero-card__body';

      const head = document.createElement('div');
      head.className = 'hero-card__head';
      const name = document.createElement('strong');
      name.textContent = h.name;
      const tag = document.createElement('span');
      tag.textContent = h.title;
      head.append(name, tag);

      const desc = document.createElement('p');
      desc.className = 'hero-card__desc';
      desc.textContent = h.tagline;

      const stats = document.createElement('div');
      stats.className = 'hero-card__stats';
      stats.textContent = `气血 ${h.maxHp + (saveData.upgrades.hp ?? 0) * 18} · 暴击 ${Math.round((h.crit + (saveData.upgrades.crit ?? 0) * 0.03) * 100)}%`;

      meta.append(head, desc, stats);
      card.append(frame, meta);
      card.addEventListener('click', () => {
        selectedHero = h.id;
        actions.playUi?.();
        renderTitle();
      });
      grid.append(card);
    }

    const rec = saveData.records;
    $('title-records').textContent =
      rec.runs > 0
        ? `历史最高：斩妖 ${rec.bestKills} · 存活 ${formatTime(rec.bestTime)} · Lv.${rec.bestLevel} · 诛妖皇 ${rec.bestBosses}`
        : '操作：WASD / 方向键走位 · Shift 冲遁无敌 · 默认自动御宝斩妖（手机左屏摇杆）';
  }

  /* ---------------- 破境三选一 ---------------- */

  function showLevelUp({ level, realm, choices }) {
    $('levelup-sub').textContent = `已达 Lv.${level} · ${realm.name} · 择一领悟（可按 1 / 2 / 3 快捷键）`;
    const list = $('levelup-list');
    list.textContent = '';

    choices.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'choice-card';
      btn.style.setProperty('--choice-color', c.color);

      const key = document.createElement('span');
      key.className = 'choice-card__key';
      key.textContent = String(idx + 1);

      const badge = document.createElement('span');
      badge.className = 'choice-card__tag';
      badge.textContent = c.tag;

      const iconWrap = document.createElement('div');
      iconWrap.className = 'choice-card__icon';
      if (c.iconId && ICON_SRC[c.iconId]) {
        const img = document.createElement('img');
        img.src = ICON_SRC[c.iconId];
        img.alt = c.name;
        iconWrap.append(img);
      } else {
        const glyph = document.createElement('span');
        glyph.className = 'choice-card__glyph';
        glyph.textContent = c.glyph ?? '✦';
        iconWrap.append(glyph);
      }

      const body = document.createElement('div');
      body.className = 'choice-card__body';

      const name = document.createElement('strong');
      name.className = 'choice-card__name';
      name.textContent = c.name;

      const desc = document.createElement('p');
      desc.className = 'choice-card__desc';
      desc.textContent = c.desc;

      body.append(badge, name, desc);
      btn.append(key, iconWrap, body);
      btn.addEventListener('click', () => actions.pickCard?.(idx));
      list.append(btn);
    });

    show('levelup');
  }

  /* ---------------- 洞府经脉永久强化 ---------------- */

  function renderSanctuary() {
    $('sanctuary-stones').textContent = String(saveData.stones);
    const list = $('sanctuary-list');
    list.textContent = '';

    for (const def of META_UPGRADES) {
      const lv = saveData.upgrades[def.id] ?? 0;
      const maxed = lv >= def.maxLv;
      const cost = upgradeCost(def, lv);

      const row = document.createElement('div');
      row.className = 'up-row';

      const info = document.createElement('div');
      info.className = 'up-row__info';
      const title = document.createElement('strong');
      title.textContent = `${def.name}（Lv.${lv}/${def.maxLv}）`;
      const desc = document.createElement('span');
      desc.textContent = def.desc;
      info.append(title, desc);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--sm btn--jade';
      btn.disabled = maxed || saveData.stones < cost;
      btn.textContent = maxed ? '已圆满' : `${cost} 灵石`;
      btn.addEventListener('click', () => {
        if (actions.buyUpgrade?.(def.id)) renderSanctuary();
      });

      row.append(info, btn);
      list.append(row);
    }
  }

  /* ---------------- 设置 ---------------- */

  function syncSettings() {
    const s = saveData.settings;
    $('set-auto').checked = s.autoAttack;
    $('set-sound').checked = s.sound;
    $('set-fps').checked = s.fps;
    $('set-volume').value = String(Math.round(s.volume * 100));
  }

  /* ---------------- 结算 ---------------- */

  function showGameOver(summary) {
    $('gameover-sub').textContent = `${summary.hero.name} · 止步 ${summary.realm.name}（Lv.${summary.level}）`;
    const grid = $('gameover-stats');
    grid.textContent = '';
    const rows = [
      ['本局斩妖', `${summary.kills} 头`],
      ['诛杀妖皇', `${summary.bossKills} 尊`],
      ['存活时长', formatTime(summary.elapsed)],
      ['最高连斩', `${summary.maxCombo} 连`],
      ['带回灵石', `+${summary.stonesEarned} 灵石`],
      ['洞府总灵石', `${saveData.stones} 灵石`],
    ];
    for (const [k, v] of rows) {
      const kEl = document.createElement('span');
      kEl.className = 'stat-row__k';
      kEl.textContent = k;
      const vEl = document.createElement('span');
      vEl.className = 'stat-row__v';
      vEl.textContent = v;
      grid.append(kEl, vEl);
    }
    show('gameover');
  }

  /* ---------------- 事件绑定 ---------------- */

  $('btn-start').addEventListener('click', () => actions.startRun?.(selectedHero));
  $('btn-sanctuary').addEventListener('click', () => { actions.playUi?.(); show('sanctuary'); });
  $('btn-title-settings').addEventListener('click', () => { actions.playUi?.(); show('settings'); });
  $('btn-sanctuary-back').addEventListener('click', () => { actions.playUi?.(); show(prevMenu === 'none' ? null : prevMenu); });
  $('btn-settings-back').addEventListener('click', () => { actions.playUi?.(); show(prevMenu === 'none' ? null : prevMenu); });
  $('btn-resume').addEventListener('click', () => actions.resume?.());
  $('btn-pause-settings').addEventListener('click', () => { actions.playUi?.(); show('settings'); });
  $('btn-pause-quit').addEventListener('click', () => actions.toTitle?.());
  $('btn-again').addEventListener('click', () => actions.startRun?.(selectedHero));
  $('btn-gameover-home').addEventListener('click', () => actions.toTitle?.());

  $('set-auto').addEventListener('change', (e) => actions.patchSetting?.({ autoAttack: e.target.checked }));
  $('set-sound').addEventListener('change', (e) => actions.patchSetting?.({ sound: e.target.checked }));
  $('set-fps').addEventListener('change', (e) => actions.patchSetting?.({ fps: e.target.checked }));
  $('set-volume').addEventListener('input', (e) => actions.patchSetting?.({ volume: Number(e.target.value) / 100 }));

  return {
    show,
    hide,
    showLevelUp,
    showGameOver,
    get current() { return current; },
    get selectedHero() { return selectedHero; },
  };
}
