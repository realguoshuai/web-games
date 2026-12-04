/**
 * 可复现伪随机数（mulberry32）。
 *
 * 为什么不用 Math.random：
 *  - 种子入档 → 同一个存档读回来，后续随机结果一致（可复盘、可复现 bug）；
 *  - 自测里可以固定种子，让"命中率 72% 到底中不中"这类用例变成确定性断言；
 *  - 状态只有两个整数（seed / s），天然可 JSON 序列化。
 *
 * 算法要点（mulberry32）：
 *   s += 0x6D2B79F5
 *   t = s
 *   t = (t ^ (t >>> 15)) * (t | 1)
 *   t ^= t + (t ^ (t >>> 7)) * (t | 61)
 *   return ((t ^ (t >>> 14)) >>> 0) / 2^32
 * 全部用 Math.imul / >>> 0 做 32 位无符号运算，避免 JS 浮点精度把位运算搞坏。
 */

/** 把任意输入规整成 32 位无符号整数（字符串走 FNV-1a 哈希） */
export function normalizeSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return seed >>> 0;
  }
  const str = String(seed ?? Date.now());
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * @param {number|string} [seed] 省略则用当前时间
 * @returns {{
 *   next: () => number,          // [0,1)
 *   int: (n:number) => number,   // [0,n) 整数
 *   range: (min:number, max:number) => number, // [min,max] 闭区间整数
 *   chance: (percent:number) => boolean,      // 百分率判定
 *   pick: <T>(arr:T[]) => T,
 *   shuffle: <T>(arr:T[]) => T[],             // 返回新数组，不改原数组
 *   getState: () => {seed:number, s:number},
 *   setState: (st:{seed:number, s:number}) => void,
 *   fork: (label:string) => ReturnType<typeof createRng>,
 * }}
 */
export function createRng(seed) {
  const state = { seed: 0, s: 0 };
  setState({ seed: normalizeSeed(seed), s: normalizeSeed(seed) });

  /** [0, 1) 均匀分布 */
  function next() {
    state.s = (state.s + 0x6d2b79f5) >>> 0;
    let t = state.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [0, n) 整数；n <= 0 返回 0（防御性，避免调用方算错导致死循环） */
  function int(n) {
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.floor(next() * n);
  }

  /** [min, max] 闭区间整数；max < min 时交换，保证不返回 undefined */
  function range(min, max) {
    let lo = Math.ceil(Math.min(min, max));
    let hi = Math.floor(Math.max(min, max));
    if (hi < lo) return lo;
    return lo + int(hi - lo + 1);
  }

  /** 百分率判定：percent >= 100 必中，<= 0 必不中 */
  function chance(percent) {
    if (percent >= 100) return true;
    if (percent <= 0) return false;
    return int(100) < percent;
  }

  /** 从数组里等概率取一个；空数组抛错（属于调用方 bug，早暴露好过静默） */
  function pick(arr) {
    if (!Array.isArray(arr) || arr.length === 0) {
      throw new Error('rng.pick: 数组为空');
    }
    return arr[int(arr.length)];
  }

  /** Fisher–Yates 洗牌，返回新数组（不改原数组，避免污染存档数据） */
  function shuffle(arr) {
    const out = Array.from(arr);
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function getState() {
    return { seed: state.seed, s: state.s };
  }

  function setState(st) {
    state.seed = normalizeSeed(st?.seed ?? 0);
    state.s = normalizeSeed(st?.s ?? state.seed);
  }

  /**
   * 派生一个独立子序列。
   * 用途：关卡生成 / AI 决策 / 命中判定各用一条流，
   * 这样"多摇一次 AI 的骰子"不会改变地图或战斗结果的随机序列（便于复现）。
   */
  function fork(label) {
    const mixed = normalizeSeed(`${state.seed}:${label}:${state.s}`);
    return createRng(mixed);
  }

  return { next, int, range, chance, pick, shuffle, getState, setState, fork };
}
