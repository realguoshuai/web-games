# 《灰区战术》(Grey Zone Tactics) · 架构设计（第一阶段）

> 回合制战术 Roguelike 原型。纯前端 / 原生 ES Modules / Canvas 2D + DOM / 零依赖 / 零外部资源。
> 本文件是第一阶段交付物：架构、模块清单、数据模型、状态机、AI 决策流程、验收计划。
> **本阶段不含可运行代码**；确认后进入第二阶段，按批次输出文件。

---

## 1. 设计原则（所有后续代码必须遵守）

| 原则 | 落地方式 |
|---|---|
| 单一状态源 | 只有 `core/store.js` 持有可变 `GameState`；其他模块只读快照或通过指令修改 |
| 逻辑与表现分离 | 逻辑**瞬时结算**并产出 `GameEvent[]`；UI 按动画速度**排队回放**。逻辑不等待动画 |
| 唯一写入口 | 所有状态变更走 `game/commands.js`（校验 → 变更 → 产事件），UI 不得直接改状态 |
| 数据可序列化 | `GameState` 全部为 JSON 友好类型（数组/数字/字符串/普通对象），无函数、无类实例、无循环引用 → 存档 = `JSON.stringify` |
| 派生数据不入档 | 视野、可达范围、LOS 结果、寻路缓存等派生数据运行时重算，存档只存"事实" |
| 确定性可测 | 全部随机走 `core/rng.js`（mulberry32，种子入档）；核心逻辑零 DOM 依赖，可在 Node 里无头跑自测 |
| 失败要可解释 | 每个被拒绝的指令必须返回 `{ok:false, reason:'AP_NOT_ENOUGH'}`，UI 据此提示，不静默失败 |

---

## 2. 架构总览

```text
┌──────────────────────────── UI 层（DOM + Canvas） ────────────────────────────┐
│  menus.js   hud.js   panels.js   log.js   debug.js   renderer.js   input.js   │
└───────────────▲───────────────────────────────────────────┬──────────────────┘
                │ 订阅事件 / 读取只读快照                    │ 发出 Command（带 seq）
┌───────────────┴───────────────────────────────────────────▼──────────────────┐
│  core/  store.js（唯一状态源）  events.js（EventBus）  fsm.js  save.js  rng.js  │
└───────────────▲───────────────────────────────────────────┬──────────────────┘
                │ 产出 GameEvent[]                          │ 调用领域函数
┌───────────────┴───────────────────────────────────────────▼──────────────────┐
│  game/  commands.js（唯一写入口）                                             │
│         turn.js  combat.js  skills.js  level.js                               │
│         mapgen.js  pathfinding.js  los.js  cover.js  vision.js                │
│         ai/  ai.js  perception.js  utility.js  behaviors.js                   │
└───────────────────────────────────────────────────────────────────────────────┘
```

**依赖方向**：`ui → core → game`（单向）。`game/*` 不得 import 任何 `ui/*` 或访问 `document`/`window`，
这是"Node 无头自测"能成立的前提。

**一次玩家操作的完整链路**

```text
input.js（点击格子/按键）
  → 组装 Command {seq, type:'move', unitId, target}
  → commands.dispatch(cmd)           // seq 去重 + 输入锁
      → turn/validators 校验（AP、占用、路径、冷却、LOS）
      → 修改 store.state（纯数据变更）
      → 收集 GameEvent[]（moveStep×n, damage, death, …）
  → store.emit('command:done', {cmd, result, events})
  → renderer 按 animSpeed 排队回放；hud/log/panels 同步刷新
  → 队列播完 → fsm 推进到下一状态（PLAYER_INPUT / ENEMY_RESOLVE / LEVEL_CLEAR）
```

---

## 3. 模块清单

| 路径 | 职责 | 关键导出 | 依赖 |
|---|---|---|---|
| `index.html` | 骨架：Canvas、DOM HUD 容器、菜单容器；`<script type="module" src="src/main.js">` | — | — |
| `css/style.css` | HUD/菜单样式、响应式与移动端虚拟按钮布局（CSS 变量统一主题） | — | — |
| `src/main.js` | 引导：装配 store/save/audio/input/renderer，绑定菜单，启动 App FSM | `boot()` | 全部 |
| `src/config.js` | 平衡数值与常量的**唯一来源**（AP、射程、掩体值、难度曲线、存档 key） | `CFG`, `TILE`, `PHASE`… | — |
| **core/** | | | |
| `core/events.js` | 极简 EventBus：`on/once/off/emit`；无依赖 | `createBus()` | — |
| `core/rng.js` | mulberry32 可复现随机；`int/range/pick/chance/shuffle`；状态可存取 | `createRng(seed)` | — |
| `core/fsm.js` | 通用有限状态机：转移表 + `onEnter/onUpdate/onExit` + 当前状态查询 | `createFsm(defs, initial)` | — |
| `core/store.js` | 持有 `GameState`；`get()` 只读、`mutate(fn)`、`reset()`；变更后广播 | `createStore()` | events |
| `core/save.js` | localStorage 读写、schema 校验、checksum、版本迁移、损坏降级与坏档备份 | `saveGame/loadGame/clearSave` | config |
| `core/audio.js` | Web Audio 合成音效（射击/爆炸/命中/UI/胜利），首次用户手势后 resume | `createAudio()` | — |
| **game/** | | | |
| `game/grid.js` | 坐标↔索引、四/八邻域、边界判断、方向常量、距离（Chebyshev/Manhattan） | `idx`, `inBounds`, `neighbors8`… | — |
| `game/mapgen.js` | 程序生成关卡：尺寸、障碍/掩体布局、出生区、撤离点、补给点、敌人与巡逻点 | `generateLevel(floor, rng)` | grid, rng |
| `game/pathfinding.js` | A*（八方向、启发式可采纳、节点上限）+ Dijkstra 可达范围；带缓存与失效 | `findPath`, `reachable`, `clearPathCache` | grid |
| `game/los.js` | 视线：对称 Bresenham + **探身（peek）规则** + LOS 缓存 | `hasLOS`, `clearLosCache` | grid |
| `game/cover.js` | 掩体计算：目标四邻掩体等级、朝向生效判定、侧袭判定、格子的掩体质量 | `coverAgainst`, `coverQuality`, `isFlanked` | grid, los |
| `game/vision.js` | 玩家视野（迷雾/已探索）、敌人感知可见性、敌人警戒范围（危险区） | `computeVisible`, `enemyThreatCells` | los |
| `game/weapons.js` | 武器数据表 + 距离衰减修正 | `WEAPONS`, `accuracyAt` | config |
| `game/skills.js` | 技能数据表 + `validateSkill` + `resolveSkill`（按目标类型分发） | `SKILLS`, `useSkill` | combat, los |
| `game/combat.js` | 命中率公式、伤害/暴击/护甲、命中判定、击杀与状态施加 | `hitChance`, `resolveAttack` | cover, los, rng |
| `game/units.js` | 单位工厂（玩家职业/敌人兵种）、升级应用、状态效果表 | `createUnit`, `applyUpgrade` | config |
| `game/turn.js` | 回合与 AP：回合开始/结束结算（冷却、状态、AP 重置）、行动合法性校验 | `beginTurn`, `endTurn`, `canAct` | — |
| `game/level.js` | 层推进、难度曲线、胜负判定、升级奖励池抽取与应用 | `checkOutcome`, `rollRewards` | units |
| `game/commands.js` | **唯一写入口**：`dispatch(cmd)`；seq 去重、输入锁、校验、变更、产事件 | `dispatch` | 以上全部 |
| `game/ai/ai.js` | 敌方回合调度：逐敌人「感知 → 决策 → 执行」，产事件 | `runEnemyTurn` | 下方三个 |
| `game/ai/perception.js` | 敌人可见玩家集合、共享警戒（alarm）、最后已知位置记忆 | `perceive`, `raiseAlarm` | los, vision |
| `game/ai/utility.js` | 候选动作生成 + 效用评分（伤害/击杀/掩体/暴露/集火/推进） | `scoreAction`, `bestAction` | cover, los, combat |
| `game/ai/behaviors.js` | 敌人状态机定义（巡逻/警戒/追击/交火/撤退/搜索）与转移条件 | `AI_STATES`, `nextState` | perception |
| **ui/** | | | |
| `ui/renderer.js` | Canvas 2D：静态地形离屏层 + 动态层（高亮/路径/单位/特效）；dirty 重绘 | `createRenderer()` | — |
| `ui/effects.js` | 飘字、弹道、爆炸圈、屏幕抖动；动画队列（可调速、可跳过） | `createFxQueue()` | — |
| `ui/input.js` | Pointer Events 统一鼠标/触摸；DPR 与 rect 偏移换算；键盘快捷键；虚拟按钮 | `createInput()` | — |
| `ui/hud.js` | 顶栏（层数/回合/目标）、AP 显示、技能栏、结束回合、危险区开关 | `createHud()` | — |
| `ui/panels.js` | 单位信息面板（悬停/选中：HP、AP、武器、状态、技能冷却） | `createPanels()` | — |
| `ui/log.js` | 行动日志（可滚动、分类着色、保留最近 N 条） | `createLog()` | — |
| `ui/menus.js` | 开始界面、教学提示、暂停/设置、升级三选一、胜负结算 | `createMenus()` | — |
| `ui/debug.js` | 调试信息（FPS、缓存命中、AI 决策分数、格子坐标） | `createDebug()` | — |
| **tests/** | | | |
| `tests/selftest.mjs` | Node 无头自测，≥13 条用例，零依赖 | `node tests/selftest.mjs` | game/*, core/* |

---

## 4. 核心数据结构

### 4.1 全局状态 `GameState`（= 存档内容）

```js
GameState = {
  schemaVersion: 1,
  meta: { runId: 'gzt-20261204-xxxx', createdAt, savedAt },
  settings: {
    animSpeed: 1,        // 1 | 2 | 4（倍速）
    showGrid: false,     // 网格线
    showCoords: false,   // 网格坐标
    showDebug: false,    // 调试信息
    showThreat: true,    // 敌人警戒范围/危险区
    sound: true, volume: 0.5,
    tutorialDone: false,
  },
  run: {
    floor: 1,                       // 当前层
    objective: 'eliminate' | 'extract',
    upgrades: ['hp+1', 'ap+1'],     // 已获得的升级 id 列表
    stats: { kills: 0, turns: 0, shots: 0, hits: 0, damageDealt: 0, damageTaken: 0 },
    status: 'in_battle' | 'reward' | 'victory' | 'defeat',
  },
  battle: BattleState | null,       // reward/victory/defeat 时为 null 或保留
  rngState: { seed: 123456789, s: 987654321 },   // 可复现
}
```

### 4.2 战斗状态 `BattleState`

```js
BattleState = {
  floor: 3,
  w: 10, h: 10,
  seed: 123456789,
  tiles: [0,1,0,2,3,…],            // 一维数组，长度 w*h，取值见 TILE
  objective: 'eliminate' | 'extract',
  extraction: [{x,y}, …] | null,   // 撤离区（1~3 格）
  supply: [{x,y, taken:false, kind:'medkit'|'ammo'}],
  units: [Unit, …],                // 玩家 + 敌人
  nextUnitId: 12,
  turn: 1,
  phase: 'player' | 'enemy',
  activeUnitId: 3,
  alarm: {                          // 敌方共享警戒信息
    raised: true, turn: 4,
    lastKnown: {x: 3, y: 7, turn: 4},  // 玩家最后暴露位置
  },
  focusTargetId: 5,                 // 本回合敌方集火目标
  outcome: null | 'win' | 'lose',
}
```

### 4.3 地形 `TILE`

| 值 | 名称 | 可通行 | 阻挡视线 | 掩体等级 | 备注 |
|---|---|---|---|---|---|
| 0 | FLOOR | ✔ | ✘ | — | |
| 1 | WALL | ✘ | ✔ | 全掩体（需探身才能射击） | 高墙/岩石 |
| 2 | HALF_COVER | ✘ | ✘ | 半掩体 | 沙袋/矮箱 |
| 3 | FULL_COVER | ✘ | ✔ | 全掩体（需探身） | 重型货箱/水泥墩 |
| 4 | RUBBLE | ✔（代价 ×1.5） | ✘ | — | 碎石，机动惩罚 |

### 4.4 单位 `Unit`

```js
Unit = {
  id: 7, team: 'player' | 'enemy',
  kind: 'assault' | 'medic' | 'sniper' | 'grunt' | 'marksman' | 'heavy',
  name: '突击手·灰雀',
  x: 2, y: 8,
  hp: 9, maxHp: 9,
  ap: 6, maxAp: 6,                 // AP（内部以"半格"为单位，见 §6.1）
  armor: 0,                        // 每次受击固定减伤
  weaponId: 'rifle',
  skills: [{ id: 'frag', cd: 0 }], // cd = 剩余冷却回合
  statuses: [{ id: 'suppressed', turns: 1 }],  // 压制/烟雾/标记/流血…
  alive: true,
  hasMovedThisTurn: false,         // 狙击手"架枪"判定用
  ai: {                            // 仅敌人
    state: 'patrol' | 'alert' | 'chase' | 'engage' | 'retreat' | 'search',
    patrol: [{x,y}, …], patrolIdx: 0,
    lastSeen: {x, y, turn} | null,
    targetId: 5 | null,
    stateTurns: 0,
  },
}
```

### 4.5 指令与结果

```js
Command = { seq: 42, type: 'move'|'attack'|'skill'|'endTurn'|'select', unitId, target?:{x,y}|{unitId}, skillId? }
Result  = { ok: true, events: GameEvent[] } | { ok: false, reason: ReasonCode, detail? }

ReasonCode = 'INPUT_LOCKED' | 'SEQ_DUPLICATE' | 'WRONG_PHASE' | 'UNIT_DEAD' | 'NOT_YOUR_TURN'
           | 'AP_NOT_ENOUGH' | 'NO_PATH' | 'CELL_OCCUPIED' | 'OUT_OF_RANGE' | 'NO_LOS'
           | 'SKILL_ON_COOLDOWN' | 'INVALID_TARGET' | 'NO_AMMO' | 'GAME_OVER'
```

### 4.6 事件 `GameEvent`（逻辑产出 → UI 回放）

```js
{ t:'move', unitId, from:{x,y}, to:{x,y}, path:[…] }
{ t:'attack', attackerId, targetId, hitChance, roll, hit, crit, dmg, killed, cover:'none'|'half'|'full', flanked }
{ t:'skill', unitId, skillId, targets:[…], effect:{…} }
{ t:'heal', unitId, amount, hpAfter }
{ t:'status', unitId, statusId, turns, applied:true|false }
{ t:'death', unitId }
{ t:'terrain', x, y, from: TILE, to: TILE }      // 手雷炸毁掩体
{ t:'alarm', unitId, lastKnown }
{ t:'aiState', unitId, from, to }
{ t:'turnStart', team, turn }  { t:'turnEnd', team }
{ t:'supply', x, y, kind }     { t:'outcome', result:'win'|'lose', reason }
```

---

## 5. 状态机

### 5.1 App 级（`AppPhase`）

| 状态 | onEnter 行为 | 允许转移 |
|---|---|---|
| `BOOT` | 读设置、尝试读档（失败降级） | → `TITLE` |
| `TITLE` | 显示开始界面（继续/新游戏/设置/教学） | → `BATTLE`（新局或续档）、`SETTINGS` |
| `SETTINGS` | 暂停遮罩 + 设置项 | → `TITLE`、→ `BATTLE`（从暂停返回） |
| `BATTLE` | 绑定 Battle FSM，启用 HUD | → `REWARD`、→ `GAMEOVER`、→ `SETTINGS` |
| `REWARD` | 三选一升级（写入 run.upgrades） | → `BATTLE`（下一层） |
| `GAMEOVER` | 胜负结算页（统计、清除本局存档） | → `TITLE` |

### 5.2 战斗级（`BattlePhase`，回合流转）

```text
BATTLE_START ──► PLAYER_TURN_START ──► PLAYER_INPUT ──► PLAYER_RESOLVE ──┐
                      ▲                     ▲                              │
                      │                     └──(队列播完，非终局)──────────┘
                      │                                                    ▼
                      │                                    (玩家 endTurn)  │
                      │                                                    ▼
             ENEMY_TURN_START ──► ENEMY_RESOLVE ──► (队列播完) ──► OUTCOME_CHECK
                      ▲                                                  │
                      └──────────(未终局，回到玩家回合)───────────────────┘
                                                    (终局) → LEVEL_CLEAR / DEFEAT
```

| 状态 | 说明 | 输入 |
|---|---|---|
| `BATTLE_START` | 生成关卡、放置单位、算初始视野、产 `turnStart` | 锁定 |
| `PLAYER_TURN_START` | AP 重置、技能冷却 −1、状态效果结算（压制/流血）、共享警戒衰减、存自动档 | 锁定 |
| `PLAYER_INPUT` | 等待玩家指令；内部有**输入子模式**（见 §5.3） | **开放** |
| `PLAYER_RESOLVE` | 指令已结算，动画队列播放中 | 锁定 |
| `ENEMY_TURN_START` | 敌方共享警戒更新、选定集火目标 | 锁定 |
| `ENEMY_RESOLVE` | 逐敌人 `perceive → decide → execute` | 锁定 |
| `OUTCOME_CHECK` | 判定胜负/撤离/全灭；未终局 → `PLAYER_TURN_START` | 锁定 |
| `LEVEL_CLEAR` | 胜利，产出奖励候选，写档 | 锁定 |
| `DEFEAT` | 全灭，写档（status=defeat） | 锁定 |

### 5.3 玩家输入子模式（UI 层，不进存档）

```text
IDLE ──选单位──► UNIT_SELECTED ──点可达格──► MOVE_PREVIEW(悬停显示路径/AP/命中率)
                        │                          │
                        ├──按攻击/点敌人──────────► TARGET_ATTACK ──确认──► dispatch
                        ├──按技能──► TARGET_SKILL ──(按技能目标类型选目标)──► dispatch
                        └──Esc/右键────────────────► IDLE
```

- 任何子模式都显示：可达范围（蓝）、路径预览（线 + AP 消耗）、可攻击目标（红框 + 命中率%）、敌人警戒范围（红半透明，可关）。
- 非法目标点击 → 提示原因（"无视线""AP 不足""冷却中"），**不消耗任何东西**。

### 5.4 敌人 AI 状态机

```text
            ┌─────────────── 看见玩家 / 收到 alarm ───────────────┐
            │                                                     ▼
       [PATROL] ──(视野内有玩家)──► [ALERT] ──(确认目标/二次命中)──► [ENGAGE]
            ▲                          │                             │   ▲
            │                   (丢失目标 2 回合)                    │   │
            │                          ▼                             │   │
            └──(搜索超时)────── [SEARCH] ◄──(丢失视野)───────────────┘   │
                                       ▲                                 │
                                    [RETREAT] ◄──(HP% ≤ 阈值 且 有安全格)─┘
                                       │
                              (脱险后)─┴─► [ALERT]（重新定位）
```

| 状态 | 行为要点 |
|---|---|
| `PATROL` | 沿 `ai.patrol` 路点 A* 循环移动（每回合 ≤ 2 AP 移动，不开火）；只做感知 |
| `ALERT` | 朝 `alarm.lastKnown` 推进，但**优先站到掩体格**，不直线冲锋；到达后转为 `SEARCH` 或 `ENGAGE` |
| `ENGAGE` | 效用评分选动作：移动到最优格 + 开火/技能；偏好掩体与侧翼；集火 `focusTargetId` |
| `SEARCH` | 在 `lastKnown` 周边随机可达格游走 2~3 回合，超时回 `PATROL`（并降低警戒） |
| `RETREAT` | HP% 低于兵种阈值：选"远离玩家 + 有掩体 + 暴露度最低"的格；被包围无安全格则死战（回 `ENGAGE`）；若有医疗兵则向其靠拢 |

---

## 6. 关键算法（不简化）

### 6.1 AP 与移动代价

- AP 以**整数**存储，单位为"半格"：正交移动 2，斜向 3，RUBBLE 额外 ×1.5（正交 3、斜向 4）。
- `maxAp` 默认 12（= 6 AP）；UI 显示为 `ap / 2`，可出现 `x.5`。
- 选 1.5 斜向代价的原因：八方向更符合战术直觉，同时斜向仍比"正交两格"略贵，避免无脑走斜线，也让 A* 的 octile 启发式保持可采纳。
- 玩家回合可**撤销移动**（在未攻击/未用技能/未结束回合前）：记录 `preMove` 快照，命令层提供 `undo`。

### 6.2 A* 寻路（`pathfinding.js`）

```text
open = 二叉堆（f = g + h，h = octile(dx,dy) × 最小代价 2，admissible）
规则：
  - 八方向；斜向移动要求两个正交邻格都可通行（禁止"切角穿墙"）
  - 终点被其他单位占用 → 不可作为终点（友军可穿越、不可停留；敌军不可穿越）
  - expand 上限 MAX_EXPAND = 4096；超限返回 { path:null, reason:'SEARCH_BUDGET' }
  - 无路径返回 { path:null, reason:'NO_PATH' }
缓存：key = `${from}->${to}|${occupancyVersion}|${tilesVersion}`
      命中率计入 debug 面板；单位移动/死亡/地形破坏 → version++ → 缓存自动失效
```

**可达范围** `reachable(unit)`：Dijkstra 限制在 `unit.ap` 预算内，返回 `Map<cell, {cost, prev}>`，
用于蓝色高亮、路径回溯（预览与实际移动走同一份数据，保证"预览即所得"）。

### 6.3 视线与探身（`los.js`）

- 基础连线：从一格到另一格的 Bresenham 连线，途经格为 `WALL`/`FULL_COVER`/烟雾即阻挡；**单位不挡视线**。
- **探身（step-out）**：单位可以探出到相邻的可通行格再开火 / 被射击。
  即 `LOS(a,b) = 存在 p ∈ {a} ∪ 可通行四邻(a)、q ∈ {b} ∪ 可通行四邻(b)，使 p→q 与 q→p 都不被挡`。
  - 贴着墙角能打出去、也能被打到 → 掩体提供命中率惩罚而非无敌；
  - 整排墙、封闭房间依然彻底挡住（没有任何相邻格能绕过去）→ "无视线不能攻击"真实存在；
  - 双向都要求通 → 视线严格对称（"你能打我我就能打你"）。
  - ⚠️ 实现修正记录：最初设计是"起点/终点四邻格不计阻挡"，实测能穿过整排墙，已废弃改为本模型。
- 缓存：按 `(小下标, 大下标)` 对称压缩，**按地形数组身份分区（WeakMap）**，
  地形版本 / 烟雾版本 / 烟雾集合身份变化都会让分区重建。
  ⚠️ 实现修正记录：最初只按版本号失效，不同关卡版本号都从 0 开始会串数据，已改为身份分区。
- 复杂度：最坏 5×5 组候选 × 2 方向，命中即返回；缓存后近似 O(1)。
- 视野半径：玩家 9 格、敌人按兵种 6~10 格；超出半径一律不可见。

### 6.4 掩体判定（`cover.js`）

```text
对目标 T 与攻击者 A：
  best = 'none'
  for d in [N,E,S,W]:
      n = T + d
      if tiles[n] 是 WALL/FULL_COVER → level = 'full'
      elif tiles[n] 是 HALF_COVER   → level = 'half'
      else continue
      // 朝向生效：A 必须位于掩体"那一侧"（A 相对 T 的方向与 d 夹角 ≤ 45°）
      if dot(normalize(A - T), d) >= cos45°:
          best = max(best, level)     // full > half > none
  return best
若 best == 'none' 且 T 贴有任何掩体格 → 判定为"被侧袭 (flanked)"：无掩体修正 + 暴击率 +25%
```

`coverQuality(cell, threats)`：对一组已知威胁方向求加权掩体等级（AI 用）；
`exposure(cell, players)`：该格被多少玩家单位"有视线且在射程内"，按各自命中率×期望伤害加权（AI 用）。

### 6.5 命中率与伤害（`combat.js`）

```text
hitChance = weapon.baseAcc
          + distanceMod(dist, weapon.falloff)     // 超出最佳距离按表衰减
          + attackerBonus（升级/标记目标 +15/压制 −20）
          − coverMod（full −40, half −20, smoke −20 叠加取 max 不叠加超过 full）
          + flankCritBonus（仅暴击率）
hitChance = clamp(hitChance, 5, 95)
roll = rng.int(0, 99) < hitChance → 命中
dmg = rng.range(weapon.min, weapon.max) × (crit ? 1.5 : 1) − target.armor, 最低 1
```

### 6.6 敌方警戒范围（危险区）显示

对每个**已被玩家发现**的敌人：`threatCells = 敌人可达格(满 AP) ⊕ 武器射程`，再与"对该格有视线"求交（可设开关做保守近似）。
计算时机：玩家回合开始 + 玩家每次移动后；带缓存，不每帧重算。

---

## 7. 数值表（初版，集中在 `config.js`，便于调参）

### 7.1 玩家单位（3 名）

| 职业 | HP | AP | 武器 | 技能 |
|---|---|---|---|---|
| 突击手 | 10 | 6 | 突击步枪 | 破片手雷、战术冲刺 |
| 医疗兵 | 9 | 6 | 霰弹枪 | 战地急救、烟雾弹 |
| 狙击手 | 7 | 6 | 狙击步枪 | 精确射击、压制射击 |

### 7.2 武器（3 种）

| 武器 | 射程 | 基础命中 | 伤害 | 射击 AP | 距离特性 |
|---|---|---|---|---|---|
| 突击步枪 `rifle` | 1–7 | 72 | 3–5 | 2 | 最佳 3–5，>5 每格 −6 |
| 霰弹枪 `shotgun` | 1–3 | 88 | 4–6 | 2 | 距离 1 时 +10 命中，3 格 −12 |
| 狙击步枪 `sniper` | 3–10 | 85 | 5–7 | 3 | <3 格 −40；移动后本回合 −20 |

### 7.3 玩家技能（6 个，≥4 个硬指标）

| 技能 | AP | 冷却 | 范围 | 目标类型 | 效果 |
|---|---|---|---|---|---|
| 破片手雷 | 3 | 4 | 1–5（抛物线，无需视线） | 地面格 | 半径 1 范围 3–5 伤害（无视掩体），可炸毁半掩体为碎石 |
| 战术冲刺 | 0 | 3 | 自身 | 自身 | 本回合 AP +3 |
| 战地急救 | 2 | 2 | 0–1 | 自身/相邻友军 | 回复 4 HP，清除流血/压制 |
| 烟雾弹 | 2 | 4 | 1–4 | 地面格 | 半径 1 内所有单位 2 回合内获得半掩体效果并阻挡敌方视线 |
| 精确射击 | 3 | 3 | 武器射程 | 单个敌人（需视线） | 命中 +25，伤害 +2 |
| 压制射击 | 2 | 3 | 武器射程 | 单个敌人（需视线） | 命中 −15；目标下回合 AP −2 且命中 −15 |

### 7.4 敌人（3 种 + 后续扩展）

| 兵种 | HP | AP | 武器 | 视野 | 撤退阈值 | 行为特点 |
|---|---|---|---|---|---|---|
| 步枪兵 `grunt` | 6 | 6 | 突击步枪 | 7 | 30% | 巡逻 → 掩体后交火，会侧翼包抄 |
| 狙击手 `marksman` | 4 | 6 | 狙击步枪 | 10 | 45% | 偏好远距离+全掩体，被贴近时撤退 |
| 重装兵 `heavy` | 11（护甲 1） | 5 | 霰弹枪 | 6 | 20% | 缓慢推进，用压制射击封锁走位 |

### 7.5 难度曲线

```text
敌人数量 = min(3 + floor((floor-1) * 0.8), 8)
敌人 HP   = base × (1 + 0.08 × (floor-1))
敌人命中 = base + 3 × (floor-1)（上限 +18）
兵种解锁：floor1 仅 grunt；floor2 加入 marksman；floor3 加入 heavy；
          floor≥4 出现"精英"词缀（+3 HP、+10 命中、撤退阈值更低）
目标：floor 1、3、5… = 消灭所有敌人；floor 2、4、6… = 撤离（也可按种子随机 50/50，设置里可固定）
```

### 7.6 升级奖励池（胜利后 3 选 1）

`+1 最大 HP（全队）`、`+1 AP（全队）`、`武器伤害 +1`、`全队命中 +8`、`随机技能冷却 −1`、
`全员回满 HP`、`护甲 +1（全员）`、`解锁技能：烟雾弹/压制射击`、`撤离后保留 1 次免费重掷`。

---

## 8. AI 决策流程（`game/ai/`）

### 8.1 敌方回合总调度（`ai.js`）

```text
runEnemyTurn():
  1. perception.updateSharedAlarm()        // 汇总"谁看见玩家"，更新 alarm.lastKnown
  2. squad = perception.visiblePlayers()   // 至少一个敌人可见的玩家单位
  3. focusTargetId = pickFocus(squad)      // 集火：期望伤害/剩余 HP/距离 综合最高
  4. for unit in enemies(按 id 稳定排序):
       if !unit.alive: continue
       a. percept = perceive(unit)         // 可见玩家列表 + 记忆更新
       b. state   = behaviors.nextState(unit, percept, battle)   // 状态机转移
       c. action  = utility.bestAction(unit, state, percept, focusTargetId)
       d. execute(action) → 产 GameEvent[]
       e. 每次执行后重算 percept（可能击杀/暴露新信息）
  5. 产 turnEnd('enemy')
```

### 8.2 候选动作生成与效用评分（`utility.js`）

```text
候选集（每个敌人，AP 预算内）：
  for cell in reachable(unit) ∪ {原地}:
      for target in 可见玩家（+ 记忆中的 lastKnown 作"盲射/逼近"目标）:
          if inRange(cell→target) && hasLOS(cell, target):
              for act in [普通射击, 技能(若冷却好)]:
                  push {move: cell, act, target}
      push {move: cell, act: 'none'}          // 纯机动（转移/找掩体/撤退）
规模上限：可达格 ≤ 80 × 目标 ≤ 3 × 动作 ≤ 2 ≈ 480 个候选/敌人；每个候选打分 O(玩家数) 次查表（LOS 全缓存）

评分（越大越好）：
  score =
    + W_DMG    × E[damage]                     // hitChance × 期望伤害
    + W_KILL   × (E[damage] ≥ target.hp ? 1 : 0)  // 击杀高权重
    + W_FOCUS  × (target.id == focusTargetId ? 1 : 0)
    + W_FLANK  × (isFlanked(target, from=cell) ? 1 : 0)
    + W_COVER  × coverQuality(cell, 已知威胁方向)        // 站位掩体
    − W_EXPOSE × exposure(cell, 玩家火力)                 // 站位暴露度（期望承伤）
    + W_RANGE  × rangePreferenceScore(unit.kind, dist(cell, target)) // 兵种距离偏好
    + W_OBJ    × objectiveProgress(cell)      // 逼近 lastKnown / 巡逻点 / 守撤离点
    − W_MOVE   × moveCost/ maxAp              // 少走冤枉路
    + stateBonus: RETREAT → + W_FLEE × (与玩家最近距离) − 开火惩罚（除非安全）
                  PATROL  → 只允许 'none' 且目标为巡逻点
```

权重初值：`W_DMG=1.0, W_KILL=6, W_FOCUS=2.5, W_FLANK=2, W_COVER=3, W_EXPOSE=4, W_RANGE=1.5, W_OBJ=2, W_MOVE=0.5`。
在 debug 模式下，悬停敌人可显示其状态与最高分候选的**分项得分**，便于验收"AI 不是直线送死"。

### 8.3 为什么这不会变成"直线送死"

- `W_EXPOSE` 让"走进多个玩家火力交叉点"的动作得负分；
- `W_COVER` + `W_FLANK` 让"绕到侧翼的掩体后开火"优于"贴脸对射"；
- `PATROL` 状态下禁止开火，移动预算被限制，不会一被发现就全图冲锋；
- `ALERT` 状态推进时同样吃 `W_COVER`，逼近是"跳掩体推进"而非直线；
- `RETREAT` 有明确触发条件与安全格判定，无安全格才死战。

---

## 9. 存档设计（`core/save.js`）

```text
key: 'gzt.save.v1'（单档；预留 slot 扩展）
写入结构：{ schemaVersion: 1, checksum: fnv1a(JSON.stringify(state)), state }
读取流程（loadGame）：
  1. raw = localStorage.getItem(key)；raw == null → { status:'empty' }
  2. try JSON.parse → 失败 → 走【降级】
  3. 校验 schemaVersion、checksum、validateState(state)（必填字段/类型/数值范围/数组长度一致性）
  4. 版本低于当前 → migrate(v → v+1) 逐级升级；高于当前 → 视为不兼容，走【降级】
  5. 成功 → { status:'ok', state }
【降级】= 把坏档原文写入 'gzt.save.corrupt'（保留现场）→ 清除主档 →
        返回 { status:'corrupt' } → 上层进 TITLE 并提示"存档损坏，已备份为 gzt.save.corrupt"
        绝不让异常冒泡到 UI（白屏防护）
自动存档时机：PLAYER_TURN_START、每次指令结算完成、层切换、设置变更、visibilitychange(hidden)、beforeunload
只在"稳定点"写（动画队列空、指令已结算），避免存到中间态
```

---

## 10. 输入、防重复结算与移动端

| 问题 | 方案 |
|---|---|
| 触摸坐标偏移 | `canvas` 用 CSS 尺寸 + `canvas.width = cssW * devicePixelRatio`；命中换算统一走 `clientToCell(clientX, clientY)`：`(clientX - rect.left) / rect.width * w`，不依赖 DPR 手工补偿；`resize`/`orientationchange` 时重算布局与离屏层 |
| 触摸滚动干扰 | Canvas `touch-action: none`；HUD 区域允许滚动；用 Pointer Events 统一鼠标/触摸/笔，避免 touch+click 双触发 |
| 连续点击重复结算 | ① 每个 Command 带单调 `seq`，store 记录 `lastSeq`，重复直接丢弃；② `PLAYER_RESOLVE`/动画期间 `inputLocked=true`，HUD 按钮同步 `disabled`；③ 动画队列播完才解锁并推进 FSM |
| 误触 | 移动端"攻击/技能"需二次确认（点目标 → 显示命中率气泡 → 点"确认"按钮）；移动用"点目标格 → 确认"或双击 |
| 键盘 | `1/2/3` 选单位、`Tab` 轮换、`A` 攻击、`Q/W/E` 技能、`Space/Enter` 结束回合、`Esc` 取消/暂停、`G` 网格、`D` 调试、`Z` 撤销移动 |
| 虚拟按钮 | 移动端底部固定条：技能栏 + 结束回合 + 撤销 + 暂停；≥44px 触控热区 |

---

## 11. 性能预算

| 项 | 预算 | 保障手段 |
|---|---|---|
| 寻路 | < 1 ms | 12×12 网格 + 二叉堆 + 节点上限 4096 + 结果缓存 |
| 可达范围 | < 1 ms | Dijkstra 限 AP 预算，单次/回合/单位，结果缓存 |
| LOS | < 2 ms（全图） | 缓存 key 对称压缩，地形变更才失效 |
| 危险区 | < 5 ms | 回合级缓存，不随帧重算 |
| AI 决策 | < 3 ms/敌人 | 候选上限 480，打分只查缓存 |
| 渲染 | 静止时 0 CPU | 静态地形预渲染到离屏 Canvas；仅 dirty 时重绘；动画期间 rAF |
| 逻辑结算 | 与动画解耦 | 逻辑瞬时完成，动画只回放事件队列；调速/跳过不影响结果 |

---

## 12. 第二阶段交付计划（按批次输出，每批可独立验证）

| 批次 | 文件 | 交付后可验证 |
|---|---|---|
| B1 | `index.html`, `css/style.css`, `src/config.js`, `src/core/{events,rng,fsm,store}.js`, `src/main.js` | 页面能起，标题界面显示，FSM/Store 单元自测通过 |
| B2 | `src/game/{grid,mapgen,pathfinding,los,cover,vision}.js` + `tests/selftest.mjs`（地图/寻路/LOS/掩体用例） | Node 无头跑通几何与算法用例 |
| B3 | `src/game/{weapons,combat,units,skills,turn,level,commands}.js` + 战斗/技能/回合用例 | Node 无头可跑完整"玩家指令 → 结算 → 事件" |
| B4 | `src/ui/{renderer,effects,input,hud,panels,log,debug}.js` | 浏览器里可移动/攻击/技能/结束回合（敌人暂不行动） |
| B5 | `src/game/ai/*` + `src/core/save.js` + `src/ui/menus.js` + `src/core/audio.js` | 完整闭环：AI 行为、层推进、升级、存档、教学、设置 |
| B6 | 移动端适配、撤销移动、危险区、调试面板 | 手机视口可完成一局 |
| B7 | 文档：`README.md`（运行说明）、自测清单、已知限制 | 验收 |

---

## 13. 验收计划

### 13.1 对照用户验收标准

| 验收标准 | 验证方式 |
|---|---|
| 1. 能程序生成关卡并完成至少一局战斗 | `selftest` 用例 T1/T13 + 浏览器手测一局 |
| 2. 敌人会寻路、利用掩体、选择目标 | 用例 T8/T9/T10（脚本化场景断言 AI 选择） + debug 面板分项得分 |
| 3. 技能、冷却、命中率、掩体、升级真实生效 | 用例 T5/T6/T7/T11 |
| 4. 存档刷新可恢复，损坏不白屏 | 用例 T10 + 浏览器刷新/手改 localStorage |
| 5. 移动端可完成移动/攻击/技能/结束回合 | 移动视口手测清单（§13.3） |
| 6. 控制台无报错 + ≥10 条自测用例 | `node tests/selftest.mjs` 全绿 + 浏览器控制台检查 |

### 13.2 自测用例（Node 无头，≥13 条）

| # | 用例 | 断言 |
|---|---|---|
| T1 | 地图生成合法性 | 尺寸 ∈ [8,12]；出生区/撤离点/补给/敌人全部与玩家连通；敌人数量符合曲线 |
| T2 | A* 最短路 | 与暴力 BFS 最短代价一致；斜向不切角穿墙 |
| T3 | A* 边界 | 不可达 → `NO_PATH`；终点被占用 → 拒绝；节点上限不触发死循环 |
| T4 | 可达范围 | 所有可达格代价 ≤ AP；与 A* 路径代价一致；AP 不足的格不在集合 |
| T5 | LOS | 墙后不可见；半掩体不挡视线；探身可射击；`hasLOS(a,b) === hasLOS(b,a)` 全图成立 |
| T6 | 掩体修正 | 正面/半/全掩体命中率递减且等于表值；侧袭无掩体修正且暴击率提升 |
| T7 | 指令拦截 | AP 不足 / 冷却中 / 无视线 / 目标被占 / 重复 seq / 错误阶段 → `ok:false` 且状态**逐字段不变** |
| T8 | 技能结算 | 手雷多目标 AOE + 掩体破坏；急救不超 maxHp；冷却正确递减与拦截 |
| T9 | AI 选掩体 | 给定"开阔格 vs 掩体格"场景，AI 选掩体格；不选暴露度最高的格 |
| T10 | AI 集火与撤退 | 存在残血玩家时集火该目标；HP 低于阈值且有安全格时进入 `RETREAT` 并远离玩家 |
| T11 | 回合流转 | AP 重置、冷却 −1、重复 `endTurn` 不二次结算、敌方回合后回到玩家回合 |
| T12 | 存档 | 存→读→深比较相等；截断 JSON / 缺字段 / checksum 不符 / 版本过高 → 安全降级且不抛异常 |
| T13 | 全自动整局 | 脚本化玩家 + AI 跑完整局（≤200 回合）不抛异常、必终止、层数递增、胜利后进入奖励 |

### 13.3 浏览器手测清单

1. 标题界面 → 新游戏 → 教学提示可关闭。
2. 点击单位显示蓝色可达范围，悬停显示路径与 AP 消耗。
3. 点敌人显示命中率与掩体等级；点无视线目标提示"无视线"。
4. 攻击/技能结算后日志、飘字、HP 条同步；AP 正确扣减。
5. 连续快速点击同一格只结算一次。
6. 结束回合 → 敌人行动有动画且不卡顿；危险区显示可关。
7. 4 倍速下动画明显加速；暂停可中断并恢复。
8. 胜利 → 三选一升级 → 进入下一层且敌人变多变强。
9. 刷新页面 → 继续游戏，层数/HP/冷却完全一致。
10. 手动把 localStorage 存档改坏 → 刷新 → 提示损坏并可开新局，不白屏。
11. 网格坐标/调试开关生效（显示 FPS、缓存命中、AI 分数）。
12. 手机视口（390×844）：触摸点选移动、攻击、技能、结束回合全程可完成，坐标无偏移。
13. 控制台无 error/warning。

---

## 14. 已确认的决策（2026-12-04，用户确认"按默认方案"）

1. **移动代价**：正交 1 AP / 斜向 1.5 AP（内部"半格"整数）。
2. **撤离胜利规则**：所有存活玩家单位都进入撤离区才算赢。
3. **存档档位**：单档 `gzt.save.v1`。
4. **目标类型分布**：奇数层歼灭 / 偶数层撤离。
5. **反应射击（overwatch）**：本原型不纳入。

### 14.1 开局公平性的落点（实现期决定）

"敌人开局不能直接看见并打到玩家"没有做成地图生成的硬约束
（视线规则较宽松，小地图上几乎必然互相可见，做成硬约束会让随机生成大面积失败），
改为由 AI 侧保证：**巡逻状态下的敌人不开火**，必须先进入警戒/交战状态，
因此不会一上来就白打玩家。地图生成只保留"敌人出生点距离玩家 ≥5 格"。

### 14.2 威胁范围只统计可站立格

`threatCells` 不把墙/掩体格算进危险区（那里站不了人，画出来只会干扰判断）。

### 14.4 B4 实现期决定（渲染与交互）

1. **`reachable()` 返回所有走得到的格子**，每条带 `stop` 标记（能否停留）；
   UI 高亮与 AI 候选用 `nav.stoppable(reach)` 过滤。
   ⚠️ 修正记录：最初只返回可停留格，导致穿过友军的路径回溯断链，
   表现为"预览说能走、实际移动却报无路"（自测 B3-15 与冒烟测试都抓到过）。
2. **动画与逻辑解耦的落地**：逻辑瞬时结算 → 事件队列 → `effects` 用"覆盖值"
   （位置 / 血条 / 透明度）演出，播完清空。动画速度只改时长；`S` 键或 `effects.skip()` 可跳过。
3. **命中率的"落地时机"**：命中动画播到一半才更新血条与飘字，避免"先扣血后开枪"。
4. **触摸端一律二次确认**（点目标 → 确认条 → 确认），桌面端鼠标直接执行、悬停即预览。
5. **危险区只统计已被发现的敌人**（`renderer.isEnemyKnown`），避免泄露未探索区域情报。
6. **未接入功能不写占位**：敌方 AI 未接入时，敌方回合不行动，并在开局提示；
   存档未接入时「继续游戏」保持禁用。
7. **测试接缝**：`window.__gztSeed` 可覆盖随机种子（调试 / 自动化测试复现同一局）。

### 14.3 B3 实现期决定（战斗结算）

1. **胜利条件**：敌人全灭即胜利（无论本层目标是歼灭还是撤离——没有敌人阻拦，行动自然完成）；
   撤离目标另外满足"所有存活玩家单位都在撤离区"也算胜利。阵亡单位不参与"全员撤离"判定。
2. **阵亡不可复活、过关不回血**（Roguelike 规则）。回血途径：补给点「急救包」、医疗兵「战地急救」、
   升级「体能强化 / 战地休整」。
3. **补给效果**：急救包 = 拾取者 +4 HP；弹药箱 = 拾取者所有技能冷却 −1。拾取后不可撤销移动。
4. **压制射击**：只有**命中**才施加「压制」状态（失手无效果）。
5. **投掷类技能可投到障碍格**（手雷炸掩体就靠这个）；越界、距离不符、投到自己脚下都会被拒。
6. **手雷不误伤友军**（只结算敌方单位）。
7. **回合结算顺序**：持续伤害 → 状态回合数递减 → 冷却 −1 → AP 重置。
   顺序不可颠倒：状态必须"生效一次"后再递减，否则 turns=1 的状态会在生效前被清掉。
8. **指令被拒时状态逐字段不变**（自测 B3-11 对 20+ 种非法指令做了快照比对）。
9. **战斗结束后任何指令都返回 `GAME_OVER`**（先于阶段判断，避免报成 `WRONG_PHASE`）。
10. **引擎对 UI 暴露只读预览接口**：`getReach` / `previewMove` / `previewAttack` / `previewSkill` /
    `listAttackTargets` / `threatZones` / `rewardChoices`——UI 不需要自己算一遍。
11. **敌方回合通过注入的 `enemyRunner(ctx)` 接入**（B5 实现 AI）；B3 阶段不塞占位 AI。
