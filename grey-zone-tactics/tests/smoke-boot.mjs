/**
 * 启动冒烟测试：用最小 DOM 桩把 src/main.js 真跑一遍，并驱动一局战斗。
 *
 *   node tests/smoke-boot.mjs
 *
 * 覆盖：
 *  - 引导不抛异常（不会白屏）；
 *  - 标题界面、设置界面可用；
 *  - 点「新游戏」能进入战斗：HUD 显示、单位生成、日志写入；
 *  - 通过输入层点选格子能移动单位（AP 扣减、位置变化），可撤销；
 *  - 结束回合后回到玩家回合；
 *  - 动画队列可跳过（skip），不卡住流程；
 *  - 暂停 / 放弃本局回到标题。
 *
 * 桩很薄：Canvas 2D 上下文用 Proxy 兜住所有方法，只验证"接线是否正确"，
 * 不验证浏览器里的像素结果（浏览器手测清单见 DESIGN.md §13.3）。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');

/* ---------------- 元素桩 ---------------- */

/** 假的 2D 上下文：任何方法调用都返回 undefined，属性赋值照常保存 */
function createFake2d() {
  return new Proxy(
    {},
    {
      get(target, key) {
        if (!(key in target)) target[key] = () => {};
        return target[key];
      },
      set(target, key, value) {
        target[key] = value;
        return true;
      },
    },
  );
}

function createElement(tag = 'div', props = {}) {
  const listeners = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    dataset: { ...(props.dataset ?? {}) },
    hidden: props.hidden ?? false,
    disabled: props.disabled ?? false,
    checked: props.checked ?? false,
    value: props.value ?? '',
    className: props.className ?? '',
    id: props.id ?? '',
    children: [],
    attributes: {},
    style: {},
    width: 0,
    height: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    /** 模拟一次事件；target 缺省为自身 */
    dispatch(type, event = {}) {
      const set = listeners.get(type);
      if (!set) return 0;
      const ev = { target: el, preventDefault() {}, stopPropagation() {}, ...event };
      let n = 0;
      for (const fn of [...set]) {
        fn(ev);
        n++;
      }
      return n;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    append(...nodes) {
      for (const n of nodes) this.children.push(n);
    },
    appendChild(node) {
      this.children.push(node);
      return node;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    closest(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null;
      if (cls && String(this.className).split(/\s+/).includes(cls)) return this;
      return null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 900, height: 640, right: 900, bottom: 640 };
    },
    getContext() {
      return createFake2d();
    },
  };

  // 真实 DOM 里设置 textContent / innerHTML 会清空子节点，桩必须一致
  let text = '';
  Object.defineProperty(el, 'textContent', {
    get: () => text,
    set: (v) => {
      text = String(v ?? '');
      el.children.length = 0;
    },
  });
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (v) => {
      html = String(v ?? '');
      el.children.length = 0;
    },
  });

  return el;
}

/* ---------------- 从 index.html 构建 DOM 桩 ---------------- */

const elements = new Map();

for (const m of html.matchAll(/<([a-zA-Z0-9]+)\b([^>]*)>/g)) {
  const [, tag, attrs] = m;
  const idMatch = attrs.match(/\bid="([^"]+)"/);
  if (!idMatch) continue;
  const id = idMatch[1];
  const props = { id };
  if (/\bhidden\b/.test(attrs)) props.hidden = true;
  const classMatch = attrs.match(/\bclass="([^"]+)"/);
  if (classMatch) props.className = classMatch[1];
  const speedMatch = attrs.match(/data-speed="(\d+)"/);
  if (speedMatch) props.dataset = { speed: speedMatch[1] };
  elements.set(id, createElement(tag, props));
}

// menus.js 对 #set-anim 做事件委托，需要三个速度按钮
const speedButtons = [...html.matchAll(/class="segmented__btn"\s+data-speed="(\d+)"/g)].map((m) =>
  createElement('button', { className: 'segmented__btn', dataset: { speed: m[1] } }),
);
elements.get('set-anim').querySelectorAll = (selector) => {
  assert.equal(selector, '.segmented__btn');
  return speedButtons;
};

// panels.js 用 querySelector('[data-slot="hit"]') 找预览槽位
const panelUnit = elements.get('panel-unit');
panelUnit.querySelector = (selector) => {
  const m = /data-slot="(\w+)"/.exec(selector);
  if (!m) return null;
  return panelUnit.children.find((c) => c.dataset?.slot === m[1]) ?? null;
};

const missingIds = [];
const documentStub = {
  getElementById(id) {
    const el = elements.get(id);
    if (!el) {
      missingIds.push(id);
      throw new Error(`getElementById("${id}") 在 index.html 中不存在`);
    }
    return el;
  },
  createElement: (tag) => createElement(tag),
  addEventListener() {},
  body: createElement('body'),
};

const windowListeners = new Map();
const windowStub = {
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(fn);
  },
  removeEventListener() {},
  devicePixelRatio: 1,
};

/* ---------------- rAF 桩（可手动推进） ---------------- */

let rafId = 0;
const rafQueue = new Map();
globalThis.requestAnimationFrame = (cb) => {
  const id = ++rafId;
  rafQueue.set(id, cb);
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  rafQueue.delete(id);
};
/** 推进 n 帧（时间戳递增，动画才能走完） */
let fakeNow = 1000;
function advanceFrames(n = 1, stepMs = 50) {
  for (let i = 0; i < n; i++) {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    fakeNow += stepMs;
    for (const [, cb] of entries) cb(fakeNow);
  }
}

globalThis.document = documentStub;
globalThis.window = windowStub;

// 内存版 localStorage 桩（覆盖自动存档 / 续档 / 坏档降级链路）
const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => {
    storageMap.set(k, String(v));
  },
  removeItem: (k) => {
    storageMap.delete(k);
  },
};

/* ---------------- 引导 ---------------- */

let failure = null;
try {
  await import('../src/main.js');
} catch (error) {
  failure = error;
}

assert.equal(failure, null, `引导失败：${failure?.stack ?? failure}`);
assert.deepEqual(missingIds, [], '不应出现找不到的 id');

const gzt = windowStub.__gzt;
assert.ok(gzt, 'window.__gzt 调试入口未挂载');

const { store, fsm, engine, effects, input } = gzt;
const appEl = elements.get('app');
const overlay = elements.get('overlay');
const titleMenu = elements.get('menu-title');
const settingsMenu = elements.get('menu-settings');

/* ---------------- 启动后进入标题界面 ---------------- */

assert.equal(fsm.state, 'title', '启动后应处于 TITLE 阶段');
assert.equal(appEl.dataset.phase, 'title');
assert.equal(overlay.hidden, false);
assert.equal(titleMenu.hidden, false);
assert.equal(settingsMenu.hidden, true);
assert.equal(elements.get('hud').hidden, true, 'HUD 在标题阶段应隐藏');
assert.equal(elements.get('btn-new').disabled, false, '战斗已接入，「新游戏」应可用');
assert.equal(elements.get('btn-continue').disabled, true, '初始无存档，「继续游戏」应禁用');

/* ---------------- 设置可真实生效 ---------------- */

elements.get('btn-settings').dispatch('click');
assert.equal(fsm.state, 'settings');
assert.equal(settingsMenu.hidden, false);

elements.get('set-anim').dispatch('click', { target: speedButtons[1] });
assert.equal(store.get().settings.animSpeed, 2);

const gridToggle = elements.get('set-grid');
gridToggle.checked = true;
gridToggle.dispatch('change');
assert.equal(store.get().settings.showGrid, true);
assert.equal(appEl.dataset.showGrid, 'true');

elements.get('btn-settings-back').dispatch('click');
assert.equal(fsm.state, 'title', '从标题进设置，返回应回到标题');

/* ---------------- 新游戏 → 进入战斗 ---------------- */

// 固定种子，保证冒烟测试可复现（main.js 支持 window.__gztSeed 覆盖）
windowStub.__gztSeed = 20261204;
elements.get('btn-new').dispatch('click');
assert.equal(fsm.state, 'battle', '点新游戏应进入战斗');
assert.equal(overlay.hidden, true, '战斗阶段应隐藏菜单层');
assert.equal(elements.get('hud').hidden, false, 'HUD 应显示');

const battle = store.get().battle;
assert.ok(battle, '应已生成战斗');
assert.ok(battle.w >= 8 && battle.w <= 12);
const players = battle.units.filter((u) => u.team === 'player');
const enemies = battle.units.filter((u) => u.team === 'enemy');
assert.equal(players.length, 3, '应有 3 名玩家单位');
assert.ok(enemies.length >= 3, '应有敌人');
assert.equal(store.get().run.floor, 1);
assert.equal(store.getTransient().battlePhase, 'playerInput');

// 棋盘几何布局断言：标题页先 resize 后进入战斗，棋盘必须重新算格子尺寸并居中，不得缩在左上角 (0,0)
const geo = gzt.renderer.geometry;
assert.ok(geo.originX > 20, `棋盘应水平居中，实际 originX=${geo.originX}（缩在左上角 bug）`);
assert.ok(geo.originY >= 50, `棋盘应避开顶栏，实际 originY=${geo.originY}`);
assert.ok(geo.cell > 40, `900x640 下 ${battle.w}x${battle.h} 棋盘格应放大利用空间，实际 cell=${geo.cell}`);

// 开场动画期间应锁输入
assert.equal(store.getTransient().animLock, true, '开场动画期间应锁输入');
effects.skip();
advanceFrames(2);
assert.equal(store.getTransient().animLock, false, '动画播完应解锁');
assert.equal(elements.get('btn-endturn').disabled, false, '动画播完后「结束回合」按钮必须立即解锁');
assert.ok(gzt.renderer.overlayInfo().reachSize > 0, '动画播完后选中单位的蓝色可达范围必须立即显示');

// HUD 内容
assert.equal(elements.get('hud-floor').textContent, '第 1 层');
assert.equal(elements.get('hud-turn').textContent, '回合 1');
assert.ok(elements.get('hud-objective').textContent.length > 0);
assert.equal(elements.get('roster').children.length, 3, '队伍卡片应为 3 张');
assert.ok(elements.get('skillbar').children.length >= 2, '技能栏应有技能按钮');
assert.ok(elements.get('log').children.length > 0, '日志应有内容');

/* ---------------- 通过输入层移动单位 ---------------- */

const selId = store.getTransient().selectedUnitId;
const sel = players.find((u) => u.id === selId);
assert.ok(sel, '开局应自动选中一名单位');

const reach = engine.getReach(sel.id);
assert.ok(reach.size > 1, '应有可移动的格子');

// 挑代价最大的可达格（但不超过 AP，且避开补给格 —— 拾取补给后按设计不可撤销）
let target = null;
let bestCost = -1;
for (const [cellIdx, node] of reach) {
  const cell = { x: cellIdx % battle.w, y: Math.floor(cellIdx / battle.w) };
  const isSupply = battle.supply.some((s) => !s.taken && s.x === cell.x && s.y === cell.y);
  if (isSupply) continue;
  if (node.cost > bestCost && node.cost <= sel.ap) {
    bestCost = node.cost;
    target = cell;
  }
}
assert.ok(target, '应找到目标格');

const apBefore = sel.ap;
const fromX = sel.x;
const fromY = sel.y;
input.onCellTap(target, { touch: false });
effects.skip();
advanceFrames(2);

const moved = store.get().battle.units.find((u) => u.id === sel.id);
assert.equal(moved.x, target.x, '单位应移动到目标格');
assert.equal(moved.y, target.y);
assert.equal(moved.ap, apBefore - bestCost, 'AP 应按路径代价扣减');
assert.equal(store.getTransient().animLock, false, '移动动画播完应解锁');

// 撤销
input.undo();
effects.skip();
advanceFrames(2);
const undone = store.get().battle.units.find((u) => u.id === sel.id);
assert.equal(undone.x, fromX, '撤销应回到原位');
assert.equal(undone.y, fromY);
assert.equal(undone.ap, apBefore, '撤销应恢复 AP');

/* ---------------- 结束回合（触发真实敌方 AI + 自动存档） ---------------- */

const turnBefore = store.get().battle.turn;
elements.get('btn-endturn').dispatch('click');
effects.skip();
advanceFrames(2);
assert.equal(store.get().battle.turn, turnBefore + 1, '回合数应 +1');
assert.equal(store.getTransient().battlePhase, 'playerInput');
assert.equal(store.getTransient().animLock, false);
assert.ok(store.getTransient().lastAiDecision, '敌方 AI 应真实执行并写入 lastAiDecision');
assert.ok(storageMap.has('gzt.save.v1'), '稳定点应已写入 localStorage 自动存档');
assert.equal(store.get().settings.animSpeed, 2, '开新局后先前设置的 2 倍速应保留');

/* ---------------- 读档续玩验证 ---------------- */

// 把当前状态模拟清成空后，经标题点「继续游戏」应恢复到第 2 回合
const turnSaved = store.get().battle.turn;
store.reset('simReload');
fsm.force('title');
assert.equal(elements.get('btn-continue').disabled, false, '存在自动存档时「继续游戏」应启用');
elements.get('btn-continue').dispatch('click');
assert.equal(fsm.state, 'battle', '点继续游戏应进入战斗');
assert.equal(store.get().battle.turn, turnSaved, '续档后回合数应与存档一致');
assert.equal(store.get().settings.animSpeed, 2, '续档后玩家设置应保持');

/* ---------------- 战斗内引导提示、攻击 AP 标注与帮助弹窗 ---------------- */

assert.equal(elements.get('hud-guide').hidden, false, '开局后应显示顶部动态操作提示条');
assert.ok(elements.get('hud-guide-text').textContent.length > 5, '动态操作提示条应有非空引导文案');
assert.ok(elements.get('btn-attack').textContent.includes('AP'), '攻击按钮应标注 AP 消耗');
elements.get('btn-help').dispatch('click');
assert.equal(fsm.state, 'tutorial', '战斗中点帮助应打开玩法说明与图例');
elements.get('btn-tutorial-close').dispatch('click');
assert.equal(fsm.state, 'battle', '关闭帮助应无损返回战斗');

/* ---------------- 暂停 / 返回 / 放弃 ---------------- */

elements.get('btn-pause').dispatch('click');
assert.equal(fsm.state, 'settings', '战斗中点暂停应进入设置');
assert.equal(elements.get('btn-quit').hidden, false, '战斗中应显示「放弃本局」');
elements.get('btn-settings-back').dispatch('click');
assert.equal(fsm.state, 'battle', '返回应回到战斗');

elements.get('btn-pause').dispatch('click');
elements.get('btn-quit').dispatch('click');
assert.equal(fsm.state, 'title');
assert.equal(store.get().battle, null, '放弃后应清空战斗');
assert.equal(elements.get('hud').hidden, true);
assert.equal(elements.get('btn-continue').disabled, true, '放弃后无进行中战局，「继续游戏」应禁用');
assert.equal(store.get().settings.animSpeed, 2, '放弃本局后仍应保留玩家设置');

/* ---------------- 坏档降级不白屏 ---------------- */

storageMap.set('gzt.save.v1', '{corrupt-json');
elements.get('btn-continue').disabled = false;
elements.get('btn-continue').dispatch('click');
assert.equal(fsm.state, 'title', '坏档续档应安全停留在标题页');
assert.equal(storageMap.get('gzt.save.corrupt'), '{corrupt-json', '坏档原文应备份至 gzt.save.corrupt');
assert.equal(storageMap.has('gzt.save.v1'), false, '主档应已清除');
assert.ok(elements.get('title-notice').textContent.includes('gzt.save.corrupt'), '标题提示条应提示坏档备份');

/* ---------------- 全局错误兜底 ---------------- */

assert.ok(windowListeners.has('error'), '应注册 error 兜底');
assert.ok(windowListeners.has('unhandledrejection'), '应注册 unhandledrejection 兜底');

// 调试面板用了 setInterval，不关掉的话 Node 进程不会退出
gzt.debug.stop();

console.log('✓ 启动冒烟测试通过：引导 → 标题 → 设置 → 新游戏 → 移动/撤销 → AI回合 → 自动存读档 → 放弃 → 坏档降级');
process.exit(0);
