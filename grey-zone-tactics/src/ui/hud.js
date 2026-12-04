/**
 * 战斗 HUD（DOM）：顶栏信息、队伍卡片、技能栏、结束回合、确认条。
 *
 * 只做渲染与事件转发：
 *  - 状态从 store 读；
 *  - 玩家动作转成 input 的意图（selectUnit / startSkillMode / endTurn / undo …）；
 *  - 不直接改游戏状态。
 */

import { TEAM, OBJECTIVE, INPUT_MODE, BATTLE_PHASE } from '../config.js';
import { getSkill } from '../game/skills.js';
import { getWeapon } from '../game/weapons.js';
import { apText } from '../game/turn.js';
import { portraitUrl, iconUrl } from './assets.js';

const SKILL_KEYS = ['Q', 'W', 'E'];

export function createHud({ store, input, hooks = {} }) {
  const $ = (id) => document.getElementById(id);

  const hud = $('hud');
  const elFloor = $('hud-floor');
  const elTurn = $('hud-turn');
  const elObjective = $('hud-objective');
  const elRoster = $('roster');
  const elSkillbar = $('skillbar');
  const btnAttack = $('btn-attack');
  const btnEndTurn = $('btn-endturn');
  const btnUndo = $('btn-undo');
  const btnHelp = $('btn-help');
  const btnPause = $('btn-pause');
  const btnThreat = $('btn-threat');
  const guideEl = $('hud-guide');
  const guideText = $('hud-guide-text');
  const guideClose = $('hud-guide-close');
  const confirmBar = $('confirm-bar');
  const confirmText = $('confirm-text');

  /** 本会话内是否被玩家主动关闭了顶部提示条 */
  let guideDismissed = false;

  function battle() {
    return store.get().battle;
  }

  /** 判断单位本回合是否还能开火或释放至少一个就绪技能 */
  function canUnitActMeaningfully(u) {
    if (!u || !u.alive) return false;
    const weapon = getWeapon(u.weaponId);
    if (u.ap >= weapon.apCost) return true;
    return u.skills.some((entry) => entry.cd === 0 && u.ap >= getSkill(entry.id).apCost);
  }

  /** 判断单位是否还能走至少 1 格或开火/放技能 */
  function canUnitDoAnything(u) {
    if (!u || !u.alive) return false;
    return u.ap >= 2 || canUnitActMeaningfully(u);
  }

  function objectiveText(b) {
    if (b.objective === OBJECTIVE.EXTRACT) {
      const alive = b.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
      const inZone = alive.filter((u) => b.extraction?.some((c) => c.x === u.x && c.y === u.y)).length;
      return `撤离 ${inZone}/${alive.length}`;
    }
    const enemies = b.units.filter((u) => u.alive && u.team === TEAM.ENEMY).length;
    return `歼灭 剩 ${enemies}`;
  }

  /* ---------------- 渲染 ---------------- */

  function renderTop(b) {
    elFloor.textContent = `第 ${b.floor} 层`;
    elTurn.textContent = `回合 ${b.turn}`;
    elObjective.textContent = objectiveText(b);
  }

  function renderRoster(b) {
    const t = store.getTransient();
    elRoster.textContent = '';
    const players = b.units.filter((u) => u.team === TEAM.PLAYER);
    const sel = players.find((u) => u.id === t.selectedUnitId && u.alive) ?? null;
    const selCannotAct = Boolean(sel && !canUnitActMeaningfully(sel));

    players.forEach((u, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = t.selectedUnitId === u.id;
      const shouldNudge = selCannotAct && !isSelected && canUnitActMeaningfully(u);
      btn.className = `roster__card${u.alive ? '' : ' roster__card--dead'}${shouldNudge ? ' roster__card--ready' : ''}`;
      btn.disabled = !u.alive;
      btn.setAttribute('aria-selected', String(isSelected));
      btn.dataset.unitId = String(u.id);

      const pSrc = portraitUrl(u.kind);
      if (pSrc) {
        const avatar = document.createElement('img');
        avatar.className = 'roster__avatar';
        avatar.src = pSrc;
        avatar.alt = u.name;
        avatar.decoding = 'async';
        btn.append(avatar);
      }

      const info = document.createElement('div');
      info.className = 'roster__info';

      const name = document.createElement('span');
      name.className = 'roster__name';
      name.textContent = `${i + 1} ${u.name}`;

      const meta = document.createElement('span');
      meta.className = 'roster__meta';
      meta.textContent = u.alive ? `HP ${u.hp}/${u.maxHp} · AP ${apText(u.ap)}` : '阵亡';

      const bars = document.createElement('div');
      bars.className = 'roster__bars';

      const hpRatio = u.alive ? Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp))) : 0;
      const hpBar = document.createElement('div');
      hpBar.className = 'roster__bar';
      const hpFill = document.createElement('div');
      hpFill.className = `roster__bar-fill ${hpRatio > 0.6 ? 'roster__bar-fill--hp' : hpRatio > 0.3 ? 'roster__bar-fill--hp-mid' : 'roster__bar-fill--hp-low'}`;
      hpFill.style.width = `${Math.round(hpRatio * 100)}%`;
      hpBar.append(hpFill);

      const apRatio = u.alive ? Math.max(0, Math.min(1, u.ap / Math.max(1, u.maxAp))) : 0;
      const apBar = document.createElement('div');
      apBar.className = 'roster__bar';
      const apFill = document.createElement('div');
      apFill.className = 'roster__bar-fill roster__bar-fill--ap';
      apFill.style.width = `${Math.round(apRatio * 100)}%`;
      apBar.append(apFill);

      bars.append(hpBar, apBar);
      info.append(name, meta, bars);
      btn.append(info);
      btn.addEventListener('click', () => input.selectUnit(u.id));
      elRoster.append(btn);
    });
  }

  function renderSkills(b) {
    const t = store.getTransient();
    elSkillbar.textContent = '';
    const sel = b.units.find((u) => u.id === t.selectedUnitId && u.alive);
    if (!sel) return;

    sel.skills.forEach((entry, i) => {
      const skill = getSkill(entry.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-btn';
      btn.dataset.skillId = skill.id;
      btn.setAttribute('aria-pressed', String(t.inputMode === INPUT_MODE.TARGET_SKILL && t.pendingSkillId === skill.id));
      btn.disabled = entry.cd > 0 || sel.ap < skill.apCost || input.isLocked();

      const key = document.createElement('span');
      key.className = 'skill-btn__key';
      key.textContent = SKILL_KEYS[i] ?? '';

      const iSrc = iconUrl(skill.id);
      if (iSrc) {
        const icon = document.createElement('img');
        icon.className = 'skill-btn__icon';
        icon.src = iSrc;
        icon.alt = '';
        icon.decoding = 'async';
        btn.append(icon);
      }

      const body = document.createElement('span');
      body.className = 'skill-btn__body';

      const label = document.createElement('span');
      label.className = 'skill-btn__label';
      label.textContent = skill.name;

      const cost = document.createElement('span');
      cost.className = 'skill-btn__cost';
      cost.textContent = `${apText(skill.apCost)} AP`;

      body.append(label, cost);
      if (entry.cd > 0) {
        const cd = document.createElement('span');
        cd.className = 'skill-btn__cd';
        cd.textContent = `冷却 ${entry.cd}`;
        body.append(cd);
      }

      btn.append(key, body);

      btn.title = skill.desc;
      btn.addEventListener('click', () => input.startSkillMode(skill.id));
      elSkillbar.append(btn);
    });
  }

  function renderButtons(b) {
    const t = store.getTransient();
    const locked = input.isLocked();
    const players = b.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
    const sel = players.find((u) => u.id === t.selectedUnitId) ?? null;
    const weapon = sel ? getWeapon(sel.weaponId) : null;
    const canAttack = Boolean(sel && weapon && sel.ap >= weapon.apCost);
    const anyUnitCanAct = players.some((u) => canUnitDoAnything(u));

    btnEndTurn.disabled = locked || t.battlePhase !== BATTLE_PHASE.PLAYER_INPUT;
    btnEndTurn.classList.toggle('btn--pulse', !btnEndTurn.disabled && !anyUnitCanAct);

    btnUndo.disabled = locked || !t.undoMove;

    btnAttack.textContent = weapon ? `攻击 (${apText(weapon.apCost)} AP)` : '攻击';
    btnAttack.disabled = locked || !canAttack;
    btnAttack.setAttribute('aria-pressed', String(t.inputMode === INPUT_MODE.TARGET_ATTACK));

    btnThreat.setAttribute('aria-pressed', String(store.get().settings.showThreat));
  }

  function renderGuide(b) {
    if (!guideEl || !guideText) return;
    if (guideDismissed) {
      guideEl.hidden = true;
      return;
    }
    const t = store.getTransient();
    const players = b.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
    const sel = players.find((u) => u.id === t.selectedUnitId) ?? null;
    let msg = '';

    if (t.battlePhase !== BATTLE_PHASE.PLAYER_INPUT || t.animLock) {
      msg = '敌方回合 / 动作回放中… 按 S 可跳过动画';
    } else if (t.inputMode === INPUT_MODE.TARGET_SKILL && t.pendingSkillId) {
      const sk = getSkill(t.pendingSkillId);
      const targetTip =
        sk.target === 'enemy' ? '点击敌人' : sk.target === 'ally' ? '点击友军或自身' : '点击目标地面格';
      msg = `技能瞄准【${sk.name}】：${targetTip}释放 · 右键或 Esc 取消`;
    } else if (t.inputMode === INPUT_MODE.TARGET_ATTACK) {
      msg = '射击瞄准：点击红框敌人开火 · 右键或 Esc 取消';
    } else if (sel) {
      const weapon = getWeapon(sel.weaponId);
      const othersReady = players.filter((u) => u.id !== sel.id && canUnitActMeaningfully(u));
      if (!canUnitActMeaningfully(sel)) {
        if (othersReady.length > 0) {
          const next = othersReady[0];
          const idxNum = b.units.filter((u) => u.team === TEAM.PLAYER).findIndex((u) => u.id === next.id) + 1;
          msg = `${sel.name} 行动点不足开火 → 点左下角切换【${idxNum} ${next.name}】（剩余 ${apText(next.ap)} AP）`;
        } else {
          msg = '全队行动点已用尽 → 点右下角「结束回合」（或按空格）';
        }
      } else if (input.hasShootableTarget?.()) {
        const suffix = othersReady.length > 0 ? ` · 另有 ${othersReady.length} 名队友可行动` : '';
        msg = `点蓝虚线格移动，或直接点红框敌人开火（${apText(weapon.apCost)} AP）${suffix}`;
      } else {
        const suffix = othersReady.length > 0 ? ` · 左下角可切换 ${othersReady.length} 名队友` : '';
        msg = `点蓝虚线格贴近沙袋/货箱掩体移动（当前余 ${apText(sel.ap)} AP）${suffix}`;
      }
    }

    if (!msg) {
      guideEl.hidden = true;
      return;
    }
    guideText.textContent = msg;
    guideEl.hidden = false;
  }

  function refresh() {
    const b = battle();
    if (!b) {
      hud.hidden = true;
      return;
    }
    hud.hidden = false;
    renderTop(b);
    renderRoster(b);
    renderSkills(b);
    renderButtons(b);
    renderGuide(b);
  }

  /** 确认条（触摸端二次确认） */
  function setConfirm(text) {
    if (!text) {
      confirmBar.hidden = true;
      confirmText.textContent = '';
      return;
    }
    confirmText.textContent = text;
    confirmBar.hidden = false;
  }

  /* ---------------- 事件绑定 ---------------- */

  btnAttack.addEventListener('click', () => input.startAttackMode());
  btnEndTurn.addEventListener('click', () => input.endTurn());
  btnUndo.addEventListener('click', () => input.undo());
  btnHelp?.addEventListener('click', () => hooks.onHelp?.());
  btnPause.addEventListener('click', () => hooks.onPause?.());
  btnThreat.addEventListener('click', () => hooks.onToggleSetting?.('showThreat'));
  guideClose?.addEventListener('click', () => {
    guideDismissed = true;
    if (guideEl) guideEl.hidden = true;
  });
  $('confirm-yes').addEventListener('click', () => input.confirm());
  $('confirm-no').addEventListener('click', () => input.cancel());

  // 状态变化后刷新（低频事件；按钮状态在 input.refresh 里也会刷新）
  store.on('state:changed', () => {
    if (!hud.hidden) refresh();
  });

  return { refresh, setConfirm };
}
