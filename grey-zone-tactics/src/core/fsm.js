/**
 * 通用有限状态机（FSM）。
 *
 * 设计目标：
 *  - 用"转移表"把合法转移写死，非法转移一律拒绝且不抛异常（UI 误操作不该崩游戏）；
 *  - 支持 onEnter / onExit / onUpdate 钩子，状态相关的副作用都收拢在状态定义里；
 *  - 不依赖 DOM，Node 可测。
 *
 * 状态定义格式：
 *   {
 *     myState: {
 *       to: { eventName: 'targetState' | '@previous' | (ctx, payload) => 'targetState' },
 *       onEnter: (ctx, { from, payload }) => {},
 *       onExit:  (ctx, { to, payload }) => {},
 *       onUpdate:(ctx, dt) => {},      // 由外部每帧/每 tick 调用 fsm.update(dt)
 *     }
 *   }
 *
 * 转移目标支持三种写法：
 *  - 字符串：固定目标状态；
 *  - '@previous'：回到上一个状态（暂停/设置/教程这类"从哪儿来回哪儿去"的场景），
 *    没有上一个状态时视为非法转移；
 *  - 函数：按 ctx / payload 动态计算目标（算出的状态不存在则视为非法转移）。
 */

/** 特殊转移目标：回到上一个状态 */
export const PREVIOUS = '@previous';

/**
 * @param {Record<string, any>} defs 状态定义表
 * @param {string} initial 初始状态名
 * @param {object} [ctx] 传给钩子的上下文对象（通常是 { store, bus, ... }）
 */
export function createFsm(defs, initial, ctx = {}) {
  if (!defs || typeof defs !== 'object') {
    throw new TypeError('createFsm: defs 必须是对象');
  }
  if (!Object.prototype.hasOwnProperty.call(defs, initial)) {
    throw new Error(`createFsm: 初始状态 "${initial}" 未定义`);
  }

  let current = initial;
  /** @type {string|null} 上一个状态（供 "back" 类动态转移使用） */
  let previous = null;
  /** @type {Array<{from:string,to:string,event:string}>} 转移历史（环形保留，避免无界增长） */
  const history = [];
  const HISTORY_LIMIT = 50;
  let entered = false;

  /** 订阅状态变化的监听器（与 bus 解耦，FSM 自己管） */
  const listeners = new Set();

  function is(state) {
    return current === state;
  }

  function can(event) {
    const def = defs[current];
    return Boolean(def?.to && Object.prototype.hasOwnProperty.call(def.to, event));
  }

  /** 触发一次转移；非法转移返回 false，不改变任何状态、不抛异常 */
  function send(event, payload) {
    const def = defs[current];
    if (!def?.to || !Object.prototype.hasOwnProperty.call(def.to, event)) {
      return false;
    }
    const rawTarget = def.to[event];
    let target;
    if (typeof rawTarget === 'function') {
      target = rawTarget(ctx, payload);
    } else if (rawTarget === PREVIOUS) {
      target = previous;
    } else {
      target = rawTarget;
    }
    if (!target || !Object.prototype.hasOwnProperty.call(defs, target)) {
      // 目标不合法（未定义 / 没有上一个状态 / 动态目标算错）→ 视为非法转移
      return false;
    }
    if (target === current) {
      // 自转移：只跑 onEnter，不改 previous（避免 "back" 逻辑被自环污染）
      defs[current].onEnter?.(ctx, { from: current, payload, event });
      return true;
    }

    const from = current;
    def.onExit?.(ctx, { to: target, payload, event });
    previous = from;
    current = target;
    history.push({ from, to: target, event });
    if (history.length > HISTORY_LIMIT) history.shift();

    defs[target].onEnter?.(ctx, { from, payload, event });

    for (const fn of listeners) {
      fn({ from, to: target, event, payload });
    }
    return true;
  }

  /** 每帧/每 tick 调用，转给当前状态的 onUpdate */
  function update(dt) {
    defs[current]?.onUpdate?.(ctx, dt);
  }

  /** 强制进入某状态（跳过转移表），仅用于初始化和测试 */
  function force(state, payload) {
    if (!Object.prototype.hasOwnProperty.call(defs, state)) {
      throw new Error(`fsm.force: 状态 "${state}" 未定义`);
    }
    const from = current;
    defs[from]?.onExit?.(ctx, { to: state, payload, event: '__force__' });
    previous = from;
    current = state;
    defs[state].onEnter?.(ctx, { from, payload, event: '__force__' });
    for (const fn of listeners) {
      fn({ from, to: state, event: '__force__', payload });
    }
    entered = true;
  }

  /**
   * 首次进入初始状态（触发初始状态的 onEnter）。
   * 与 force 的区别：只在启动时调用一次，且不产生"从 A 到 B"的转移记录。
   */
  function start(payload) {
    if (entered) return;
    entered = true;
    defs[current]?.onEnter?.(ctx, { from: null, payload, event: '__start__' });
    for (const fn of listeners) {
      fn({ from: null, to: current, event: '__start__', payload });
    }
  }

  function onTransition(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    get state() {
      return current;
    },
    get previous() {
      return previous;
    },
    get history() {
      return history.slice();
    },
    is,
    can,
    send,
    update,
    force,
    start,
    onTransition,
    /** 状态名列表（调试 / 自测用） */
    states: Object.keys(defs),
  };
}
