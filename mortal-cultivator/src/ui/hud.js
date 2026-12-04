/**
 * 新国风玄金古玉战斗 HUD（顶边修为条 / 左上太极头像气血 / 中上计时与妖皇血条 / 右上连斩 / 左下 4 法宝槽 / 右下冲遁）。
 */

import { TREASURES, TREASURE_ORDER, DASH } from '../config.js';
import { HERO_AVATAR_SRC, ICON_SRC } from './assets.js';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function createHud({ hooks = {} } = {}) {
  const $ = (id) => document.getElementById(id);

  const hud = $('hud');
  const xpFill = $('hud-xp-fill');
  const xpLabel = $('hud-xp-label');
  const avatarImg = $('hud-avatar');
  const realmEl = $('hud-realm');
  const levelEl = $('hud-level');
  const hpFill = $('hud-hp-fill');
  const hpText = $('hud-hp-text');
  const timerEl = $('hud-timer');
  const killsEl = $('hud-kills');
  const stonesEl = $('hud-stones');
  const comboWrap = $('hud-combo');
  const comboVal = $('hud-combo-val');
  const bossWrap = $('hud-boss');
  const bossFill = $('hud-boss-fill');
  const bossName = $('hud-boss-name');
  const slotsEl = $('hud-treasures');
  const btnDash = $('btn-dash');
  const dashCdEl = $('btn-dash-cd');
  const btnAuto = $('btn-auto');
  const btnMute = $('btn-mute');
  const btnPause = $('btn-pause');
  const bannerEl = $('hud-banner');
  const bannerTitle = $('hud-banner-title');
  const bannerSub = $('hud-banner-sub');
  const fpsEl = $('hud-fps');

  let bannerTimer = 0;
  let lastHeroId = '';

  // 初始化 4 个玄金法宝槽
  const slotEls = new Map();
  slotsEl.textContent = '';
  for (const id of TREASURE_ORDER) {
    const def = TREASURES[id];
    const slot = document.createElement('div');
    slot.className = 'treasure-slot treasure-slot--locked';
    slot.title = `${def.name}：${def.desc}`;

    const img = document.createElement('img');
    img.className = 'treasure-slot__icon';
    img.src = ICON_SRC[id];
    img.alt = def.short;
    img.decoding = 'async';

    const cdMask = document.createElement('div');
    cdMask.className = 'treasure-slot__cd';

    const lv = document.createElement('span');
    lv.className = 'treasure-slot__lv';
    lv.textContent = '';

    const label = document.createElement('span');
    label.className = 'treasure-slot__name';
    label.textContent = def.short;

    slot.append(img, cdMask, lv, label);
    slotsEl.append(slot);
    slotEls.set(id, { slot, cdMask, lv });
  }

  btnAuto.addEventListener('click', () => hooks.onToggleAuto?.());
  btnMute.addEventListener('click', () => hooks.onToggleMute?.());
  btnPause.addEventListener('click', () => hooks.onPause?.());

  function showBanner(title, sub) {
    bannerTitle.textContent = title;
    bannerSub.textContent = sub ?? '';
    bannerEl.hidden = false;
    bannerEl.classList.remove('hud-banner--show');
    // 触发重排重新播放淡入动画
    void bannerEl.offsetWidth;
    bannerEl.classList.add('hud-banner--show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => {
      bannerEl.hidden = true;
    }, 2600);
  }

  function update(st, saveData, fps = 60) {
    const visible = st.phase !== 'title';
    hud.hidden = !visible;
    if (!visible || !st.player) return;

    if (lastHeroId !== st.hero.id) {
      lastHeroId = st.hero.id;
      avatarImg.src = HERO_AVATAR_SRC[st.hero.id];
      avatarImg.alt = st.hero.name;
    }

    const p = st.player;
    const hpRatio = Math.max(0, Math.min(1, p.hp / Math.max(1, p.maxHp)));
    hpFill.style.width = `${(hpRatio * 100).toFixed(1)}%`;
    hpText.textContent = `${Math.ceil(p.hp)} / ${p.maxHp}`;

    const xpRatio = Math.max(0, Math.min(1, st.xp / Math.max(1, st.xpNeed)));
    xpFill.style.width = `${(xpRatio * 100).toFixed(1)}%`;
    xpLabel.textContent = `Lv.${st.level} · ${st.realm.name}`;

    realmEl.textContent = st.realm.name;
    realmEl.style.color = st.realm.color;
    levelEl.textContent = `Lv.${st.level}`;

    timerEl.textContent = formatTime(st.elapsed);
    killsEl.textContent = String(st.kills);
    stonesEl.textContent = String(st.stonesEarned);

    if (st.combo >= 3) {
      comboWrap.hidden = false;
      comboVal.textContent = `×${st.combo}`;
    } else {
      comboWrap.hidden = true;
    }

    // 妖皇血条
    const boss = st.bossId ? st.monsters.find((m) => m.id === st.bossId && m.hp > 0) : null;
    if (boss) {
      bossWrap.hidden = false;
      bossName.textContent = boss.name;
      bossFill.style.width = `${Math.max(0, Math.min(100, (boss.hp / boss.maxHp) * 100)).toFixed(1)}%`;
    } else {
      bossWrap.hidden = true;
    }

    // 4 法宝槽
    for (const id of TREASURE_ORDER) {
      const { slot, cdMask, lv } = slotEls.get(id);
      const level = st.treasures[id] ?? 0;
      const unlocked = level > 0;
      slot.classList.toggle('treasure-slot--locked', !unlocked);
      slot.classList.toggle('treasure-slot--max', level >= TREASURES[id].maxLv);
      lv.textContent = unlocked ? (level >= TREASURES[id].maxLv ? '满' : `Lv.${level}`) : '未得';

      if (unlocked && id !== 'bagua') {
        const spec = TREASURES[id].levels[level - 1];
        const maxCd = spec.cd * st.mods.cd;
        const remain = Math.max(0, st.treasureCd[id] ?? 0);
        const pct = Math.min(100, (remain / Math.max(0.05, maxCd)) * 100);
        cdMask.style.height = `${pct.toFixed(0)}%`;
      } else {
        cdMask.style.height = '0%';
      }
    }

    // 冲遁按钮冷却
    const dashMax = DASH.COOLDOWN * st.mods.dashCd;
    const dashRemain = p.dashCd;
    btnDash.classList.toggle('dash-btn--cd', dashRemain > 0);
    dashCdEl.textContent = dashRemain > 0 ? dashRemain.toFixed(1) : '冲遁';

    // 顶部设置切换态
    const s = saveData.settings;
    btnAuto.textContent = s.autoAttack ? '自动御宝' : '手动出招';
    btnAuto.setAttribute('aria-pressed', String(s.autoAttack));
    btnMute.textContent = s.sound ? '音效开' : '静音';
    btnMute.setAttribute('aria-pressed', String(s.sound));

    fpsEl.hidden = !s.fps;
    if (s.fps) fpsEl.textContent = `${Math.round(fps)} FPS`;
  }

  return { update, showBanner };
}
