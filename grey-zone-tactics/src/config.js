/**
 * 全局常量与平衡数值的唯一来源。
 *
 * 约定：
 *  - 所有"魔法数字"必须落在这里（或各模块自己的数据表里），禁止散落在逻辑代码中；
 *  - 本文件不依赖 DOM，可被 Node 直接 import（自测前提）；
 *  - 导出对象一律 Object.freeze，避免运行期被意外改写。
 */

/** 存档结构版本号：字段含义发生不兼容变化时 +1，并在 core/save.js 里补迁移函数 */
export const SCHEMA_VERSION = 1;

/** localStorage 键名 */
export const SAVE_KEY = 'gzt.save.v1';
/** 存档损坏时，原文备份到这里（保留现场，便于排查/手动恢复） */
export const CORRUPT_KEY = 'gzt.save.corrupt';

/* ------------------------------------------------------------------ */
/* 地形                                                                */
/* ------------------------------------------------------------------ */

/** 地形枚举（BattleState.tiles 数组里存的就是这些数字） */
export const TILE = Object.freeze({
  FLOOR: 0,
  WALL: 1,        // 高墙 / 岩石：挡路 + 挡视线 + 提供全掩体
  HALF_COVER: 2,  // 沙袋 / 矮箱：挡路 + 不挡视线 + 提供半掩体
  FULL_COVER: 3,  // 重型货箱 / 水泥墩：挡路 + 挡视线 + 提供全掩体
  RUBBLE: 4,      // 碎石：可通行（代价更高）+ 不挡视线
});

/**
 * 地形属性表。
 *  - passable  ：单位能否进入该格
 *  - blocksLos ：是否阻挡视线（探身规则见 game/los.js）
 *  - cover     ：该格作为"掩体"时，给相邻单位提供的掩体等级
 */
export const TILE_INFO = Object.freeze({
  [TILE.FLOOR]:      Object.freeze({ name: 'floor',     passable: true,  blocksLos: false, cover: 'none' }),
  [TILE.WALL]:       Object.freeze({ name: 'wall',      passable: false, blocksLos: true,  cover: 'full' }),
  [TILE.HALF_COVER]: Object.freeze({ name: 'halfCover', passable: false, blocksLos: false, cover: 'half' }),
  [TILE.FULL_COVER]: Object.freeze({ name: 'fullCover', passable: false, blocksLos: true,  cover: 'full' }),
  [TILE.RUBBLE]:     Object.freeze({ name: 'rubble',    passable: true,  blocksLos: false, cover: 'none' }),
});

/** 掩体等级（字符串，便于直接进事件/日志/存档） */
export const COVER = Object.freeze({ NONE: 'none', HALF: 'half', FULL: 'full' });
/** 掩体等级大小比较用 */
export const COVER_RANK = Object.freeze({ none: 0, half: 1, full: 2 });

/* ------------------------------------------------------------------ */
/* 阵营 / 目标 / 状态枚举                                              */
/* ------------------------------------------------------------------ */

export const TEAM = Object.freeze({ PLAYER: 'player', ENEMY: 'enemy' });

export const OBJECTIVE = Object.freeze({ ELIMINATE: 'eliminate', EXTRACT: 'extract' });

/** 本局进度状态（GameState.run.status） */
export const RUN_STATUS = Object.freeze({
  IDLE: 'idle',           // 尚未开局
  IN_BATTLE: 'in_battle',
  REWARD: 'reward',       // 过关，等待三选一
  VICTORY: 'victory',     // 通关全部层
  DEFEAT: 'defeat',
});

/** 应用级状态机（core/fsm.js 驱动） */
export const APP_PHASE = Object.freeze({
  BOOT: 'boot',
  TITLE: 'title',
  SETTINGS: 'settings',
  BATTLE: 'battle',
  REWARD: 'reward',
  GAMEOVER: 'gameover',
});

/** 战斗级状态机：回合流转 */
export const BATTLE_PHASE = Object.freeze({
  START: 'battleStart',
  PLAYER_TURN_START: 'playerTurnStart',
  PLAYER_INPUT: 'playerInput',      // 唯一开放输入的阶段
  PLAYER_RESOLVE: 'playerResolve',  // 指令已结算，动画回放中
  ENEMY_TURN_START: 'enemyTurnStart',
  ENEMY_RESOLVE: 'enemyResolve',
  OUTCOME_CHECK: 'outcomeCheck',
  LEVEL_CLEAR: 'levelClear',
  DEFEAT: 'defeat',
});

/** 玩家输入子模式（UI 层，不进存档） */
export const INPUT_MODE = Object.freeze({
  IDLE: 'idle',
  UNIT_SELECTED: 'unitSelected',
  MOVE_PREVIEW: 'movePreview',
  TARGET_ATTACK: 'targetAttack',
  TARGET_SKILL: 'targetSkill',
});

/** 敌人 AI 状态（Unit.ai.state） */
export const AI_STATE = Object.freeze({
  PATROL: 'patrol',
  ALERT: 'alert',
  ENGAGE: 'engage',
  SEARCH: 'search',
  RETREAT: 'retreat',
});

/* ------------------------------------------------------------------ */
/* 指令被拒绝的原因码（UI 据此给出提示，绝不静默失败）                 */
/* ------------------------------------------------------------------ */

export const REASON = Object.freeze({
  INPUT_LOCKED: 'INPUT_LOCKED',
  SEQ_DUPLICATE: 'SEQ_DUPLICATE',
  WRONG_PHASE: 'WRONG_PHASE',
  UNIT_DEAD: 'UNIT_DEAD',
  NOT_YOUR_TURN: 'NOT_YOUR_TURN',
  AP_NOT_ENOUGH: 'AP_NOT_ENOUGH',
  NO_PATH: 'NO_PATH',
  SEARCH_BUDGET: 'SEARCH_BUDGET',
  CELL_OCCUPIED: 'CELL_OCCUPIED',
  OUT_OF_RANGE: 'OUT_OF_RANGE',
  NO_LOS: 'NO_LOS',
  SKILL_ON_COOLDOWN: 'SKILL_ON_COOLDOWN',
  SKILL_NOT_OWNED: 'SKILL_NOT_OWNED',
  INVALID_TARGET: 'INVALID_TARGET',
  NOTHING_TO_UNDO: 'NOTHING_TO_UNDO',
  GAME_OVER: 'GAME_OVER',
  BAD_COMMAND: 'BAD_COMMAND',
});

/** 原因码 → 面向玩家的中文提示（ui 层使用） */
export const REASON_TEXT = Object.freeze({
  [REASON.INPUT_LOCKED]: '正在结算，请稍候',
  [REASON.SEQ_DUPLICATE]: '重复操作已忽略',
  [REASON.WRONG_PHASE]: '当前不是你的回合',
  [REASON.UNIT_DEAD]: '该单位已阵亡',
  [REASON.NOT_YOUR_TURN]: '该单位现在不能行动',
  [REASON.AP_NOT_ENOUGH]: '行动点不足',
  [REASON.NO_PATH]: '无路可走',
  [REASON.SEARCH_BUDGET]: '寻路超出预算',
  [REASON.CELL_OCCUPIED]: '目标格已被占用',
  [REASON.OUT_OF_RANGE]: '超出射程',
  [REASON.NO_LOS]: '没有视线',
  [REASON.SKILL_ON_COOLDOWN]: '技能冷却中',
  [REASON.SKILL_NOT_OWNED]: '该单位没有此技能',
  [REASON.INVALID_TARGET]: '目标不合法',
  [REASON.NOTHING_TO_UNDO]: '没有可撤销的移动',
  [REASON.GAME_OVER]: '战斗已结束',
  [REASON.BAD_COMMAND]: '指令无效',
});

/* ------------------------------------------------------------------ */
/* 平衡数值                                                            */
/* ------------------------------------------------------------------ */

export const CFG = Object.freeze({
  /** 地图生成 */
  MAP: Object.freeze({
    MIN: 8,
    MAX: 12,
    EXTRACTION_CELLS_MIN: 1,
    EXTRACTION_CELLS_MAX: 3,
    SUPPLY_MIN: 1,
    SUPPLY_MAX: 2,
    /** 生成失败重试次数（保证连通性等硬约束） */
    GEN_RETRIES: 40,
  }),

  /**
   * 行动点：内部以"半格"为单位的整数存储。
   *  - 正交移动 2（= 1 AP），斜向 3（= 1.5 AP）
   *  - 选 1.5 而非 2：八方向更符合战术直觉，同时斜向仍略贵于"正交两格"，
   *    使 octile 启发式保持可采纳（见 game/pathfinding.js）
   *  - UI 显示时除以 2，可出现 x.5
   */
  AP: Object.freeze({
    ORTHO: 2,
    DIAG: 3,
    RUBBLE_EXTRA: 1,   // 碎石格额外代价
    PLAYER_MAX: 12,    // = 6 AP
    MIN: 0,
  }),

  COMBAT: Object.freeze({
    HIT_MIN: 5,             // 命中率下限（%）
    HIT_MAX: 95,            // 命中率上限（%）
    CRIT_BASE: 5,           // 基础暴击率（%）
    CRIT_MULT: 1.5,         // 暴击伤害倍率
    FLANK_CRIT_BONUS: 25,   // 侧袭额外暴击率（%）
    MIN_DAMAGE: 1,          // 命中后至少造成 1 点伤害
  }),

  /** 掩体对命中率的修正（百分点，扣减） */
  COVER_MOD: Object.freeze({ none: 0, half: 20, full: 40 }),
  /** 烟雾提供的掩体修正（与地形掩体取较强者，不叠加） */
  SMOKE_COVER_MOD: 20,

  VISION: Object.freeze({
    PLAYER: 9,   // 玩家单位视野半径（格）
  }),

  /** 寻路与视线 */
  PATH: Object.freeze({
    MAX_EXPAND: 4096,   // A* 节点展开上限，超限返回 SEARCH_BUDGET
    CACHE_LIMIT: 512,   // 路径缓存条目上限（超出后整体清空，避免无界增长）
  }),
  LOS: Object.freeze({
    CACHE_LIMIT: 16384, // 视线缓存条目上限
  }),

  /** 敌人 AI */
  AI: Object.freeze({
    MAX_CANDIDATES: 480,      // 单个敌人的候选动作上限（超出按预筛截断）
    PATROL_MOVE_BUDGET: 4,    // 巡逻状态下每回合移动预算（半格单位，= 2 AP）
    ALERT_TIMEOUT: 2,         // 丢失目标多少回合后转入 SEARCH
    SEARCH_TURNS: 3,          // 搜索持续回合数，超时回 PATROL
    /**
     * 效用评分权重。加分项为正，风险项为负。
     * W_EXPOSE / W_COVER 是"不直线送死"的关键：
     *   走进玩家火力交叉点会得负分，绕到掩体后侧翼开火得分更高。
     */
    WEIGHTS: Object.freeze({
      DMG: 1.0,      // 期望伤害
      KILL: 6.0,     // 预计击杀
      FOCUS: 2.5,    // 攻击本回合集火目标
      FLANK: 2.0,    // 侧翼绕后（目标掩体失效）
      COVER: 3.0,    // 站位掩体质量
      EXPOSE: 4.0,   // 站位暴露度（期望承伤）
      RANGE: 1.5,    // 兵种距离偏好达成度
      OBJ: 2.0,      // 目标推进（逼近 lastKnown / 巡逻点 / 守撤离点）
      MOVE: 0.5,     // 移动代价（少走冤枉路）
      FLEE: 3.0,     // 撤退状态下远离玩家
    }),
  }),

  /** 难度曲线（game/level.js 读取） */
  DIFFICULTY: Object.freeze({
    BASE_ENEMIES: 3,
    ENEMIES_PER_FLOOR: 0.8,
    MAX_ENEMIES: 8,
    HP_GROWTH: 0.08,        // 每层敌人 HP +8%
    ACC_PER_FLOOR: 3,       // 每层敌人命中 +3
    ACC_CAP: 18,            // 命中加成上限
    MARKSMAN_FROM: 2,       // 第 2 层起出现狙击手
    HEAVY_FROM: 3,          // 第 3 层起出现重装兵
    ELITE_FROM: 4,          // 第 4 层起出现精英词缀
    ELITE_HP: 3,
    ELITE_ACC: 10,
    FINAL_FLOOR: 10,        // 通关层数（之后判胜利）
    /** 目标类型：奇数层歼灭 / 偶数层撤离（可预测，便于玩家规划） */
    ODD_FLOOR_OBJECTIVE: OBJECTIVE.ELIMINATE,
    EVEN_FLOOR_OBJECTIVE: OBJECTIVE.EXTRACT,
  }),

  /** 升级奖励：每次过关三选一 */
  REWARD: Object.freeze({ CHOICES: 3 }),

  /** 行动日志保留条数 */
  LOG: Object.freeze({ KEEP: 200 }),

  /** 动画：速度档位（倍数）与基准时长（毫秒） */
  ANIM: Object.freeze({
    SPEEDS: Object.freeze([1, 2, 4]),
    MOVE_MS: 110,     // 每格移动
    SHOT_MS: 260,     // 一次射击
    EXPLODE_MS: 420,  // 手雷
    FLOAT_MS: 700,    // 飘字
    STEP_GAP_MS: 60,  // 事件之间的停顿
  }),

  /** 调试面板 */
  DEBUG: Object.freeze({ FPS_WINDOW: 30 }),
});

/** 默认设置（新档 / 存档损坏降级时使用） */
export const DEFAULT_SETTINGS = Object.freeze({
  animSpeed: 1,        // 1 | 2 | 4
  showGrid: false,     // 网格线
  showCoords: false,   // 网格坐标
  showDebug: false,    // 调试信息
  showThreat: true,    // 敌人警戒范围 / 危险区
  sound: true,
  volume: 0.5,
  tutorialDone: false,
});

/** 默认统计 */
export const DEFAULT_STATS = Object.freeze({
  kills: 0,
  turns: 0,
  shots: 0,
  hits: 0,
  damageDealt: 0,
  damageTaken: 0,
});
