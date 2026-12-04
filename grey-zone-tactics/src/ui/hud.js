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
  const btnPause = $('btn-pause');
  const btnThreat = $('btn-threat');
  const confirmBar = $('confirm-bar');
  const confirmText = $('confirm-text');

  function battle() {
    return store.get().battle;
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
    players.forEach((u, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `roster__card${u.alive ? '' : ' roster__card--dead'}`;
      btn.disabled = !u.alive;
      btn.setAttribute('aria-selected', String(t.selectedUnitId === u.id));
      btn.dataset.unitId = String(u.id);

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
      btn.append(name, meta, bars);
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

      const label = document.createElement('span');
      label.textContent = skill.name;

      const cost = document.createElement('span');
      cost.className = 'skill-btn__cost';
      cost.textContent = `${apText(skill.apCost)} AP`;

      btn.append(key, label, cost);

      if (entry.cd > 0) {
        const cd = document.createElement('span');
        cd.className = 'skill-btn__cd';
        cd.textContent = `冷却 ${entry.cd}`;
        btn.append(cd);
      }

      btn.title = skill.desc;
      btn.addEventListener('click', () => input.startSkillMode(skill.id));
      elSkillbar.append(btn);
    });
  }

  function renderButtons(b) {
    const t = store.getTransient();
    const locked = input.isLocked();
    const sel = b.units.find((u) => u.id === t.selectedUnitId && u.alive);

    btnEndTurn.disabled = locked || t.battlePhase !== BATTLE_PHASE.PLAYER_INPUT;
    btnUndo.disabled = locked || !t.undoMove;
    btnAttack.disabled = locked || !sel;
    btnThreat.setAttribute('aria-pressed', String(store.get().settings.showThreat));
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
  btnPause.addEventListener('click', () => hooks.onPause?.());
  btnThreat.addEventListener('click', () => hooks.onToggleSetting?.('showThreat'));
  $('confirm-yes').addEventListener('click', () => input.confirm());
  $('confirm-no').addEventListener('click', () => input.cancel());

  // 状态变化后刷新（低频事件；按钮状态在 input.refresh 里也会刷新）
  store.on('state:changed', () => {
    if (!hud.hidden) refresh();
  });

  return { refresh, setConfirm };
}
