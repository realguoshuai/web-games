/**
 * 极简事件总线（发布 / 订阅）。
 *
 * 为什么需要它：
 *  - 逻辑层结算完只管"发事件"，不关心谁在听（渲染、HUD、日志、音效、存档）；
 *  - UI 层只订阅，不反向调用逻辑层，避免双向依赖；
 *  - 不依赖 DOM，可在 Node 里无头自测。
 *
 * 特性：
 *  - on() 返回取消订阅函数，调用即 off；
 *  - emit() 期间允许订阅者在回调里 off/on（遍历的是快照，不会死循环或漏发）；
 *  - 回调抛错不会中断其它订阅者（错误收集后统一抛出，便于定位）。
 */

export function createBus() {
  /** @type {Map<string, Set<Function>>} 事件名 → 订阅者集合 */
  const handlers = new Map();
  /** @type {Array<{event:string, error:unknown}>} 最近一次 emit 中捕获的错误 */
  let lastErrors = [];

  function on(event, handler) {
    if (typeof handler !== 'function') {
      throw new TypeError(`bus.on("${event}"): handler 必须是函数`);
    }
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => off(event, handler);
  }

  /** 只触发一次，触发后自动取消订阅 */
  function once(event, handler) {
    const wrapped = (payload) => {
      off(event, wrapped);
      handler(payload);
    };
    return on(event, wrapped);
  }

  function off(event, handler) {
    const set = handlers.get(event);
    if (!set) return false;
    const removed = set.delete(handler);
    if (set.size === 0) handlers.delete(event);
    return removed;
  }

  /**
   * 触发事件。
   * @returns {number} 实际被调用的订阅者数量
   */
  function emit(event, payload) {
    const set = handlers.get(event);
    if (!set || set.size === 0) return 0;
    // 拷贝一份：回调里可能增删订阅，直接遍历原 Set 会行为不定
    const snapshot = Array.from(set);
    let called = 0;
    lastErrors = [];
    for (const handler of snapshot) {
      try {
        handler(payload);
        called++;
      } catch (error) {
        lastErrors.push({ event, error });
      }
    }
    if (lastErrors.length > 0) {
      // 不吞错：把第一个错误抛出去，但保证其它订阅者都已执行完
      const first = lastErrors[0];
      const err = new Error(`事件 "${event}" 的订阅者抛出异常: ${first.error?.message ?? first.error}`);
      err.cause = first.error;
      err.errors = lastErrors;
      throw err;
    }
    return called;
  }

  /** 查询某个事件当前的订阅者数量（调试 / 自测用） */
  function count(event) {
    return handlers.get(event)?.size ?? 0;
  }

  /** 清空全部订阅（主要用于测试隔离） */
  function clear() {
    handlers.clear();
    lastErrors = [];
  }

  return { on, once, off, emit, count, clear };
}
