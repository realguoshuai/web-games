/**
 * 引导入口：装配核心基础设施与 UI，启动应用级状态机。
 *
 * 批次进度：
 *  - B1 骨架 + 核心（事件 / 随机 / 状态机 / 状态仓库）+ 标题与设置
 *  - B2 世界与几何（地图生成 / 寻路 / 视线 / 掩体 / 视野）
 *  - B3 战斗结算（武器 / 单位 / 命中 / 技能 / 回合 / 层推进 / 指令引擎）
 *  - B4 渲染与交互（renderer / effects / input / hud / panels / log / debug）
 *  - B5 敌人 AI / 存档与坏档兜底 / Web Audio 合成音效 ← 当前
 */

import { APP_PHASE, RUN_STATUS, SCHEMA_VERSION } from './config.js';
import { createStore } from './core/store.js';
import { createFsm, PREVIOUS } from './core/fsm.js';
import { createRng } from './core/rng.js';
import { saveGame, loadGame, hasSave, isResumableState } from './core/save.js';
import { createAudio } from './core/audio.js';
import { createEngine } from './game/commands.js';
import { runEnemyTurn } from './game/ai/ai.js';
import { createRenderer } from './ui/renderer.js';
import { createEffects } from './ui/effects.js';
import { createInput } from './ui/input.js';
import { createHud } from './ui/hud.js';
import { createPanels } from './ui/panels.js';
import { createLog } from './ui/log.js';
import { createDebug } from './ui/debug.js';
import { createMenus } from './ui/menus.js';

/** 版本标识（显示在标题界面） */
const BUILD = 'B5';

/** 功能接入开关 */
const FEATURES = Object.freeze({
  battle: true,
  ai: true,
  save: true,
  audio: true,
});

function boot() {
  const appEl = document.getElementById('app');
  const canvas = document.getElementById('stage');
  const store = createStore();
  const rng = createRng(Date.now());
  const audio = createAudio({ store });

  /* ---------------- 引擎与 UI ---------------- */

  const engine = createEngine({
    store,
    enemyRunner: FEATURES.ai ? runEnemyTurn : null,
  });
  const renderer = createRenderer(canvas, { store, engine });
  const effects = createEffects({
    renderer,
    store,
    onSound: FEATURES.audio ? (name) => audio.play(name) : null,
  });
  const panels = createPanels({ store });
  const log = createLog({ store });
  const debug = createDebug({ store, engine, renderer });

  /** 应用级状态机上下文 */
  const ctx = { store, rng, engine, audio, menus: null, features: FEATURES };

  /** 延迟赋值：input / hud 在 fsm 之后创建（它们互相引用） */
  let input = null;
  let hud = null;

  /* ---------------- 自动存档（仅在稳定点写） ---------------- */

  /** 只在动画锁关闭且已越过启动阶段时落盘，避免写入中间态 */
  function persistSafe() {
    if (!FEATURES.save) return;
    if (fsm.is(APP_PHASE.BOOT)) return;
    if (store.getTransient().animLock) return;
    saveGame(store.snapshot());
  }

  /** 清空当前对局进度，同时保留玩家设置并落盘 */
  function resetRunKeepSettings(reason) {
    const keepSettings = { ...store.get().settings };
    effects.reset();
    store.reset(reason);
    store.mutate((s) => {
      Object.assign(s.settings, keepSettings);
    }, 'restoreSettings');
    if (FEATURES.save) saveGame(store.snapshot());
  }

  /* ---------------- 状态机定义 ---------------- */

  const fsm = createFsm(
    {
      [APP_PHASE.BOOT]: {
        to: { ready: APP_PHASE.TITLE },
        onEnter: () => {
          ctx.menus.setVersion(`schema v${SCHEMA_VERSION} · build ${BUILD}`);
          if (FEATURES.save) {
            const loaded = loadGame();
            if (loaded.status === 'ok') {
              // 启动时先恢复玩家设置（音量/倍速/网格等），战局本身等点「继续游戏」时恢复
              store.mutate((s) => {
                Object.assign(s.settings, loaded.state.settings);
              }, 'bootSettings');
              ctx.menus.setTitleNotice('');
            } else if (loaded.status === 'corrupt') {
              ctx.menus.setTitleNotice(
                `存档损坏，原文已备份至 ${loaded.backupKey}，请开始新游戏。`,
              );
            } else {
              ctx.menus.setTitleNotice('');
            }
          }
          fsm.send('ready');
        },
      },

      [APP_PHASE.TITLE]: {
        to: {
          newRun: APP_PHASE.BATTLE,
          continueRun: APP_PHASE.BATTLE,
          continueReward: APP_PHASE.REWARD,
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
          openTutorial: 'tutorial',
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
          persistSafe();
          const choices = engine.rewardChoices();
          if (choices.length === 0) {
            fsm.send('gameOver');
            return;
          }
          ctx.menus.showReward(
            choices,
            (choice) => {
              audio.play('ui');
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
          const victory = s.run.status === RUN_STATUS.VICTORY;
          audio.play(victory ? 'victory' : 'defeat');
          ctx.menus.showGameOver({
            victory,
            floor: s.run.floor,
            stats: s.run.stats,
          });
          // 结算后写回非进行中状态（清掉可续档对局，但保留玩家设置）
          persistSafe();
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
      hasSave: () => FEATURES.save && hasSave(),
      // 是否有一局在进行中（暂停/设置界面里也应为 true，才能显示"放弃本局"）
      isInRun: () => {
        const s = store.get();
        return (
          s.battle !== null &&
          (s.run.status === RUN_STATUS.IN_BATTLE || s.run.status === RUN_STATUS.REWARD)
        );
      },

      newRun: () => {
        audio.unlock();
        audio.play('ui');
        // 保留当前玩家设置后再开新局
        const keepSettings = { ...store.get().settings };
        const events = engine.startRun({ seed: window.__gztSeed ?? Date.now() });
        store.mutate((s) => {
          Object.assign(s.settings, keepSettings);
        }, 'keepSettings');
        menus.setTitleNotice('');
        fsm.send('newRun');
        playEvents(events, { clearLog: true });
      },

      continueRun: () => {
        audio.unlock();
        audio.play('ui');
        if (!FEATURES.save) return;
        const loaded = loadGame();
        if (loaded.status === 'corrupt') {
          menus.setTitleNotice(
            `存档损坏，原文已备份至 ${loaded.backupKey}，请开始新游戏。`,
          );
          menus.show('title');
          return;
        }
        if (loaded.status !== 'ok' || !isResumableState(loaded.state)) {
          menus.toast('没有可继续的存档', 'info');
          menus.show('title');
          return;
        }
        store.replaceState(loaded.state);
        engine.resumeFromState();
        applySettingsToDom();
        renderer.invalidateTerrain();
        log.clear();

        if (loaded.state.run.status === RUN_STATUS.REWARD) {
          fsm.send('continueReward');
        } else {
          log.add(
            `—— 续档：第 ${loaded.state.run.floor} 层 · 回合 ${loaded.state.battle.turn} ——`,
            'sys',
          );
          fsm.send('continueRun');
        }
      },

      openSettings: () => {
        audio.play('ui');
        fsm.send('openSettings');
      },
      closeSettings: () => {
        audio.play('ui');
        fsm.send('back');
      },
      openTutorial: () => {
        audio.play('ui');
        fsm.send('openTutorial');
      },
      closeTutorial: () => {
        audio.play('ui');
        fsm.send('close');
      },
      abandonRun: () => {
        audio.play('ui');
        resetRunKeepSettings('abandon');
        fsm.send('toTitle');
      },
      toTitle: () => {
        audio.play('ui');
        resetRunKeepSettings('toTitle');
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
      hasShootableTarget: () => input.hasShootableTarget(),
      isLocked: () => input.isLocked(),
    },
    hooks: {
      onHelp: () => {
        audio.play('ui');
        fsm.send('openTutorial');
      },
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
      onHelp: () => {
        audio.play('ui');
        fsm.send('openTutorial');
      },
      onPause: () => fsm.send('openSettings'),
      onToggleSetting: (key) => toggleSetting(key),
      onOutcome: (result) => handleOutcome(result),
      onSettled: () => {
        hud.refresh();
        persistSafe();
      },
    },
  });

  /* ---------------- 事件播放与胜负 ---------------- */

  /** 播放一批事件：锁输入 → 播动画 → 解锁 → 刷新 → 自动存档 */
  function playEvents(events, { clearLog = false } = {}) {
    if (clearLog) log.clear();
    log.push(events);
    store.setTransient({ animLock: true }, 'anim');
    effects.play(events, {
      onDone: () => {
        store.setTransient({ animLock: false }, 'anim');
        hud.refresh();
        input.refresh();
        persistSafe();
        checkOutcomeAfterPlay();
      },
    });
    hud.refresh();
    input.refresh();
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

  /* ---------------- 设置 → DOM & 存档 ---------------- */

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
    if (reason === 'settings' || reason === 'replace' || reason === 'reset' || reason === 'bootSettings') {
      applySettingsToDom();
      renderer.invalidateTerrain();
      input.refresh();
      if (reason === 'settings') persistSafe();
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

  /* ---------------- 音频手势解锁 & 切后台自动存档 ---------------- */

  window.addEventListener('pointerdown', () => audio.unlock(), { once: true });
  window.addEventListener('keydown', () => audio.unlock(), { once: true });
  window.addEventListener('beforeunload', () => persistSafe());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persistSafe();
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

  debug.start();
  fsm.start();

  // 调试入口：控制台里可通过 __gzt 查看状态、事件与状态机
  window.__gzt = { store, fsm, rng, engine, audio, renderer, effects, input, hud, menus, log, debug, FEATURES };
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
