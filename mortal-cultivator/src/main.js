/**
 * 《凡人修仙录 · 实时版》总装入口（原生 ES Modules）。
 */

import { loadSave, writeSave } from './core/save.js';
import { createAudio } from './core/audio.js';
import { buyMetaUpgrade } from './game/progression.js';
import { createEngine } from './game/engine.js';
import { createRenderer } from './ui/renderer.js';
import { createHud } from './ui/hud.js';
import { createMenus } from './ui/menus.js';
import { createInput } from './ui/input.js';

function boot() {
  const canvas = document.getElementById('stage');
  const saveData = loadSave();
  const audio = createAudio(() => saveData.settings);
  const renderer = createRenderer(canvas);
  let viewport = renderer.resize();

  window.addEventListener('resize', () => {
    viewport = renderer.resize();
  });

  let menus = null;
  let hud = null;

  const engine = createEngine({
    saveData,
    callbacks: {
      onSound: (name, extra) => audio.play(name, extra),
      onBanner: ({ title, sub }) => hud?.showBanner(title, sub),
      onLevelUp: (payload) => menus?.showLevelUp(payload),
      onGameOver: (summary) => {
        writeSave(saveData);
        menus?.showGameOver(summary);
      },
    },
  });

  hud = createHud({
    hooks: {
      onToggleAuto: () => {
        saveData.settings.autoAttack = !saveData.settings.autoAttack;
        writeSave(saveData);
        audio.play('ui');
      },
      onToggleMute: () => {
        saveData.settings.sound = !saveData.settings.sound;
        writeSave(saveData);
        if (saveData.settings.sound) audio.play('ui');
      },
      onPause: () => {
        if (engine.state.phase === 'playing') {
          engine.togglePause();
          menus.show('pause');
          audio.play('ui');
        }
      },
    },
  });

  menus = createMenus({
    saveData,
    actions: {
      playUi: () => audio.play('ui'),
      startRun: (heroId) => {
        audio.unlock();
        audio.play('realm');
        viewport = renderer.resize();
        engine.startRun(heroId, viewport);
        menus.hide();
      },
      pickCard: (idx) => {
        if (engine.chooseCard(idx)) {
          if (engine.state.phase === 'playing') menus.hide();
        }
      },
      buyUpgrade: (id) => {
        const res = buyMetaUpgrade(saveData, id);
        if (res.ok) {
          writeSave(saveData);
          audio.play('levelup');
          return true;
        }
        return false;
      },
      patchSetting: (patch) => {
        Object.assign(saveData.settings, patch);
        writeSave(saveData);
      },
      resume: () => {
        audio.play('ui');
        if (engine.state.phase === 'paused') engine.togglePause();
        menus.hide();
      },
      toTitle: () => {
        audio.play('ui');
        engine.state.phase = 'title';
        menus.show('title');
      },
    },
  });

  const input = createInput({
    canvas,
    joyEl: document.getElementById('joystick'),
    joyKnob: document.getElementById('joy-knob'),
    btnDash: document.getElementById('btn-dash'),
    hooks: {
      onEscape: () => {
        if (engine.state.phase === 'playing') {
          engine.togglePause();
          menus.show('pause');
        } else if (engine.state.phase === 'paused' && menus.current === 'pause') {
          engine.togglePause();
          menus.hide();
        } else if (menus.current === 'settings' || menus.current === 'sanctuary') {
          if (engine.state.phase === 'paused') menus.show('pause');
          else menus.show('title');
        }
      },
      onPickCard: (idx) => {
        if (engine.state.phase === 'levelup' && engine.chooseCard(idx)) {
          if (engine.state.phase === 'playing') menus.hide();
        }
      },
    },
  });

  menus.show('title');

  // 挂一个只读调试入口便于自动化验收
  window.__mc = { engine, saveData, renderer, menus };

  let lastAt = performance.now();
  let fpsSmooth = 60;

  function loop(now) {
    const dt = (now - lastAt) / 1000;
    lastAt = now;
    if (dt > 0 && dt < 0.25) fpsSmooth = fpsSmooth * 0.9 + (1 / dt) * 0.1;

    if (engine.state.phase === 'playing') {
      engine.step(dt, input.sample(), viewport);
    }
    renderer.render(engine.state);
    hud.update(engine.state, saveData, fpsSmooth);
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

boot();
