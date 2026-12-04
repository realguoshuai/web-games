/**
 * 输入与交互状态机。
 *
 * 职责：
 *  1. 统一鼠标 / 触摸 / 键盘输入（Pointer Events，避免 touch+click 双触发）；
 *  2. 维护输入子模式（INPUT_MODE）：待命 / 选中单位 / 攻击瞄准 / 技能瞄准；
 *  3. 把玩家意图翻译成 Command，交给 engine.dispatch（唯一写入口）；
 *  4. 指令被拒时给出原因提示，绝不静默失败；
 *  5. 指令受理后锁输入 → 播放动画 → 解锁（防重复结算的第三道闸）。
 *
 * 移动端二次确认：触摸点选目标后先显示确认条（命中率 / AP 消耗），再点确认才执行；
 * 桌面端鼠标直接执行（悬停即可预览）。
 *
 * 本文件不直接改游戏状态，只发指令。
 */

import { INPUT_MODE, REASON, TEAM, BATTLE_PHASE, TILE, OBJECTIVE } from '../config.js';
import { idx } from '../game/grid.js';
import { getSkill } from '../game/skills.js';
import { getWeapon } from '../game/weapons.js';

/** 技能栏快捷键 */
const SKILL_KEYS = ['q', 'w', 'e'];

export function createInput({ store, engine, renderer, effects, ui, hooks = {} }) {
  let seq = 0;
  /** 触摸端待确认的操作：{ type, cmd, text, cell } */
  let pending = null;
  /** 鼠标悬停格 */
  let hover = null;
  /** 危险区缓存（按单位位置 + 版本号） */
  let threatCache = { key: '', value: null };

  const canvas = renderer.canvas ?? document.getElementById('stage');

  /* ---------------- 小工具 ---------------- */

  function battle() {
    return store.get().battle;
  }

  function transient() {
    return store.getTransient();
  }

  function selectedUnit() {
    const b = battle();
    const id = transient().selectedUnitId;
    if (!b || id == null) return null;
    const u = b.units.find((x) => x.id === id);
    return u && u.alive ? u : null;
  }

  function unitAtCell(cell) {
    const b = battle();
    if (!b || !cell) return null;
    return b.units.find((u) => u.alive && u.x === cell.x && u.y === cell.y) ?? null;
  }

  function locked() {
    const t = transient();
    return t.animLock || t.battlePhase !== BATTLE_PHASE.PLAYER_INPUT || effects.isBusy();
  }

  function nextSeq() {
    return ++seq;
  }

  /* ---------------- 指令发送 ---------------- */

  /**
   * 发送指令并处理结果：成功 → 播动画；失败 → 提示原因。
   * @returns {{ok:boolean, reason?:string}}
   */
  function send(cmd) {
    const res = engine.dispatch({ seq: nextSeq(), ...cmd });
    if (!res.ok) {
      ui.toastReason?.(res.reason, res.detail);
      refresh();
      return res;
    }

    ui.log?.push(res.events);
    hooks.onCommand?.(res);

    // 锁输入 → 播动画 → 解锁
    store.setTransient({ animLock: true }, 'anim');
    effects.play(res.events, {
      onDone: () => {
        store.setTransient({ animLock: false }, 'anim');
        afterSettled();
      },
    });
    return res;
  }

  /** 动画播完后的收尾：刷新覆盖层、通知外部（胜负、存档等） */
  function afterSettled() {
    pending = null;
    ui.setConfirm?.(null);
    const b = battle();
    if (b?.outcome) {
      setMode(INPUT_MODE.IDLE);
      hooks.onOutcome?.(b.outcome, b.outcomeReason);
      return;
    }
    // 选中单位阵亡 → 自动切到下一个还活着的
    const sel = selectedUnit();
    if (!sel) {
      const next = b?.units.find((u) => u.alive && u.team === TEAM.PLAYER);
      if (next) selectUnit(next.id, { silent: true });
      else setMode(INPUT_MODE.IDLE);
    }
    refresh();
    hooks.onSettled?.();
  }

  /* ---------------- 模式切换 ---------------- */

  function setMode(mode, { skillId = null } = {}) {
    store.setTransient({ inputMode: mode, pendingSkillId: skillId }, 'mode');
    pending = null;
    ui.setConfirm?.(null);
    refresh();
  }

  function selectUnit(unitId, { silent = false } = {}) {
    const b = battle();
    const u = b?.units.find((x) => x.id === unitId);
    if (!u || !u.alive || u.team !== TEAM.PLAYER) return false;
    if (!silent) {
      const res = engine.dispatch({ seq: nextSeq(), type: 'select', unitId });
      if (!res.ok) {
        ui.toastReason?.(res.reason, res.detail);
        return false;
      }
    } else {
      store.setTransient({ selectedUnitId: unitId }, 'select');
    }
    setMode(INPUT_MODE.UNIT_SELECTED);
    return true;
  }

  function cancel() {
    const t = transient();
    if (t.inputMode === INPUT_MODE.TARGET_SKILL || t.inputMode === INPUT_MODE.TARGET_ATTACK) {
      setMode(INPUT_MODE.UNIT_SELECTED);
      return true;
    }
    if (pending) {
      pending = null;
      ui.setConfirm?.(null);
      refresh();
      return true;
    }
    return false;
  }

  /* ---------------- 意图 ---------------- */

  function tryMove(cell, { confirm }) {
    const sel = selectedUnit();
    if (!sel) return;
    const pv = engine.previewMove(sel.id, cell);
    if (!pv.ok) {
      ui.toastReason?.(pv.reason, pv.need ? `需要 ${pv.need / 2} AP，现有 ${pv.have / 2} AP` : undefined);
      return;
    }
    const cmd = { type: 'move', unitId: sel.id, target: cell };
    if (confirm) {
      pending = { type: 'move', cmd, cell, text: `移动 ${pv.cost / 2} AP` };
      ui.setConfirm?.(pending.text);
      renderer.setOverlay({ path: pv.path });
      return;
    }
    send(cmd);
  }

  function tryAttack(target, { confirm }) {
    const sel = selectedUnit();
    if (!sel) return;
    const pv = engine.previewAttack(sel.id, target.id);
    if (!pv.ok) {
      ui.toastReason?.(pv.reason);
      ui.panels?.showHit?.(pv);
      return;
    }
    const cmd = { type: 'attack', unitId: sel.id, target: { unitId: target.id } };
    if (confirm) {
      pending = { type: 'attack', cmd, cell: { x: target.x, y: target.y }, text: `命中率 ${pv.chance}% · ${pv.apCost / 2} AP` };
      ui.setConfirm?.(pending.text);
      ui.panels?.showHit?.(pv);
      return;
    }
    send(cmd);
  }

  function trySkill(skillId, target, { confirm }) {
    const sel = selectedUnit();
    if (!sel) return;
    const skill = getSkill(skillId);
    const pv = engine.previewSkill(sel.id, skillId, target);
    if (!pv.ok) {
      ui.toastReason?.(pv.reason, pv.detail);
      return;
    }
    const cmd = { type: 'skill', unitId: sel.id, skillId, target };
    if (confirm && skill.target !== 'self') {
      pending = { type: 'skill', cmd, cell: target?.x !== undefined ? target : unitCellOf(target), text: `${skill.name} · ${skill.apCost / 2} AP` };
      ui.setConfirm?.(pending.text);
      renderer.setOverlay({ aoe: pv.cells ?? null });
      return;
    }
    send(cmd);
  }

  function unitCellOf(target) {
    if (!target || target.unitId == null) return null;
    const u = battle()?.units.find((x) => x.id === target.unitId);
    return u ? { x: u.x, y: u.y } : null;
  }

  /** 确认条：执行待确认的操作 */
  function confirm() {
    if (!pending) return false;
    const { cmd } = pending;
    pending = null;
    ui.setConfirm?.(null);
    send(cmd);
    return true;
  }

  function endTurn() {
    if (locked()) return;
    setMode(INPUT_MODE.UNIT_SELECTED);
    send({ type: 'endTurn' });
  }

  function undo() {
    if (locked()) return;
    send({ type: 'undo' });
  }

  /* ---------------- 点选处理 ---------------- */

  /**
   * @param {{x:number,y:number}} cell
   * @param {{touch?:boolean}} opts
   */
  function onCellTap(cell, { touch = false } = {}) {
    if (locked()) return;
    const b = battle();
    if (!b) return;

    const t = transient();
    const unit = unitAtCell(cell);
    const sel = selectedUnit();
    const confirm = touch; // 触摸端一律二次确认

    // 同一格二次点按 = 确认（触摸端）
    if (pending && pending.cell && pending.cell.x === cell.x && pending.cell.y === cell.y) {
      confirm();
      return;
    }

    if (t.inputMode === INPUT_MODE.TARGET_SKILL) {
      const skill = getSkill(t.pendingSkillId);
      if (skill.target === 'cell') {
        trySkill(skill.id, { x: cell.x, y: cell.y }, { confirm });
      } else if (skill.target === 'ally') {
        if (!unit || unit.team !== TEAM.PLAYER) {
          ui.toastReason?.(REASON.INVALID_TARGET, '需要点选一名友军');
          return;
        }
        trySkill(skill.id, { unitId: unit.id }, { confirm });
      } else if (skill.target === 'enemy') {
        if (!unit || unit.team !== TEAM.ENEMY) {
          ui.toastReason?.(REASON.INVALID_TARGET, '需要点选一名敌人');
          return;
        }
        trySkill(skill.id, { unitId: unit.id }, { confirm });
      }
      return;
    }

    if (t.inputMode === INPUT_MODE.TARGET_ATTACK) {
      if (unit && unit.team === TEAM.ENEMY) tryAttack(unit, { confirm });
      else ui.toastReason?.(REASON.INVALID_TARGET, '需要点选一名敌人');
      return;
    }

    // 默认模式：点己方单位 = 选中；点敌人 = 攻击；点空地 = 移动
    if (unit && unit.team === TEAM.PLAYER) {
      selectUnit(unit.id);
      return;
    }
    if (!sel) {
      if (unit) ui.toastReason?.(REASON.NOT_YOUR_TURN);
      return;
    }
    if (unit && unit.team === TEAM.ENEMY) {
      tryAttack(unit, { confirm });
      return;
    }
    tryMove(cell, { confirm });
  }

  function onHover(cell) {
    if (hover && cell && hover.x === cell.x && hover.y === cell.y) return;
    hover = cell;
    refreshHover();
  }

  /* ---------------- 覆盖层刷新 ---------------- */

  function threatKey(b) {
    const t = transient();
    return `${b.units.filter((u) => u.alive && u.team === TEAM.ENEMY).map((u) => `${u.id}:${u.x},${u.y}`).join('|')}#${t.tilesVersion}#${t.losVersion}`;
  }

  function computeThreat(b) {
    if (!store.get().settings.showThreat) return null;
    const key = threatKey(b);
    if (key === threatCache.key) return threatCache.value;
    // 只统计"已被发现"的敌人，避免泄露未探索区域的情报
    const value = engine.threatZones((u) => renderer.isEnemyKnown(u.id));
    threatCache = { key, value };
    return value;
  }

  function refresh() {
    const b = battle();
    if (!b) {
      renderer.setOverlay({ reach: null, path: null, targets: null, threat: null, aoe: null, hover: null });
      ui.panels?.showUnit?.(null);
      return;
    }

    let t = transient();
    const sel = selectedUnit();
    // 开局 / 续档 / 回合切换时已默认选中一名存活玩家，自动进入 UNIT_SELECTED 立即亮出可达范围与目标
    if (sel && t.inputMode === INPUT_MODE.IDLE && !locked()) {
      store.setTransient({ inputMode: INPUT_MODE.UNIT_SELECTED }, 'mode');
      t = transient();
    }

    let reach = null;
    let targets = null;
    let aoe = null;

    if (sel && t.inputMode === INPUT_MODE.UNIT_SELECTED && !locked()) {
      reach = engine.getReach(sel.id);
    }
    if (sel && (t.inputMode === INPUT_MODE.UNIT_SELECTED || t.inputMode === INPUT_MODE.TARGET_ATTACK) && !locked()) {
      targets = engine.listAttackTargets(sel.id).map((x) => ({
        unitId: x.unitId,
        ok: x.ok,
        chance: x.chance,
        cover: x.cover,
        flanked: x.flanked,
        reason: x.reason,
      }));
    }

    renderer.setOverlay({
      reach,
      targets,
      threat: computeThreat(b),
      aoe,
      hover,
      path: null,
    });

    refreshHover();
    ui.refresh?.();
  }

  /** 悬停地形描述（让玩家无需查表就能看懂沙袋/货箱/补给/迷雾） */
  function describeCell(b, cell) {
    if (!b || !cell) return null;
    const col = String.fromCharCode(65 + cell.x);
    const coord = `${col}${cell.y + 1}`;
    const visible = renderer.isVisible?.(cell.x, cell.y) ?? true;
    const explored = renderer.isExplored?.(cell.x, cell.y) ?? true;
    if (!explored) {
      return { coord, title: '视野盲区（迷雾）', desc: '尚未探索区域，派队员走近或绕开障碍即可照亮。' };
    }
    const smoke = b.smoke?.find((s) => s.x === cell.x && s.y === cell.y && s.turns > 0);
    if (smoke) {
      return { coord, title: `烟雾区（余 ${smoke.turns} 回合）`, desc: '阻挡视线，并为站立其中的单位提供半掩体（敌方命中 −20%）。' };
    }
    const supply = b.supply?.find((sp) => !sp.taken && sp.x === cell.x && sp.y === cell.y);
    if (supply) {
      return supply.kind === 'medkit'
        ? { coord, title: '医疗补给箱', desc: '队员移动踩上去即可立即回复 4 点生命。' }
        : { coord, title: '弹药补给箱', desc: '队员移动踩上去即可缩短全部技能冷却。' };
    }
    if (b.objective === OBJECTIVE.EXTRACT && b.extraction?.some((c) => c.x === cell.x && c.y === cell.y)) {
      return { coord, title: '撤离区', desc: '所有存活队员全部站入此区域即可直接通关本层。' };
    }
    const tile = b.tiles[idx(cell.x, cell.y, b.w)];
    if (tile === TILE.HALF_COVER) {
      return { coord, title: '沙袋（半掩体）', desc: '不可通行、不挡视线；贴边站立时来自对面的敌方命中 −20%，可被手雷炸毁。' };
    }
    if (tile === TILE.FULL_COVER) {
      return { coord, title: '重型货箱（全掩体）', desc: '不可通行且阻挡视线；贴边站立时敌方命中 −40%，站边角可探身射击。' };
    }
    if (tile === TILE.WALL) {
      return { coord, title: '高墙（全掩体）', desc: '不可通行且阻挡视线；贴边站立时敌方命中 −40%。' };
    }
    if (tile === TILE.RUBBLE) {
      return { coord, title: '碎石地面', desc: '可通行、不挡视线，但经过每格额外多消耗 0.5 AP。' };
    }
    return {
      coord,
      title: visible ? '开阔地面' : '已探索地面（当前无视线）',
      desc: visible ? '无掩体保护；直走 1 AP，斜走 1.5 AP。' : '超出当前视野，无法看到此格内的敌人动向。',
    };
  }

  /** 悬停相关的预览：路径 / 命中率 / 单位信息 / 地形说明 */
  function refreshHover() {
    const b = battle();
    if (!b) return;
    const t = transient();
    const sel = selectedUnit();

    renderer.setOverlay({ hover });

    if (!hover) {
      ui.panels?.showHit?.(null);
      ui.panels?.showMove?.(null);
      ui.panels?.showTerrain?.(null);
      ui.panels?.showUnit?.(sel);
      return;
    }

    const unit = unitAtCell(hover);
    ui.panels?.showUnit?.(unit ?? sel);

    if (unit && unit.team === TEAM.ENEMY && sel) {
      const pv = engine.previewAttack(sel.id, unit.id);
      ui.panels?.showHit?.(pv);
      ui.panels?.showMove?.(null);
      ui.panels?.showTerrain?.(null);
      renderer.setOverlay({ path: null });
      return;
    }

    ui.panels?.showHit?.(null);
    ui.panels?.showTerrain?.(unit ? null : describeCell(b, hover));

    if (sel && t.inputMode === INPUT_MODE.UNIT_SELECTED && !unit) {
      const pv = engine.previewMove(sel.id, hover);
      ui.panels?.showMove?.(pv);
      renderer.setOverlay({ path: pv.ok ? pv.path : null });
      return;
    }

    ui.panels?.showMove?.(null);
    if (!pending) renderer.setOverlay({ path: null });
  }

  /* ---------------- 技能 / 攻击模式入口（按钮与快捷键共用） ---------------- */

  function startAttackMode() {
    const sel = selectedUnit();
    if (!sel) {
      ui.toastReason?.(REASON.INVALID_TARGET, '先选中一名单位');
      return;
    }
    const weapon = getWeapon(sel.weaponId);
    if (sel.ap < weapon.apCost) {
      ui.toastReason?.(REASON.AP_NOT_ENOUGH, `需要 ${weapon.apCost / 2} AP`);
      return;
    }
    setMode(INPUT_MODE.TARGET_ATTACK);
  }

  function startSkillMode(skillId) {
    const sel = selectedUnit();
    if (!sel) {
      ui.toastReason?.(REASON.INVALID_TARGET, '先选中一名单位');
      return;
    }
    const entry = sel.skills.find((s) => s.id === skillId);
    if (!entry) {
      ui.toastReason?.(REASON.SKILL_NOT_OWNED);
      return;
    }
    const skill = getSkill(skillId);
    if (entry.cd > 0) {
      ui.toastReason?.(REASON.SKILL_ON_COOLDOWN, `剩余 ${entry.cd} 回合`);
      return;
    }
    if (sel.ap < skill.apCost) {
      ui.toastReason?.(REASON.AP_NOT_ENOUGH, `需要 ${skill.apCost / 2} AP`);
      return;
    }
    if (skill.target === 'self') {
      trySkill(skillId, null, { confirm: false });
      return;
    }
    setMode(INPUT_MODE.TARGET_SKILL, { skillId });
  }

  /* ---------------- 事件绑定 ---------------- */

  let lastPointerType = 'mouse';

  function bind() {
    canvas.addEventListener('pointerdown', (e) => {
      lastPointerType = e.pointerType || 'mouse';
      if (e.button === 2) {
        // 右键取消
        e.preventDefault();
        cancel();
        return;
      }
      if (e.button !== 0) return;
      const cell = renderer.clientToCell(e.clientX, e.clientY);
      if (!cell) return;
      onCellTap(cell, { touch: lastPointerType === 'touch' || lastPointerType === 'pen' });
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return; // 触摸没有悬停
      const cell = renderer.clientToCell(e.clientX, e.clientY);
      onHover(cell);
    });

    canvas.addEventListener('pointerleave', () => onHover(null));

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (hooks.isMenuOpen?.()) {
        if (e.key === 'Escape') hooks.onEscapeInMenu?.();
        return;
      }
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

      if (key === 'Escape') {
        if (!cancel()) hooks.onPause?.();
        return;
      }
      if (key === 's') {
        effects.skip();
        return;
      }
      if (key === 'g' || key === 'd') {
        hooks.onToggleSetting?.(key === 'g' ? 'showGrid' : 'showDebug');
        return;
      }
      if (key === 'h' || key === '?') {
        hooks.onHelp?.();
        return;
      }
      if (locked()) return;

      if (key === '1' || key === '2' || key === '3') {
        const b = battle();
        const players = b?.units.filter((u) => u.alive && u.team === TEAM.PLAYER) ?? [];
        const u = players[Number(key) - 1];
        if (u) selectUnit(u.id);
        return;
      }
      if (key === 'Tab') {
        e.preventDefault();
        cycleUnit();
        return;
      }
      if (key === 'a') {
        startAttackMode();
        return;
      }
      if (SKILL_KEYS.includes(key)) {
        const sel = selectedUnit();
        const entry = sel?.skills[SKILL_KEYS.indexOf(key)];
        if (entry) startSkillMode(entry.id);
        return;
      }
      if (key === ' ' || key === 'Enter') {
        e.preventDefault();
        endTurn();
        return;
      }
      if (key === 'z') {
        undo();
      }
    });
  }

  function cycleUnit() {
    const b = battle();
    const players = b?.units.filter((u) => u.alive && u.team === TEAM.PLAYER) ?? [];
    if (players.length === 0) return;
    const cur = transient().selectedUnitId;
    const i = players.findIndex((u) => u.id === cur);
    selectUnit(players[(i + 1) % players.length].id);
  }

  bind();

  return {
    refresh,
    selectUnit,
    setMode,
    cancel,
    confirm,
    endTurn,
    undo,
    startAttackMode,
    startSkillMode,
    cycleUnit,
    onCellTap,
    onHover,
    get pending() {
      return pending;
    },
    hasShootableTarget: () => {
      const sel = selectedUnit();
      if (!sel) return false;
      return engine.listAttackTargets(sel.id).some((x) => x.ok);
    },
    isLocked: locked,
    cellIndex: (cell) => (battle() ? idx(cell.x, cell.y, battle().w) : -1),
  };
}
