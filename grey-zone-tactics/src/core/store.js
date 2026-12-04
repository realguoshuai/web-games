/**
 * 状态仓库：GameState 的唯一持有者。
 *
 * 硬约束（整个项目都靠它维持秩序）：
 *  1. 只有这里能持有可变状态；其它模块通过 get() 读取，约定"只读不改"；
 *  2. 任何修改必须走 mutate(fn, reason)，改完统一广播 'state:changed'；
 *  3. GameState 必须是纯 JSON 数据（无函数、无类实例、无循环引用）→ 存档 = JSON.stringify；
 *  4. 派生/临时数据（视野、可达范围、缓存版本号、输入子模式）放 transient，绝不进存档。
 *
 * 为什么不深度冻结 state：12x12 的战斗里每帧要读上百次属性，深度 freeze 有可观开销；
 * 靠"唯一写入口 + 自测断言"来保证不被乱改，比运行时冻结更实际。
 */

import { createBus } from './events.js';
import {
  SCHEMA_VERSION,
  DEFAULT_SETTINGS,
  DEFAULT_STATS,
  RUN_STATUS,
  OBJECTIVE,
  APP_PHASE,
  BATTLE_PHASE,
  INPUT_MODE,
} from '../config.js';

/** 创建一个全新的默认 GameState（也用作"存档损坏降级"的兜底） */
export function createDefaultState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      runId: '',
      createdAt: 0,
      savedAt: 0,
    },
    settings: { ...DEFAULT_SETTINGS },
    run: {
      floor: 1,
      objective: OBJECTIVE.ELIMINATE,
      upgrades: [],
      stats: { ...DEFAULT_STATS },
      status: RUN_STATUS.IDLE,
    },
    battle: null,
    rngState: { seed: 0, s: 0 },
  };
}

/** 临时（不进存档）状态的初始值 */
function createDefaultTransient() {
  return {
    /** 应用级阶段（与 App FSM 保持同步，便于 UI 一次读取） */
    appPhase: APP_PHASE.BOOT,
    /** 战斗级阶段 */
    battlePhase: BATTLE_PHASE.START,
    /** 玩家输入子模式 */
    inputMode: INPUT_MODE.IDLE,
    /** 当前选中的单位 id */
    selectedUnitId: null,
    /** 鼠标/触摸悬停的格子 */
    hoverCell: null,
    /** 正在瞄准的技能 id（TARGET_SKILL 模式下） */
    pendingSkillId: null,
    /** 输入锁：非 PLAYER_INPUT 阶段或动画回放中为 true */
    inputLocked: true,
    /** 最近一次已受理的指令序号（重复 seq 直接丢弃） */
    lastSeq: 0,
    /** 缓存版本号：地形变化 / 单位占位变化时自增，寻路与视线缓存据此失效 */
    tilesVersion: 0,
    occupancyVersion: 0,
    /** 视线版本号：烟雾等额外阻挡变化时自增 */
    losVersion: 0,
    /** 可撤销的移动快照（未攻击/未用技能前有效） */
    undoMove: null,
    /** 调试：最近一次 AI 决策详情 */
    lastAiDecision: null,
    /** 调试：性能计数 */
    perf: { pathCacheHits: 0, pathCacheMisses: 0, losCacheHits: 0, losCacheMisses: 0 },
  };
}

/**
 * @param {object} [initialState] 初始 GameState，缺省用 createDefaultState()
 */
export function createStore(initialState) {
  const bus = createBus();

  /** @type {object} 唯一的可变状态源 */
  let state = initialState ? structuredClone(initialState) : createDefaultState();
  /** @type {object} 临时状态（不存档） */
  let transient = createDefaultTransient();
  /** 状态修订号：每次变更 +1，用于调试与自测断言 */
  let revision = 0;

  /** 读取状态。约定：调用方只读不改（写操作一律走 mutate） */
  function get() {
    return state;
  }

  /** 读取临时状态（同样只读；临时状态用 setTransient 改） */
  function getTransient() {
    return transient;
  }

  /**
   * 唯一的状态修改入口。
   * @param {(s:object)=>void} mutator 直接修改传入的 state
   * @param {string} [reason] 变更原因（进事件，供日志/调试/存档策略使用）
   */
  function mutate(mutator, reason = 'mutate') {
    if (typeof mutator !== 'function') {
      throw new TypeError('store.mutate: mutator 必须是函数');
    }
    mutator(state);
    revision++;
    bus.emit('state:changed', { reason, revision });
    return state;
  }

  /** 修改临时状态（不进存档），同样会广播，便于 UI 刷新 */
  function setTransient(patch, reason = 'transient') {
    if (!patch || typeof patch !== 'object') {
      throw new TypeError('store.setTransient: patch 必须是对象');
    }
    Object.assign(transient, patch);
    revision++;
    bus.emit('state:changed', { reason, revision });
    return transient;
  }

  /**
   * 整体替换状态（读档 / 开新局用）。
   * @param {object} nextState 必须是合法 GameState（调用方负责校验）
   * @param {boolean} [keepTransient=false] 是否保留临时状态（读档时通常要清空）
   */
  function replaceState(nextState, keepTransient = false) {
    state = nextState;
    if (!keepTransient) transient = createDefaultTransient();
    revision++;
    bus.emit('state:changed', { reason: 'replace', revision });
    return state;
  }

  /** 重置为默认状态（回到标题界面时用） */
  function reset(reason = 'reset') {
    state = createDefaultState();
    transient = createDefaultTransient();
    revision++;
    bus.emit('state:changed', { reason, revision });
    return state;
  }

  /**
   * 缓存版本号自增：告诉寻路/视线缓存"地形或占位变了"。
   * @param {'tiles'|'occupancy'|'los'} kind
   */
  function bumpVersion(kind) {
    if (kind === 'tiles') transient.tilesVersion++;
    else if (kind === 'occupancy') transient.occupancyVersion++;
    else if (kind === 'los') transient.losVersion++;
    else throw new Error(`store.bumpVersion: 未知类型 "${kind}"`);
    bus.emit('cache:invalidated', { kind });
  }

  /** 深拷贝当前状态（自测 / 存档前比对用） */
  function snapshot() {
    return structuredClone(state);
  }

  /** 临时状态重置（进入新战斗、读档时调用） */
  function resetTransient() {
    transient = createDefaultTransient();
    revision++;
    bus.emit('state:changed', { reason: 'resetTransient', revision });
  }

  return {
    get,
    getTransient,
    mutate,
    setTransient,
    replaceState,
    reset,
    resetTransient,
    bumpVersion,
    snapshot,
    get revision() {
      return revision;
    },
    /* 事件总线直接暴露：UI 订阅 'state:changed' 等事件 */
    on: bus.on,
    once: bus.once,
    off: bus.off,
    emit: bus.emit,
    bus,
  };
}
