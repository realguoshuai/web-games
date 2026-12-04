/**
 * 菜单层：标题 / 设置 / 玩法说明 / 升级三选一 / 胜负结算 / 轻提示。
 *
 * 职责边界：
 *  - 只做 DOM 渲染与事件绑定，不含任何游戏规则；
 *  - 对状态的修改一律通过 store.mutate（设置项）或回调（按钮动作）完成；
 *  - 菜单互斥显示：同一时刻只显示一个 section。
 */

import { CFG, REASON_TEXT } from '../config.js';

/** 玩法说明正文（纯静态内容） */
const TUTORIAL_HTML = `
<div class="prose">
  <h3>目标</h3>
  <p>每层任务二选一：<b>消灭所有敌人</b>，或<b>全员抵达撤离区</b>。胜利后三选一强化，进入下一层，敌人会变多变强。</p>

  <h3>回合与行动点</h3>
  <ul>
    <li>己方回合内可自由切换 3 名单位，每名单位每回合 6 点行动点（AP）。</li>
    <li>移动：正交 1 AP，斜向 1.5 AP，碎石格更贵。</li>
    <li>攻击与技能各有 AP 消耗；技能还有冷却回合。</li>
    <li>移动后只要还没攻击/用技能，可以<b>撤销</b>。</li>
  </ul>

  <h3>视线与掩体</h3>
  <ul>
    <li>远程攻击<b>必须有视线</b>：墙和重型货箱会挡住，高墙边缘可以探身射击。</li>
    <li>目标贴着掩体时更难打中：半掩体 −20%，全掩体 −40%。</li>
    <li>绕到侧面让掩体<b>失效</b>（侧袭）：不仅命中率不吃亏，暴击率还更高。</li>
    <li>鼠标悬停敌人即可看到命中率与掩体等级。</li>
  </ul>

  <h3>敌人</h3>
  <ul>
    <li>敌人会巡逻、警戒、追击、找掩体、集火残血，残血时撤退——不会无脑直线冲。</li>
    <li>红色半透明区域是敌人的<b>警戒范围</b>，走进去大概率挨打。</li>
  </ul>

  <h3>操作</h3>
  <ul>
    <li>桌面：左键选单位 / 点格子移动 / 点敌人攻击；右键或 <kbd>Esc</kbd> 取消。</li>
    <li>键盘：<kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> 选单位，<kbd>Tab</kbd> 轮换，<kbd>A</kbd> 攻击，<kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd> 技能，<kbd>Z</kbd> 撤销，<kbd>Space</kbd> 结束回合，<kbd>G</kbd> 网格，<kbd>D</kbd> 调试。</li>
    <li>手机：点选格子与目标，底部技能栏，攻击/技能需二次确认。</li>
  </ul>
</div>
`;

export function createMenus({ store, actions }) {
  const $ = (id) => document.getElementById(id);

  const overlay = $('overlay');
  const sections = {
    title: $('menu-title'),
    settings: $('menu-settings'),
    tutorial: $('menu-tutorial'),
    reward: $('menu-reward'),
    gameover: $('menu-gameover'),
  };
  const toastEl = $('toast');
  const fatalEl = $('fatal');

  /** 当前显示的菜单名；null 表示全部隐藏 */
  let currentMenu = null;
  let toastTimer = 0;

  /* ---------------- 基础显示控制 ---------------- */

  function show(name) {
    currentMenu = name;
    overlay.hidden = !name;
    for (const [key, el] of Object.entries(sections)) {
      el.hidden = key !== name;
    }
    if (name === 'settings') syncSettingsForm();
    if (name === 'title') syncTitle();
  }

  function hideAll() {
    show(null);
  }

  function isOpen(name) {
    return currentMenu === name;
  }

  /** 是否有任何菜单开着（输入层用它决定是否把按键交给菜单） */
  function isAnyOpen() {
    return currentMenu !== null;
  }

  /* ---------------- 标题界面 ---------------- */

  function syncTitle() {
    const hasSave = typeof actions.hasSave === 'function' ? actions.hasSave() : false;
    $('btn-continue').disabled = !hasSave;
    $('btn-quit').hidden = true;
  }

  /** 标题界面的提示条（如"存档损坏，已备份"） */
  function setTitleNotice(text) {
    const el = $('title-notice');
    el.hidden = !text;
    el.textContent = text ?? '';
  }

  function setVersion(text) {
    $('title-version').textContent = text;
  }

  /* ---------------- 设置 ---------------- */

  function syncSettingsForm() {
    const s = store.get().settings;
    for (const btn of $('set-anim').querySelectorAll('.segmented__btn')) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.speed) === s.animSpeed));
    }
    $('set-grid').checked = s.showGrid;
    $('set-coords').checked = s.showCoords;
    $('set-debug').checked = s.showDebug;
    $('set-threat').checked = s.showThreat;
    $('set-sound').checked = s.sound;
    $('set-volume').value = String(Math.round(s.volume * 100));
    // 战斗中打开设置时，才显示"放弃本局"
    $('btn-quit').hidden = !actions.isInRun?.();
  }

  /** 统一的设置写入口：改状态 + 广播（存档由订阅方负责） */
  function patchSettings(patch) {
    store.mutate((s) => {
      Object.assign(s.settings, patch);
    }, 'settings');
  }

  /* ---------------- 升级三选一 ---------------- */

  /**
   * @param {Array<{id:string,title:string,desc:string}>} choices
   * @param {(choice:object)=>void} onPick
   * @param {string} [subtitle]
   */
  function showReward(choices, onPick, subtitle) {
    $('reward-subtitle').textContent = subtitle ?? '选择一项强化';
    const box = $('reward-choices');
    box.textContent = '';
    for (const choice of choices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reward-card';
      btn.dataset.rewardId = choice.id;

      const title = document.createElement('span');
      title.className = 'reward-card__title';
      title.textContent = choice.title;

      const desc = document.createElement('span');
      desc.className = 'reward-card__desc';
      desc.textContent = choice.desc;

      btn.append(title, desc);
      btn.addEventListener('click', () => onPick(choice));
      box.append(btn);
    }
    show('reward');
  }

  /* ---------------- 胜负结算 ---------------- */

  /**
   * @param {{victory:boolean, floor:number, stats:object, subtitle?:string}} info
   */
  function showGameOver(info) {
    $('gameover-title').textContent = info.victory ? '行动成功' : '行动失败';
    $('gameover-subtitle').textContent =
      info.subtitle ?? (info.victory ? '你带队走出了灰区' : '全员阵亡，行动中止');

    const rows = [
      ['到达层数', `第 ${info.floor} 层`],
      ['击杀', String(info.stats.kills)],
      ['回合数', String(info.stats.turns)],
      ['射击 / 命中', `${info.stats.shots} / ${info.stats.hits}`],
      ['造成伤害', String(info.stats.damageDealt)],
      ['承受伤害', String(info.stats.damageTaken)],
    ];
    const grid = document.createElement('div');
    grid.className = 'stat-grid';
    for (const [k, v] of rows) {
      const kEl = document.createElement('span');
      kEl.className = 'stat-grid__k';
      kEl.textContent = k;
      const vEl = document.createElement('span');
      vEl.className = 'stat-grid__v';
      vEl.textContent = v;
      grid.append(kEl, vEl);
    }
    const box = $('gameover-stats');
    box.textContent = '';
    box.append(grid);
    show('gameover');
  }

  /* ---------------- 提示 / 致命错误 ---------------- */

  /** 轻提示：kind = 'info' | 'warn' | 'danger' */
  function toast(text, kind = 'info', ms = 1600) {
    if (!text) return;
    toastEl.textContent = text;
    toastEl.className = `toast toast--${kind}`;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, ms);
  }

  /** 指令被拒绝时的提示：优先用原因码映射文案 */
  function toastReason(reason, detail) {
    const text = REASON_TEXT[reason] ?? reason;
    toast(detail ? `${text}（${detail}）` : text, 'warn');
  }

  /** 致命错误：整屏提示，避免白屏 */
  function fatal(error) {
    const msg = error?.stack || error?.message || String(error);
    fatalEl.textContent = `发生未预期错误：\n${msg}\n\n可刷新页面重试；存档不会被自动清除。`;
    fatalEl.hidden = false;
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    $('btn-new').addEventListener('click', () => actions.newRun?.());
    $('btn-continue').addEventListener('click', () => actions.continueRun?.());
    $('btn-settings').addEventListener('click', () => actions.openSettings?.());
    $('btn-tutorial').addEventListener('click', () => actions.openTutorial?.());
    $('btn-tutorial-close').addEventListener('click', () => actions.closeTutorial?.());
    $('btn-settings-back').addEventListener('click', () => actions.closeSettings?.());
    $('btn-quit').addEventListener('click', () => actions.abandonRun?.());
    $('btn-again').addEventListener('click', () => actions.newRun?.());
    $('btn-to-title').addEventListener('click', () => actions.toTitle?.());

    // 动画速度分段按钮
    $('set-anim').addEventListener('click', (e) => {
      const btn = e.target.closest('.segmented__btn');
      if (!btn) return;
      const speed = Number(btn.dataset.speed);
      if (CFG.ANIM.SPEEDS.includes(speed)) {
        patchSettings({ animSpeed: speed });
        syncSettingsForm();
      }
    });

    // 开关类
    const toggles = [
      ['set-grid', 'showGrid'],
      ['set-coords', 'showCoords'],
      ['set-debug', 'showDebug'],
      ['set-threat', 'showThreat'],
      ['set-sound', 'sound'],
    ];
    for (const [id, key] of toggles) {
      $(id).addEventListener('change', (e) => {
        patchSettings({ [key]: e.target.checked });
      });
    }

    $('set-volume').addEventListener('input', (e) => {
      patchSettings({ volume: Number(e.target.value) / 100 });
    });

    // 设置变更后同步表单（例如从别处改了设置再打开）
    store.on('state:changed', ({ reason }) => {
      if (reason === 'settings' && currentMenu === 'settings') syncSettingsForm();
    });

    $('tutorial-body').innerHTML = TUTORIAL_HTML;
  }

  bind();

  return {
    show,
    hideAll,
    isOpen,
    isAnyOpen,
    setTitleNotice,
    setVersion,
    syncSettingsForm,
    showReward,
    showGameOver,
    toast,
    toastReason,
    fatal,
  };
}
