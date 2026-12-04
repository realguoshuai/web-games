/**
 * Canvas 2D 渲染器。
 *
 * 分层（从下到上）：
 *   1. 静态地形层  —— 预渲染到离屏 Canvas，只在地形/尺寸变化时重画；
 *   2. 覆盖层      —— 危险区、可达范围、路径预览、技能范围、悬停框、目标框；
 *   3. 单位层      —— 按 y 排序绘制；受动画覆盖（位置/血量/透明度）；
 *   4. 特效层      —— 弹道、爆炸圈、飘字；
 *   5. 迷雾层      —— 未探索全黑、已探索但当前不可见变暗；
 *   6. 调试层      —— 网格坐标。
 *
 * 性能：
 *   - 只有"脏"时才重绘（requestRender 置脏，rAF 里画完即停）；
 *   - 动画期间由 effects 持续置脏；
 *   - 视线/视野按 (玩家位置 + 版本号) 缓存，不每帧重算。
 *
 * 坐标换算：canvas 的 CSS 尺寸与 backing store 尺寸可能不同（DPR），
 * 命中判定一律用 getBoundingClientRect() 归一化，不手工补偿 DPR —— 移动端偏移的根因就在这里。
 *
 * 不使用任何图片资源，全部用几何图形绘制。
 */

import { CFG, TILE, TEAM, AI_STATE, COVER } from '../config.js';
import { computeVisible } from '../game/vision.js';
import { chebyshev } from '../game/grid.js';
import { getWeapon } from '../game/weapons.js';

const COLORS = {
  bg: '#14171c',
  floor: '#222831',
  floorAlt: '#252b35',
  grid: 'rgba(255,255,255,0.06)',
  wall: '#3b4350',
  wallTop: '#4a5464',
  half: '#6b5b3a',
  halfTop: '#8a7749',
  full: '#4d5a6b',
  fullTop: '#6a7a8f',
  rubble: '#3a3f47',
  extraction: '#5fbf7f',
  supply: '#e2a33f',
  player: '#4c8dff',
  playerDark: '#1f4f9e',
  enemy: '#e2604f',
  enemyDark: '#8f2a20',
  elite: '#f0b429',
  reach: 'rgba(76,141,255,0.20)',
  reachEdge: 'rgba(76,141,255,0.55)',
  threat: 'rgba(226,96,79,0.16)',
  path: '#9ec5ff',
  target: '#ff6b5a',
  hover: 'rgba(255,255,255,0.55)',
  aoe: 'rgba(240,180,41,0.28)',
  smoke: 'rgba(190,198,210,0.45)',
  fogUnexplored: 'rgba(10,12,15,0.92)',
  fogDim: 'rgba(10,12,15,0.50)',
  hpBack: 'rgba(0,0,0,0.6)',
  hpGreen: '#5fbf7f',
  hpAmber: '#e2a33f',
  hpRed: '#e2604f',
};

/** 上下留白：给 HUD 顶栏与底部操作区让位 */
const TOP_RESERVE = 58;
const BOTTOM_RESERVE = 118;
const SIDE_PAD = 12;

export function createRenderer(canvas, { store, engine }) {
  const ctx = canvas.getContext('2d');

  /** 离屏地形层 */
  const terrain = document.createElement('canvas');
  const tctx = terrain.getContext('2d');

  const state = {
    cssW: 0,
    cssH: 0,
    dpr: 1,
    cell: 40,
    originX: 0,
    originY: 0,
    dirty: true,
    terrainKey: '',
    visionKey: '',
    visible: null,
    explored: null,
    exploredBattle: null,
    knownEnemies: new Set(),
    overlay: {
      reach: null,
      path: null,
      targets: null,
      threat: null,
      hover: null,
      aoe: null,
    },
    overrides: { pos: new Map(), hp: new Map(), alpha: new Map() },
    sprites: [],
    rafId: 0,
    running: false,
    fps: 0,
    frames: 0,
    lastFpsAt: 0,
    frameCount: 0,
  };

  /* ---------------- 尺寸与坐标 ---------------- */

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));

    if (cssW === state.cssW && cssH === state.cssH && dpr === state.dpr) return;

    state.cssW = cssW;
    state.cssH = cssH;
    state.dpr = dpr;
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);

    const b = store.get().battle;
    if (b) {
      const availW = cssW - SIDE_PAD * 2;
      const availH = cssH - TOP_RESERVE - BOTTOM_RESERVE;
      state.cell = Math.max(18, Math.floor(Math.min(availW / b.w, availH / b.h)));
      state.originX = Math.floor((cssW - state.cell * b.w) / 2);
      state.originY = Math.floor(TOP_RESERVE + (availH - state.cell * b.h) / 2);
    }
    state.terrainKey = ''; // 尺寸变了，地形层要重画
    requestRender();
  }

  /**
   * 屏幕坐标 → 格子坐标。
   * 用 rect 归一化，天然兼容 DPR、缩放与滚动偏移。
   * @returns {{x:number,y:number}|null}
   */
  function clientToCell(clientX, clientY) {
    const b = store.get().battle;
    if (!b || state.cell <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // 画布可能被 CSS 拉伸，按实际显示尺寸换算
    const px = ((clientX - rect.left) / rect.width) * state.cssW;
    const py = ((clientY - rect.top) / rect.height) * state.cssH;
    const x = Math.floor((px - state.originX) / state.cell);
    const y = Math.floor((py - state.originY) / state.cell);
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return null;
    return { x, y };
  }

  /** 格子 → 画布内的像素中心（特效与飘字用） */
  function cellCenter(x, y) {
    return {
      px: state.originX + (x + 0.5) * state.cell,
      py: state.originY + (y + 0.5) * state.cell,
    };
  }

  /* ---------------- 视野缓存 ---------------- */

  function updateVision() {
    const b = store.get().battle;
    if (!b) {
      state.visible = null;
      return;
    }
    const t = store.getTransient();
    const players = b.units.filter((u) => u.alive && u.team === TEAM.PLAYER);
    const key = `${players.map((u) => `${u.id}:${u.x},${u.y}`).join('|')}#${t.tilesVersion}#${t.losVersion}#${b.seed}`;
    if (key === state.visionKey && state.visible) return;
    state.visionKey = key;

    engine.rebuildEnv();
    const env = engine.ctx.env;
    state.visible = computeVisible(env, players, CFG.VISION.PLAYER, engine.los);

    // 探索记录：换战斗时重置
    if (state.exploredBattle !== b) {
      state.exploredBattle = b;
      state.explored = new Uint8Array(b.w * b.h);
      state.knownEnemies.clear();
    }
    for (let i = 0; i < state.visible.length; i++) {
      if (state.visible[i]) state.explored[i] = 1;
    }
    for (const u of b.units) {
      if (u.team !== TEAM.ENEMY) continue;
      if (!u.alive) {
        state.knownEnemies.delete(u.id);
        continue;
      }
      if (state.visible[u.y * b.w + u.x]) state.knownEnemies.add(u.id);
    }
  }

  /** 某格当前是否可见 */
  function isVisible(x, y) {
    const b = store.get().battle;
    if (!b || !state.visible) return false;
    return state.visible[y * b.w + x] === 1;
  }

  function isExplored(x, y) {
    const b = store.get().battle;
    if (!b || !state.explored) return false;
    return state.explored[y * b.w + x] === 1;
  }

  /** 敌人是否已被玩家发现（用于危险区过滤，避免泄露未发现的敌人） */
  function isEnemyKnown(unitId) {
    return state.knownEnemies.has(unitId);
  }

  /* ---------------- 地形层 ---------------- */

  function terrainKeyOf(b) {
    const t = store.getTransient();
    return `${b.seed}|${b.w}x${b.h}|${state.cell}|${state.dpr}|${t.tilesVersion}|${b.supply.map((s) => (s.taken ? 1 : 0)).join('')}|${b.extraction ? b.extraction.length : 0}`;
  }

  function drawTerrain(b) {
    const key = terrainKeyOf(b);
    if (key === state.terrainKey) return;
    state.terrainKey = key;

    const size = state.cell;
    terrain.width = Math.floor(state.cssW * state.dpr);
    terrain.height = Math.floor(state.cssH * state.dpr);
    tctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    tctx.clearRect(0, 0, state.cssW, state.cssH);

    tctx.fillStyle = COLORS.bg;
    tctx.fillRect(0, 0, state.cssW, state.cssH);

    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const px = state.originX + x * size;
        const py = state.originY + y * size;
        const tile = b.tiles[y * b.w + x];

        // 地板（棋盘格微差，便于数格子）
        tctx.fillStyle = (x + y) % 2 === 0 ? COLORS.floor : COLORS.floorAlt;
        tctx.fillRect(px, py, size, size);

        if (tile === TILE.WALL) {
          tctx.fillStyle = COLORS.wall;
          tctx.fillRect(px, py, size, size);
          tctx.fillStyle = COLORS.wallTop;
          tctx.fillRect(px + size * 0.08, py + size * 0.08, size * 0.84, size * 0.62);
        } else if (tile === TILE.FULL_COVER) {
          tctx.fillStyle = COLORS.full;
          tctx.fillRect(px + size * 0.1, py + size * 0.14, size * 0.8, size * 0.76);
          tctx.fillStyle = COLORS.fullTop;
          tctx.fillRect(px + size * 0.16, py + size * 0.2, size * 0.68, size * 0.42);
        } else if (tile === TILE.HALF_COVER) {
          tctx.fillStyle = COLORS.half;
          roundRect(tctx, px + size * 0.14, py + size * 0.46, size * 0.72, size * 0.38, size * 0.1);
          tctx.fill();
          tctx.fillStyle = COLORS.halfTop;
          roundRect(tctx, px + size * 0.18, py + size * 0.5, size * 0.64, size * 0.16, size * 0.06);
          tctx.fill();
        } else if (tile === TILE.RUBBLE) {
          tctx.fillStyle = COLORS.rubble;
          for (const [dx, dy, r] of [[0.25, 0.3, 0.09], [0.6, 0.42, 0.07], [0.4, 0.68, 0.1], [0.72, 0.72, 0.06]]) {
            tctx.beginPath();
            tctx.arc(px + size * dx, py + size * dy, size * r, 0, Math.PI * 2);
            tctx.fill();
          }
        }
      }
    }

    // 撤离区
    if (b.extraction) {
      for (const c of b.extraction) {
        const px = state.originX + c.x * size;
        const py = state.originY + c.y * size;
        tctx.fillStyle = 'rgba(95,191,127,0.16)';
        tctx.fillRect(px, py, size, size);
        tctx.strokeStyle = COLORS.extraction;
        tctx.lineWidth = 2;
        tctx.setLineDash([4, 3]);
        tctx.strokeRect(px + 2, py + 2, size - 4, size - 4);
        tctx.setLineDash([]);
        // 向上箭头
        tctx.beginPath();
        tctx.moveTo(px + size * 0.5, py + size * 0.26);
        tctx.lineTo(px + size * 0.72, py + size * 0.52);
        tctx.lineTo(px + size * 0.58, py + size * 0.52);
        tctx.lineTo(px + size * 0.58, py + size * 0.74);
        tctx.lineTo(px + size * 0.42, py + size * 0.74);
        tctx.lineTo(px + size * 0.42, py + size * 0.52);
        tctx.lineTo(px + size * 0.28, py + size * 0.52);
        tctx.closePath();
        tctx.fillStyle = COLORS.extraction;
        tctx.fill();
      }
    }

    // 补给点
    for (const s of b.supply) {
      if (s.taken) continue;
      const { px, py } = cellCenter(s.x, s.y);
      const r = size * 0.24;
      tctx.fillStyle = COLORS.supply;
      if (s.kind === 'medkit') {
        tctx.fillRect(px - r * 0.3, py - r, r * 0.6, r * 2);
        tctx.fillRect(px - r, py - r * 0.3, r * 2, r * 0.6);
      } else {
        tctx.fillRect(px - r, py - r * 0.8, r * 0.5, r * 1.6);
        tctx.fillRect(px - r * 0.25, py - r * 0.8, r * 0.5, r * 1.6);
        tctx.fillRect(px + r * 0.5, py - r * 0.8, r * 0.5, r * 1.6);
      }
    }

    // 网格线
    if (store.get().settings.showGrid) {
      tctx.strokeStyle = COLORS.grid;
      tctx.lineWidth = 1;
      tctx.beginPath();
      for (let x = 0; x <= b.w; x++) {
        const px = state.originX + x * size + 0.5;
        tctx.moveTo(px, state.originY);
        tctx.lineTo(px, state.originY + b.h * size);
      }
      for (let y = 0; y <= b.h; y++) {
        const py = state.originY + y * size + 0.5;
        tctx.moveTo(state.originX, py);
        tctx.lineTo(state.originX + b.w * size, py);
      }
      tctx.stroke();
    }
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  /* ---------------- 覆盖层 ---------------- */

  function drawOverlay(b) {
    const size = state.cell;
    const ov = state.overlay;

    // 危险区（敌人警戒范围）
    if (ov.threat && store.get().settings.showThreat) {
      ctx.fillStyle = COLORS.threat;
      for (const i of ov.threat) {
        const x = i % b.w;
        const y = Math.floor(i / b.w);
        if (!isExplored(x, y)) continue;
        ctx.fillRect(state.originX + x * size, state.originY + y * size, size, size);
      }
    }

    // 可达范围
    if (ov.reach) {
      for (const i of ov.reach.keys()) {
        const x = i % b.w;
        const y = Math.floor(i / b.w);
        ctx.fillStyle = COLORS.reach;
        ctx.fillRect(state.originX + x * size + 1, state.originY + y * size + 1, size - 2, size - 2);
        ctx.strokeStyle = COLORS.reachEdge;
        ctx.lineWidth = 1;
        ctx.strokeRect(state.originX + x * size + 1.5, state.originY + y * size + 1.5, size - 3, size - 3);
      }
    }

    // 技能作用范围
    if (ov.aoe) {
      ctx.fillStyle = COLORS.aoe;
      for (const c of ov.aoe) {
        ctx.fillRect(state.originX + c.x * size, state.originY + c.y * size, size, size);
      }
    }

    // 路径预览
    if (ov.path && ov.path.length > 1) {
      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = Math.max(2, size * 0.08);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ov.path.forEach((c, i) => {
        const { px, py } = cellCenter(c.x, c.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();

      const last = ov.path[ov.path.length - 1];
      const { px, py } = cellCenter(last.x, last.y);
      ctx.fillStyle = COLORS.path;
      ctx.beginPath();
      ctx.arc(px, py, size * 0.14, 0, Math.PI * 2);
      ctx.fill();
    }

    // 可攻击目标框
    if (ov.targets) {
      for (const t of ov.targets) {
        const u = b.units.find((x) => x.id === t.unitId);
        if (!u || !u.alive) continue;
        if (!isVisible(u.x, u.y) && !isEnemyKnown(u.id)) continue;
        const px = state.originX + u.x * size;
        const py = state.originY + u.y * size;
        ctx.strokeStyle = t.ok ? COLORS.target : 'rgba(255,255,255,0.25)';
        ctx.lineWidth = t.ok ? 2 : 1;
        ctx.setLineDash(t.ok ? [] : [3, 3]);
        ctx.strokeRect(px + 3, py + 3, size - 6, size - 6);
        ctx.setLineDash([]);
      }
    }

    // 悬停框
    if (ov.hover) {
      const px = state.originX + ov.hover.x * size;
      const py = state.originY + ov.hover.y * size;
      ctx.strokeStyle = COLORS.hover;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px + 1.5, py + 1.5, size - 3, size - 3);
    }
  }

  /* ---------------- 单位层 ---------------- */

  function unitGlyph(c, kind, cx, cy, r) {
    c.beginPath();
    if (kind === 'assault') {
      // 三角
      c.moveTo(cx, cy - r);
      c.lineTo(cx + r * 0.92, cy + r * 0.72);
      c.lineTo(cx - r * 0.92, cy + r * 0.72);
      c.closePath();
    } else if (kind === 'medic') {
      // 十字
      const t = r * 0.36;
      c.moveTo(cx - t, cy - r);
      c.lineTo(cx + t, cy - r);
      c.lineTo(cx + t, cy - t);
      c.lineTo(cx + r, cy - t);
      c.lineTo(cx + r, cy + t);
      c.lineTo(cx + t, cy + t);
      c.lineTo(cx + t, cy + r);
      c.lineTo(cx - t, cy + r);
      c.lineTo(cx - t, cy + t);
      c.lineTo(cx - r, cy + t);
      c.lineTo(cx - r, cy - t);
      c.lineTo(cx - t, cy - t);
      c.closePath();
    } else if (kind === 'sniper') {
      // 菱形
      c.moveTo(cx, cy - r);
      c.lineTo(cx + r * 0.75, cy);
      c.lineTo(cx, cy + r);
      c.lineTo(cx - r * 0.75, cy);
      c.closePath();
    } else if (kind === 'grunt') {
      c.rect(cx - r * 0.8, cy - r * 0.8, r * 1.6, r * 1.6);
    } else if (kind === 'marksman') {
      c.moveTo(cx, cy - r);
      c.lineTo(cx + r * 0.75, cy);
      c.lineTo(cx, cy + r);
      c.lineTo(cx - r * 0.75, cy);
      c.closePath();
    } else {
      // heavy：六边形
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k - Math.PI / 6;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (k === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
    }
  }

  function drawUnits(b) {
    const size = state.cell;
    const t = store.getTransient();
    const list = b.units.filter((u) => {
      if (u.team === TEAM.PLAYER) return u.alive || state.overrides.alpha.has(u.id);
      if (!u.alive && !state.overrides.alpha.has(u.id)) return false;
      return isVisible(u.x, u.y) || isEnemyKnown(u.id) || state.overrides.alpha.has(u.id);
    });

    // 按 y 排序，保证遮挡关系正确
    list.sort((p, q) => {
      const pp = state.overrides.pos.get(p.id) ?? p;
      const qq = state.overrides.pos.get(q.id) ?? q;
      return pp.y - qq.y || pp.x - qq.x;
    });

    for (const u of list) {
      const pos = state.overrides.pos.get(u.id) ?? { x: u.x, y: u.y };
      const { px, py } = cellCenter(pos.x, pos.y);
      const hp = state.overrides.hp.get(u.id) ?? u.hp;
      const alpha = state.overrides.alpha.get(u.id) ?? 1;
      const isPlayer = u.team === TEAM.PLAYER;
      const r = size * 0.3;

      ctx.save();
      ctx.globalAlpha = alpha;

      // 选中光环
      if (isPlayer && t.selectedUnitId === u.id && u.alive) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, py, r + size * 0.12, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 底座
      ctx.fillStyle = isPlayer ? COLORS.playerDark : COLORS.enemyDark;
      ctx.beginPath();
      ctx.arc(px, py + size * 0.04, r * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // 图形
      ctx.fillStyle = isPlayer ? COLORS.player : u.elite ? COLORS.elite : COLORS.enemy;
      unitGlyph(ctx, u.kind, px, py, r);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 行动点耗尽：变暗
      if (isPlayer && u.alive && u.ap <= 0) {
        ctx.fillStyle = 'rgba(10,12,15,0.45)';
        ctx.beginPath();
        ctx.arc(px, py, r * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // 血条
      const barW = size * 0.74;
      const barH = Math.max(3, size * 0.09);
      const barX = px - barW / 2;
      const barY = py + size * 0.36;
      const ratio = Math.max(0, Math.min(1, hp / u.maxHp));
      ctx.fillStyle = COLORS.hpBack;
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = ratio > 0.6 ? COLORS.hpGreen : ratio > 0.3 ? COLORS.hpAmber : COLORS.hpRed;
      ctx.fillRect(barX, barY, barW * ratio, barH);

      // 状态标记（小圆点）
      if (u.statuses.length > 0) {
        u.statuses.forEach((s, k) => {
          ctx.fillStyle = s.id === 'suppressed' ? '#e2a33f' : s.id === 'marked' ? '#ff6b5a' : '#b04a4a';
          ctx.beginPath();
          ctx.arc(px - size * 0.3 + k * size * 0.14, py - size * 0.32, size * 0.06, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // 敌人 AI 状态标记（警戒/撤退等，帮助玩家读懂 AI）
      if (!isPlayer && u.ai && u.alive) {
        const mark = u.ai.state === AI_STATE.PATROL ? '' : u.ai.state === AI_STATE.RETREAT ? '撤' : u.ai.state === AI_STATE.SEARCH ? '?' : '!';
        if (mark) {
          ctx.fillStyle = u.ai.state === AI_STATE.RETREAT ? '#9fe1cb' : '#ffd166';
          ctx.font = `600 ${Math.max(10, Math.floor(size * 0.3))}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mark, px + size * 0.3, py - size * 0.3);
        }
      }

      ctx.restore();
    }
  }

  /* ---------------- 烟雾 / 迷雾 / 特效 / 调试 ---------------- */

  function drawSmoke(b) {
    if (!b.smoke || b.smoke.length === 0) return;
    const size = state.cell;
    for (const s of b.smoke) {
      if (s.turns <= 0) continue;
      const { px, py } = cellCenter(s.x, s.y);
      ctx.fillStyle = COLORS.smoke;
      ctx.beginPath();
      ctx.arc(px - size * 0.1, py - size * 0.06, size * 0.36, 0, Math.PI * 2);
      ctx.arc(px + size * 0.14, py + size * 0.08, size * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawFog(b) {
    if (!state.visible) return;
    const size = state.cell;
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const i = y * b.w + x;
        if (state.visible[i]) continue;
        ctx.fillStyle = state.explored && state.explored[i] ? COLORS.fogDim : COLORS.fogUnexplored;
        ctx.fillRect(state.originX + x * size, state.originY + y * size, size, size);
      }
    }
  }

  function drawSprites() {
    for (const s of state.sprites) {
      const a = s.life > 0 ? Math.max(0, Math.min(1, s.alpha ?? 1)) : 0;
      if (a <= 0) continue;
      ctx.save();
      ctx.globalAlpha = a;
      if (s.kind === 'line') {
        const from = cellCenter(s.from.x, s.from.y);
        const to = cellCenter(s.to.x, s.to.y);
        ctx.strokeStyle = s.color ?? '#ffe08a';
        ctx.lineWidth = s.width ?? 2;
        ctx.beginPath();
        ctx.moveTo(from.px, from.py);
        ctx.lineTo(to.px, to.py);
        ctx.stroke();
      } else if (s.kind === 'ring') {
        const c = cellCenter(s.cell.x, s.cell.y);
        ctx.strokeStyle = s.color ?? '#ffb347';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(c.px, c.py, state.cell * (s.radius ?? 1), 0, Math.PI * 2);
        ctx.stroke();
      } else if (s.kind === 'text') {
        const c = cellCenter(s.cell.x, s.cell.y);
        ctx.font = `700 ${Math.max(12, Math.floor(state.cell * 0.34))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(s.text, c.px + (s.dx ?? 0), c.py + (s.dy ?? 0));
        ctx.fillStyle = s.color ?? '#ffffff';
        ctx.fillText(s.text, c.px + (s.dx ?? 0), c.py + (s.dy ?? 0));
      }
      ctx.restore();
    }
  }

  function drawDebug(b) {
    if (!store.get().settings.showCoords) return;
    const size = state.cell;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = `${Math.max(9, Math.floor(size * 0.24))}px monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        ctx.fillText(`${x},${y}`, state.originX + x * size + 2, state.originY + y * size + 2);
      }
    }
  }

  /* ---------------- 主绘制 ---------------- */

  function render() {
    state.rafId = 0;
    const b = store.get().battle;
    if (!b) {
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
      ctx.fillStyle = COLORS.bg;
      ctx.fillRect(0, 0, state.cssW, state.cssH);
      return;
    }

    updateVision();
    drawTerrain(b);

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.cssW, state.cssH);
    ctx.drawImage(terrain, 0, 0, state.cssW, state.cssH);

    drawOverlay(b);
    drawSmoke(b);
    drawUnits(b);
    drawSprites();
    drawFog(b);
    drawDebug(b);

    // FPS 统计（调试面板用）
    const now = performance.now();
    state.frameCount++;
    if (now - state.lastFpsAt >= 500) {
      state.fps = Math.round((state.frameCount * 1000) / (now - state.lastFpsAt));
      state.frameCount = 0;
      state.lastFpsAt = now;
    }
    state.frames++;
  }

  function requestRender() {
    state.dirty = true;
    if (state.rafId === 0 && state.running) {
      state.rafId = requestAnimationFrame(loop);
    }
  }

  function loop() {
    state.rafId = 0;
    if (!state.dirty) return;
    state.dirty = false;
    render();
    if (state.dirty) {
      state.rafId = requestAnimationFrame(loop);
    }
  }

  function start() {
    if (state.running) return;
    state.running = true;
    resize();
    requestRender();
  }

  function stop() {
    state.running = false;
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
  }

  /* ---------------- 对外接口 ---------------- */

  function setOverlay(patch) {
    Object.assign(state.overlay, patch);
    requestRender();
  }

  function setOverrides(overrides) {
    state.overrides = overrides;
    requestRender();
  }

  function setSprites(sprites) {
    state.sprites = sprites;
    requestRender();
  }

  /** 强制下一帧重绘（动画驱动） */
  function tick() {
    requestRender();
  }

  /** 尺寸或地形变化后调用 */
  function invalidateTerrain() {
    state.terrainKey = '';
    requestRender();
  }

  // 状态一变就置脏（逻辑层改状态 → 画面跟上）
  store.on('state:changed', () => requestRender());
  store.on('cache:invalidated', ({ kind }) => {
    if (kind === 'tiles') state.terrainKey = '';
    state.visionKey = '';
    requestRender();
  });

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 60));

  return {
    canvas,
    start,
    stop,
    resize,
    render,
    tick,
    requestRender,
    invalidateTerrain,
    clientToCell,
    cellCenter,
    setOverlay,
    setOverrides,
    setSprites,
    isVisible,
    isExplored,
    isEnemyKnown,
    /** 调试面板用的覆盖层摘要 */
    overlayInfo() {
      const ov = state.overlay;
      return {
        reachSize: ov.reach?.size ?? null,
        targetCount: ov.targets?.length ?? null,
        threatSize: ov.threat?.size ?? null,
        hover: ov.hover,
      };
    },
    get cell() {
      return state.cell;
    },
    get fps() {
      return state.fps;
    },
    get frames() {
      return state.frames;
    },
    get geometry() {
      return {
        cell: state.cell,
        originX: state.originX,
        originY: state.originY,
        cssW: state.cssW,
        cssH: state.cssH,
        dpr: state.dpr,
      };
    },
  };
}

/** 供面板显示的兵种说明（避免 UI 层重复写文案） */
export function describeUnit(unit) {
  const weapon = getWeapon(unit.weaponId);
  const parts = [weapon.name];
  if (unit.armor > 0) parts.push(`护甲 ${unit.armor}`);
  if (unit.accBonus) parts.push(`命中 ${unit.accBonus > 0 ? '+' : ''}${unit.accBonus}%`);
  if (unit.dmgBonus) parts.push(`伤害 +${unit.dmgBonus}`);
  return parts.join(' · ');
}

/** 掩体等级 → 文案 */
export function coverText(level) {
  return level === COVER.FULL ? '全掩体' : level === COVER.HALF ? '半掩体' : '无掩体';
}

/** 两格距离（面板显示用） */
export function distText(a, b) {
  return `${chebyshev(a, b)} 格`;
}
