/**
 * 引导入口：装配核心基础设施与 UI，启动应用级状态机。
 *
 * 批次进度：
 *  - B1 骨架 + 核心（事件 / 随机 / 状态机 / 状态仓库）+ 标题与设置
 *  - B2 世界与几何（地图生成 / 寻路 / 视线 / 掩体 / 视野）
 *  - B3 战斗结算（武器 / 单位 / 命中 / 技能 / 回合 / 层推进 / 指令引擎）
 *  - B4 渲染与交互（renderer / effects / input / hud / panels / log / debug）← 当前
 *  - B5 敌人 AI / 存档 / 音效（未接入：见 FEATURES）
 *
 * 未接入的功能按钮保持禁用并给出说明，不写"假装能玩"的占位逻辑。
 */

import { APP_PHASE, RUN_STATUS, SCHEMA_VERSION } from './config.js';
import { createStore } from './core/store.js';
import { createFsm, PREVIOUS } from './core/fsm.js';
import { createRng } from './core/rng.js';
import { createEngine } from './game/commands.js';
import { createRenderer } from './ui/renderer.js';
import { createEffects } from './ui/effects.js';
import { createInput } from './ui/input.js';
import { createHud } from './ui/hud.js';
import { createPanels } from './ui/panels.js';
import { createLog } from './ui/log.js';
import { createDebug } from './ui/debug.js';
import { createMenus } from './ui/menus.js';

/** 版本标识（显示在标题界面） */
const BUILD = 'B4';

/**
 * 功能接入开关：每完成一个批次就打开对应开关。
 * 关闭时相关按钮保持禁用 / 给出说明，避免"点了没反应"或"假装能玩"。
 */
const FEATURES = Object.freeze({
  battle: true,   // B3/B4：关卡生成 + 指令结算 + 渲染
  ai: false,      // B5：敌人 AI（当前敌方回合不行动）
  save: false,    // B5：localStorage 存档
  audio: false,   // B5：Web Audio 合成音效
});

function boot() {
  const appEl = document.getElementById('app');
  const canvas = document.getElementById('stage');
  const store = createStore();
  const rng = createRng(Date.now());

  /* ---------------- 引擎与 UI ---------------- */

  const engine = createEngine({ store, enemyRunner: null });
  const renderer = createRenderer(canvas, { store, engine });
  const effects = createEffects({ renderer, store, onSound: null });
  const panels = createPanels({ store });
  const log = createLog({ store });
  const debug = createDebug({ store, engine, renderer });

  /** 应用级状态机上下文 */
  const ctx = { store, rng, engine, menus: null, features: FEATURES };

  /** 延迟赋值：input / hud 在 fsm 之后创建（它们互相引用） */
  let input = null;
  let hud = null;

  /* ---------------- 状态机定义 ---------------- */

  const fsm = createFsm(
    {
      [APP_PHASE.BOOT]: {
        to: { ready: APP_PHASE.TITLE },
        onEnter: () => {
          ctx.menus.setVersion(`schema v${SCHEMA_VERSION} · build ${BUILD}`);
          fsm.send('ready');
        },
      },

      [APP_PHASE.TITLE]: {
        to: {
          newRun: APP_PHASE.BATTLE,
          continueRun: APP_PHASE.BATTLE,
          openSettings: APP_PHASE.SETTINGS,
          openTutorial: 'tutorial',
        },
        onEnter: () => {
          effects.reset();
          ctx.menus.show('title');
          renderer.start();
          applySettingsToDom();
        },
      },

      [APP_PHASE.SETTINGS]: {
        // 从哪儿来就回哪儿去（标题或战斗暂停），由状态机内建的 @previous 负责
        to: { back: PREVIOUS, toTitle: APP_PHASE.TITLE },
        onEnter: () => {
          ctx.menus.show('settings');
        },
      },

      tutorial: {
        to: { close: PREVIOUS },
        onEnter: () => {
          ctx.menus.show('tutorial');
        },
      },

      [APP_PHASE.BATTLE]: {
        to: {
          openSettings: APP_PHASE.SETTINGS,
          cleared: APP_PHASE.REWARD,
          gameOver: APP_PHASE.GAMEOVER,
        },
        onEnter: () => {
          ctx.menus.hideAll();
          renderer.resize();
          hud?.refresh();
          input?.refresh();
        },
      },

      [APP_PHASE.REWARD]: {
        to: { picked: APP_PHASE.BATTLE, gameOver: APP_PHASE.GAMEOVER },
        onEnter: () => {
          const choices = engine.rewardChoices();
          if (choices.length === 0) {
            // 没有可选奖励（理论上不会发生）→ 直接结算
            fsm.send('gameOver');
            return;
          }
          ctx.menus.showReward(
            choices,
            (choice) => {
              const res = engine.chooseReward(choice.id);
              if (!res.ok) {
                ctx.menus.toastReason(res.reason, res.detail);
                return;
              }
              fsm.send('picked');
              playEvents(res.events, { clearLog: false });
            },
            `第 ${store.get().run.floor} 层已肃清 · 选择一项强化`,
          );
        },
      },

      [APP_PHASE.GAMEOVER]: {
        to: { newRun: APP_PHASE.BATTLE, toTitle: APP_PHASE.TITLE },
        onEnter: () => {
          const s = store.get();
          ctx.menus.showGameOver({
            victory: s.run.status === RUN_STATUS.VICTORY,
            floor: s.run.floor,
            stats: s.run.stats,
          });
        },
      },
    },
    APP_PHASE.BOOT,
    ctx,
  );

  /* ---------------- 菜单与动作 ---------------- */

  const menus = createMenus({
    store,
    actions: {
      hasSave: () => FEATURES.save && false, // B5：改为真实探测
      // 是否有一局在进行中（暂停/设置界面里也应为 true，才能显示"放弃本局"）
      isInRun: () => {
        const s = store.get();
        return (
          s.battle !== null &&
          (s.run.status === RUN_STATUS.IN_BATTLE || s.run.status === RUN_STATUS.REWARD)
        );
      },

      newRun: () => {
        if (!FEATURES.battle) {
          menus.toast('战斗系统将在后续批次接入', 'info');
          return;
        }
        // 种子默认取当前时间；window.__gztSeed 可覆盖（调试 / 自动化测试用，便于复现同一局）
        const events = engine.startRun({ seed: window.__gztSeed ?? Date.now() });
        fsm.send('newRun');
        playEvents(events, { clearLog: true });
      },
      continueRun: () => {
        if (!FEATURES.save) {
          menus.toast('存档功能将在后续批次接入', 'info');
          return;
        }
        fsm.send('continueRun');
      },
      openSettings: () => fsm.send('openSettings'),
      closeSettings: () => fsm.send('back'),
      openTutorial: () => fsm.send('openTutorial'),
      closeTutorial: () => fsm.send('close'),
      abandonRun: () => {
        effects.reset();
        store.reset('abandon');
        fsm.send('toTitle');
      },
      toTitle: () => {
        effects.reset();
        store.reset('toTitle');
        fsm.send('toTitle');
      },
    },
  });
  ctx.menus = menus;

  /* ---------------- HUD 与输入 ---------------- */

  hud = createHud({
    store,
    input: {
      selectUnit: (id) => input.selectUnit(id),
      startAttackMode: () => input.startAttackMode(),
      startSkillMode: (id) => input.startSkillMode(id),
      endTurn: () => input.endTurn(),
      undo: () => input.undo(),
      confirm: () => input.confirm(),
      cancel: () => input.cancel(),
      isLocked: () => input.isLocked(),
    },
    hooks: {
      onPause: () => fsm.send('openSettings'),
      onToggleSetting: (key) => toggleSetting(key),
    },
  });

  input = createInput({
    store,
    engine,
    renderer,
    effects,
    ui: {
      toastReason: (reason, detail) => menus.toastReason(reason, detail),
      setConfirm: (text) => hud.setConfirm(text),
      refresh: () => hud.refresh(),
      log,
      panels,
    },
    hooks: {
      isMenuOpen: () => menus.isAnyOpen(),
      onEscapeInMenu: () => {
        if (fsm.is(APP_PHASE.SETTINGS)) fsm.send('back');
        else if (fsm.state === 'tutorial') fsm.send('close');
      },
      onPause: () => fsm.send('openSettings'),
      onToggleSetting: (key) => toggleSetting(key),
      onOutcome: (result) => handleOutcome(result),
      onSettled: () => hud.refresh(),
    },
  });

  /* ---------------- 事件播放与胜负 ---------------- */

  /** 播放一批事件：锁输入 → 播动画 → 解锁 → 刷新 */
  function playEvents(events, { clearLog = false } = {}) {
    if (clearLog) log.clear();
    log.push(events);
    store.setTransient({ animLock: true }, 'anim');
    effects.play(events, {
      onDone: () => {
        store.setTransient({ animLock: false }, 'anim');
        hud.refresh();
        input.refresh();
        checkOutcomeAfterPlay();
      },
    });
    hud.refresh();
    input.refresh();
    if (!FEATURES.ai) {
      menus.toast('敌方 AI 将在下一批次接入：本层敌人不会行动', 'info', 2600);
    }
  }

  /** 动画播完后统一检查胜负（覆盖"回合结束导致全灭"等在动画里产生的结果） */
  function checkOutcomeAfterPlay() {
    const b = store.get().battle;
    if (!b || !b.outcome) return;
    handleOutcome(b.outcome);
  }

  function handleOutcome(result) {
    if (!fsm.is(APP_PHASE.BATTLE)) return;
    if (result === 'win') {
      const s = store.get();
      if (s.run.status === RUN_STATUS.VICTORY) fsm.send('gameOver');
      else fsm.send('cleared');
    } else {
      fsm.send('gameOver');
    }
  }

  /* ---------------- 设置 → DOM ---------------- */

  function applySettingsToDom() {
    const s = store.get().settings;
    appEl.dataset.animSpeed = String(s.animSpeed);
    appEl.dataset.showGrid = String(s.showGrid);
    appEl.dataset.showCoords = String(s.showCoords);
    appEl.dataset.showDebug = String(s.showDebug);
    appEl.dataset.showThreat = String(s.showThreat);
    const debugEl = document.getElementById('debug');
    if (debugEl) debugEl.hidden = !s.showDebug || !store.get().battle;
  }

  function toggleSetting(key) {
    store.mutate((s) => {
      s.settings[key] = !s.settings[key];
    }, 'settings');
  }

  store.on('state:changed', ({ reason }) => {
    if (reason === 'settings' || reason === 'replace' || reason === 'reset') {
      applySettingsToDom();
      renderer.invalidateTerrain();
      input.refresh();
    }
  });

  /* ---------------- 状态机 → DOM ---------------- */

  fsm.onTransition(({ to }) => {
    appEl.dataset.phase = to;
    store.setTransient({ appPhase: to }, 'phase');
    if (to === APP_PHASE.TITLE) {
      document.getElementById('hud').hidden = true;
    }
  });

  /* ---------------- 全局错误兜底（避免白屏） ---------------- */

  window.addEventListener('error', (e) => {
    menus.fatal(e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    menus.fatal(e.reason);
  });

  /* ---------------- 启动 ---------------- */

  document.getElementById('btn-new').disabled = !FEATURES.battle;
  document.getElementById('btn-continue').disabled = !FEATURES.save;
  if (!FEATURES.save) {
    menus.setTitleNotice('当前版本：战斗可玩；存档与敌方 AI 将在下一批次接入。');
  }

  debug.start();
  fsm.start();

  // 调试入口：控制台里可通过 __gzt 查看状态、事件与状态机
  window.__gzt = { store, fsm, rng, engine, renderer, effects, input, hud, menus, log, debug, FEATURES };
}

try {
  boot();
} catch (error) {
  // 引导阶段就出错：把错误显示到页面上，而不是留一块白屏
  const fatalEl = document.getElementById('fatal');
  if (fatalEl) {
    fatalEl.textContent = `启动失败：\n${error?.stack ?? error}`;
    fatalEl.hidden = false;
  }
  throw error;
}
