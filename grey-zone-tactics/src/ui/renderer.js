/**
 * Canvas 2D 战术台渲染器。
 *
 * 分层（从下到上）：
 *   1. 静态地形层  —— 预渲染到离屏 Canvas（战术台背景 / 坐标标尺 / 立体地形 / 补给与撤离区）；
 *   2. 覆盖层      —— 危险区斜纹、可达范围角标、路径预览、悬停掩体盾牌预览、目标锁框；
 *   3. 烟雾层      —— 柔和多层烟雾团；
 *   4. 单位层      —— 投影、战术圆盘底座、职业徽章、分段血条、AP 条、状态点与 AI 气泡；
 *   5. 迷雾层      —— 未探索深暗、已探索半暗；
 *   6. 特效与浮动  —— 弹道、爆炸圈、飘字、悬停目标命中率气泡、调试坐标。
 *
 * 性能：
 *   - 仅在 dirty 时重绘，静止画面 0 CPU；
 *   - 布局计算 layoutBoard(b) 与画布尺寸 resize() 解耦：开局 / 跨层 / 读档 / 窗口变化均必重算居中与安全边距；
 *   - 地形贴图与战术头像异步加载完成后自动刷新离屏缓存，未加载前保持矢量绘制无闪烁。
 */

import { CFG, TILE, TEAM, AI_STATE, COVER } from '../config.js';
import { computeVisible } from '../game/vision.js';
import { coverAround } from '../game/cover.js';
import { chebyshev } from '../game/grid.js';
import { getWeapon } from '../game/weapons.js';
import { createAssetBank } from './assets.js';

const COLORS = {
  bgDeep: '#0b1017',
  bgMid: '#111824',
  boardGlow: 'rgba(64, 132, 232, 0.14)',
  boardFrame: '#29384d',
  boardFrameHi: '#4a6b94',
  ruler: 'rgba(148, 174, 206, 0.42)',
  floorA: '#1c2430',
  floorB: '#202937',
  floorSeam: 'rgba(8, 12, 18, 0.55)',
  grid: 'rgba(130, 175, 230, 0.12)',
  wallSide: '#2c3544',
  wallFace: '#3d495c',
  wallTop: '#526178',
  wallHi: 'rgba(205, 224, 248, 0.22)',
  fullBase: '#2d3b4d',
  fullBody: '#3e5169',
  fullTop: '#56708f',
  fullRib: '#243140',
  halfDark: '#695638',
  halfMid: '#8a724a',
  halfTop: '#b09362',
  rubbleDark: '#2c333d',
  rubbleLight: '#475160',
  extraction: '#4ade80',
  extractionBg: 'rgba(74, 222, 128, 0.14)',
  medkitBg: '#f1f5f9',
  medkitCross: '#ef4444',
  ammoBg: '#d97706',
  ammoTop: '#fbbf24',
  player: '#5aa2ff',
  playerCore: '#dbeafe',
  playerRim: '#1d4ed8',
  enemy: '#f26252',
  enemyCore: '#fee2e2',
  enemyRim: '#991b1b',
  elite: '#f5b82e',
  eliteRim: '#92400e',
  reachFill: 'rgba(78, 152, 255, 0.15)',
  reachEdge: 'rgba(118, 182, 255, 0.72)',
  threatFill: 'rgba(242, 98, 82, 0.13)',
  threatStripe: 'rgba(242, 98, 82, 0.24)',
  path: '#8ec5ff',
  pathGlow: 'rgba(110, 180, 255, 0.35)',
  target: '#ff6b5a',
  hover: 'rgba(226, 240, 255, 0.85)',
  aoe: 'rgba(245, 184, 46, 0.28)',
  aoeEdge: 'rgba(251, 191, 36, 0.85)',
  smoke: 'rgba(186, 200, 218, 0.42)',
  fogUnexplored: 'rgba(8, 11, 17, 0.90)',
  fogDim: 'rgba(10, 14, 22, 0.46)',
  hpBack: 'rgba(6, 10, 16, 0.85)',
  hpGreen: '#4ade80',
  hpAmber: '#fbbf24',
  hpRed: '#f87171',
  apBar: '#38bdf8',
  shieldFull: '#60a5fa',
  shieldHalf: '#fbbf24',
};

/** 按视口宽度计算四边安全预留（桌面端避让左右面板，移动端避让换行的顶栏与底部三排操作区） */
function computeReserves(cssW) {
  if (cssW >= 1180) return { top: 72, bottom: 124, left: 268, right: 284 };
  if (cssW >= 960) return { top: 72, bottom: 124, left: 236, right: 244 };
  if (cssW <= 720) return { top: 102, bottom: 214, left: 24, right: 20 };
  return { top: 76, bottom: 132, left: 26, right: 26 };
}

export function createRenderer(canvas, { store, engine }) {
  const ctx = canvas.getContext('2d');

  /** 离屏地形层 */
  const terrain = document.createElement('canvas');
  const tctx = terrain.getContext('2d');

  /** 视觉贴图与角色头像缓存池（加载完自动触发重绘） */
  const assets = createAssetBank({
    onUpdate: () => {
      state.terrainKey = '';
      requestRender();
    },
  });

  const state = {
    cssW: 0,
    cssH: 0,
    dpr: 1,
    cell: 40,
    originX: 0,
    originY: 0,
    boardLayoutKey: '',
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

  /* ---------------- 尺寸与棋盘几何布局 ---------------- */

  /** 根据当前画布尺寸与战斗地图宽高，计算格子像素尺寸与居中原点 */
  function layoutBoard(b) {
    if (!b || state.cssW <= 0 || state.cssH <= 0) return;
    const key = `${b.w}x${b.h}|${state.cssW}x${state.cssH}|${state.dpr}`;
    if (key === state.boardLayoutKey) return;
    state.boardLayoutKey = key;

    const { top, bottom, left, right } = computeReserves(state.cssW);
    const availW = Math.max(160, state.cssW - left - right);
    const availH = Math.max(160, state.cssH - top - bottom);

    // 限制最大格尺寸到 84px，避免超宽屏下格子过大显粗糙
    const rawCell = Math.floor(Math.min(availW / b.w, availH / b.h));
    state.cell = Math.max(20, Math.min(84, rawCell));

    const boardW = state.cell * b.w;
    const boardH = state.cell * b.h;
    state.originX = Math.floor(left + (availW - boardW) / 2);
    state.originY = Math.floor(top + (availH - boardH) / 2);
    state.terrainKey = '';
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cssW = Math.max(1, Math.floor(rect.width));
    const cssH = Math.max(1, Math.floor(rect.height));

    const canvasChanged = cssW !== state.cssW || cssH !== state.cssH || dpr !== state.dpr;
    if (canvasChanged) {
      state.cssW = cssW;
      state.cssH = cssH;
      state.dpr = dpr;
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
      state.boardLayoutKey = '';
      state.terrainKey = '';
    }

    const b = store.get().battle;
    if (b) {
      const prevKey = state.boardLayoutKey;
      layoutBoard(b);
      if (canvasChanged || prevKey !== state.boardLayoutKey) requestRender();
    } else if (canvasChanged) {
      requestRender();
    }
  }

  /**
   * 屏幕坐标 → 格子坐标。
   * 用 rect 归一化，天然兼容 DPR、缩放与滚动偏移。
   */
  function clientToCell(clientX, clientY) {
    const b = store.get().battle;
    if (!b || state.cell <= 0) return null;
    layoutBoard(b);
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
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

  function isEnemyKnown(unitId) {
    return state.knownEnemies.has(unitId);
  }

  /* ---------------- 辅助绘制 ---------------- */

  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  /** 绘制战术台背景（深空冷蓝渐变 + 微弱背景网格 + 棋盘环境光） */
  function drawBackdrop(c, boardCenterX, boardCenterY, boardRadius) {
    const grad = c.createRadialGradient?.(
      boardCenterX,
      boardCenterY,
      Math.max(20, boardRadius * 0.15),
      boardCenterX,
      boardCenterY,
      Math.max(state.cssW, state.cssH) * 0.78,
    );
    if (grad && typeof grad.addColorStop === 'function') {
      grad.addColorStop(0, '#162132');
      grad.addColorStop(0.55, COLORS.bgMid);
      grad.addColorStop(1, COLORS.bgDeep);
      c.fillStyle = grad;
    } else {
      c.fillStyle = COLORS.bgDeep;
    }
    c.fillRect(0, 0, state.cssW, state.cssH);

    // 极细战术台背景辅助线（步距 40px）
    c.strokeStyle = 'rgba(92, 130, 178, 0.045)';
    c.lineWidth = 1;
    c.beginPath();
    for (let x = 0; x < state.cssW; x += 40) {
      c.moveTo(x + 0.5, 0);
      c.lineTo(x + 0.5, state.cssH);
    }
    for (let y = 0; y < state.cssH; y += 40) {
      c.moveTo(0, y + 0.5);
      c.lineTo(state.cssW, y + 0.5);
    }
    c.stroke();
  }

  /* ---------------- 静态地形离屏层 ---------------- */

  function terrainKeyOf(b) {
    const t = store.getTransient();
    const showGrid = store.get().settings.showGrid ? 1 : 0;
    return `${b.seed}|${b.w}x${b.h}|${state.cell}|${state.originX},${state.originY}|${state.dpr}|${t.tilesVersion}|${showGrid}|${b.supply.map((s) => (s.taken ? 1 : 0)).join('')}|${b.extraction ? b.extraction.length : 0}`;
  }

  function drawTerrain(b) {
    const key = terrainKeyOf(b);
    if (key === state.terrainKey) return;
    state.terrainKey = key;

    const size = state.cell;
    const boardW = b.w * size;
    const boardH = b.h * size;
    const ox = state.originX;
    const oy = state.originY;

    terrain.width = Math.floor(state.cssW * state.dpr);
    terrain.height = Math.floor(state.cssH * state.dpr);
    tctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    tctx.clearRect(0, 0, state.cssW, state.cssH);

    drawBackdrop(tctx, ox + boardW / 2, oy + boardH / 2, Math.max(boardW, boardH));

    // 棋盘外框柔和投影与金属底板
    tctx.save();
    tctx.fillStyle = 'rgba(4, 7, 12, 0.72)';
    roundRect(tctx, ox - 8, oy - 8, boardW + 16, boardH + 16, 10);
    tctx.fill();
    tctx.strokeStyle = COLORS.boardFrame;
    tctx.lineWidth = 1.5;
    tctx.stroke();

    // 四角 L 形战术准星角标
    const arm = Math.min(18, size * 0.4);
    tctx.strokeStyle = COLORS.boardFrameHi;
    tctx.lineWidth = 2;
    const corners = [
      [ox - 8, oy - 8, 1, 1],
      [ox + boardW + 8, oy - 8, -1, 1],
      [ox - 8, oy + boardH + 8, 1, -1],
      [ox + boardW + 8, oy + boardH + 8, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      tctx.beginPath();
      tctx.moveTo(cx, cy + dy * arm);
      tctx.lineTo(cx, cy);
      tctx.lineTo(cx + dx * arm, cy);
      tctx.stroke();
    }
    tctx.restore();

    // 周边淡色战术坐标标尺（A..L / 1..12）
    if (size >= 28) {
      tctx.save();
      tctx.fillStyle = COLORS.ruler;
      tctx.font = `600 ${Math.max(9, Math.min(11, Math.floor(size * 0.2)))}px ui-monospace, Consolas, monospace`;
      tctx.textAlign = 'center';
      tctx.textBaseline = 'middle';
      for (let x = 0; x < b.w; x++) {
        tctx.fillText(String.fromCharCode(65 + x), ox + (x + 0.5) * size, oy - 16);
      }
      tctx.textAlign = 'right';
      for (let y = 0; y < b.h; y++) {
        tctx.fillText(String(y + 1), ox - 14, oy + (y + 0.5) * size);
      }
      tctx.restore();
    }

    // 逐格地形绘制（优先使用写实俯视贴图，加载前自动以矢量绘制兜底）
    const floorImg = assets.getTile('floor');
    const rubbleImg = assets.getTile('rubble');
    const wallImg = assets.getTile('wall');
    const halfImg = assets.getTile('half_cover');
    const fullImg = assets.getTile('full_cover');

    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const px = ox + x * size;
        const py = oy + y * size;
        const tile = b.tiles[y * b.w + x];

        // 地板：混凝土地砖贴图 + 微暗战术色调（保持高亮层与棋子高对比）
        if (tile === TILE.RUBBLE && rubbleImg) {
          tctx.drawImage(rubbleImg, px, py, size, size);
          tctx.fillStyle = 'rgba(9, 15, 24, 0.24)';
          tctx.fillRect(px, py, size, size);
        } else if (floorImg) {
          tctx.drawImage(floorImg, px, py, size, size);
          tctx.fillStyle = (x + y) % 2 === 0 ? 'rgba(9, 15, 24, 0.26)' : 'rgba(9, 15, 24, 0.34)';
          tctx.fillRect(px, py, size, size);
        } else {
          tctx.fillStyle = (x + y) % 2 === 0 ? COLORS.floorA : COLORS.floorB;
          tctx.fillRect(px, py, size, size);
        }
        tctx.strokeStyle = COLORS.floorSeam;
        tctx.lineWidth = 1;
        tctx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);

        if (tile === TILE.WALL) {
          if (wallImg) {
            tctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
            tctx.fillRect(px + 2, py + 4, size - 2, size - 2);
            tctx.drawImage(wallImg, px, py, size, size);
          } else {
            tctx.fillStyle = COLORS.wallSide;
            tctx.fillRect(px + 1, py + 1, size - 2, size - 2);
            tctx.fillStyle = COLORS.wallFace;
            tctx.fillRect(px + 2, py + 2, size - 4, size * 0.84);
            tctx.fillStyle = COLORS.wallTop;
            tctx.fillRect(px + size * 0.08, py + size * 0.06, size * 0.84, size * 0.58);
            tctx.fillStyle = COLORS.wallHi;
            tctx.fillRect(px + size * 0.08, py + size * 0.06, size * 0.84, Math.max(2, size * 0.06));
          }
        } else if (tile === TILE.FULL_COVER) {
          if (fullImg) {
            const pad = size * 0.04;
            tctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
            roundRect(tctx, px + size * 0.1, py + size * 0.18, size * 0.82, size * 0.72, size * 0.08);
            tctx.fill();
            tctx.drawImage(fullImg, px + pad, py + pad, size - pad * 2, size - pad * 2);
          } else {
            tctx.fillStyle = 'rgba(0,0,0,0.42)';
            roundRect(tctx, px + size * 0.12, py + size * 0.2, size * 0.8, size * 0.74, size * 0.08);
            tctx.fill();
            tctx.fillStyle = COLORS.fullBase;
            roundRect(tctx, px + size * 0.09, py + size * 0.12, size * 0.82, size * 0.76, size * 0.08);
            tctx.fill();
            tctx.fillStyle = COLORS.fullBody;
            roundRect(tctx, px + size * 0.12, py + size * 0.14, size * 0.76, size * 0.62, size * 0.06);
            tctx.fill();
            tctx.fillStyle = COLORS.fullTop;
            roundRect(tctx, px + size * 0.16, py + size * 0.18, size * 0.68, size * 0.36, size * 0.05);
            tctx.fill();
          }
        } else if (tile === TILE.HALF_COVER) {
          if (halfImg) {
            const pad = size * 0.04;
            tctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
            roundRect(tctx, px + size * 0.1, py + size * 0.28, size * 0.82, size * 0.56, size * 0.12);
            tctx.fill();
            tctx.drawImage(halfImg, px + pad, py + pad, size - pad * 2, size - pad * 2);
          } else {
            tctx.fillStyle = 'rgba(0,0,0,0.38)';
            roundRect(tctx, px + size * 0.12, py + size * 0.52, size * 0.78, size * 0.36, size * 0.12);
            tctx.fill();
            tctx.fillStyle = COLORS.halfDark;
            roundRect(tctx, px + size * 0.1, py + size * 0.5, size * 0.42, size * 0.32, size * 0.12);
            tctx.fill();
            roundRect(tctx, px + size * 0.48, py + size * 0.5, size * 0.42, size * 0.32, size * 0.12);
            tctx.fill();
            tctx.fillStyle = COLORS.halfMid;
            roundRect(tctx, px + size * 0.18, py + size * 0.34, size * 0.64, size * 0.3, size * 0.12);
            tctx.fill();
          }
        } else if (tile === TILE.RUBBLE && !rubbleImg) {
          const stones = [
            [0.24, 0.3, 0.11, COLORS.rubbleDark],
            [0.64, 0.34, 0.09, COLORS.rubbleLight],
            [0.44, 0.58, 0.12, COLORS.rubbleDark],
            [0.72, 0.68, 0.08, COLORS.rubbleLight],
            [0.28, 0.72, 0.07, COLORS.rubbleLight],
          ];
          for (const [dx, dy, r, col] of stones) {
            tctx.fillStyle = col;
            tctx.beginPath();
            tctx.arc(px + size * dx, py + size * dy, size * r, 0, Math.PI * 2);
            tctx.fill();
          }
        }
      }
    }

    // 撤离区
    const extractImg = assets.getTile('extract');
    if (b.extraction) {
      for (const c of b.extraction) {
        const px = ox + c.x * size;
        const py = oy + c.y * size;
        if (extractImg) {
          tctx.drawImage(extractImg, px + 1, py + 1, size - 2, size - 2);
        } else {
          tctx.fillStyle = COLORS.extractionBg;
          tctx.fillRect(px + 2, py + 2, size - 4, size - 4);
          tctx.strokeStyle = COLORS.extraction;
          tctx.lineWidth = 2;
          tctx.setLineDash([5, 3]);
          tctx.strokeRect(px + 3, py + 3, size - 6, size - 6);
          tctx.setLineDash([]);
        }
      }
    }

    // 补给箱
    const medkitImg = assets.getTile('medkit');
    const ammoImg = assets.getTile('ammo');
    for (const s of b.supply) {
      if (s.taken) continue;
      const { px, py } = cellCenter(s.x, s.y);
      const spImg = s.kind === 'medkit' ? medkitImg : ammoImg;

      tctx.save();
      if (spImg) {
        const spSize = size * 0.8;
        tctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        roundRect(tctx, px - spSize * 0.38, py - spSize * 0.24, spSize * 0.76, spSize * 0.54, size * 0.08);
        tctx.fill();
        tctx.drawImage(spImg, px - spSize / 2, py - spSize / 2, spSize, spSize);
      } else {
        const box = size * 0.52;
        tctx.fillStyle = 'rgba(0,0,0,0.4)';
        roundRect(tctx, px - box / 2 + 1, py - box / 2 + 3, box, box, size * 0.09);
        tctx.fill();
        if (s.kind === 'medkit') {
          tctx.fillStyle = COLORS.medkitBg;
          roundRect(tctx, px - box / 2, py - box / 2, box, box, size * 0.09);
          tctx.fill();
          const cr = box * 0.34;
          const th = box * 0.22;
          tctx.fillStyle = COLORS.medkitCross;
          tctx.fillRect(px - th / 2, py - cr, th, cr * 2);
          tctx.fillRect(px - cr, py - th / 2, cr * 2, th);
        } else {
          tctx.fillStyle = COLORS.ammoBg;
          roundRect(tctx, px - box / 2, py - box / 2, box, box, size * 0.09);
          tctx.fill();
        }
      }
      tctx.restore();
    }

    // 显式网格线开关
    if (store.get().settings.showGrid) {
      tctx.strokeStyle = COLORS.grid;
      tctx.lineWidth = 1;
      tctx.beginPath();
      for (let x = 0; x <= b.w; x++) {
        const px = ox + x * size + 0.5;
        tctx.moveTo(px, oy);
        tctx.lineTo(px, oy + boardH);
      }
      for (let y = 0; y <= b.h; y++) {
        const py = oy + y * size + 0.5;
        tctx.moveTo(ox, py);
        tctx.lineTo(ox + boardW, py);
      }
      tctx.stroke();
    }
  }

  /* ---------------- 掩体盾牌小图标（XCOM 战术核心可读性） ---------------- */

  function drawShieldIcon(c, cx, cy, r, full) {
    c.save();
    c.beginPath();
    c.moveTo(cx, cy - r);
    c.lineTo(cx + r * 0.85, cy - r * 0.55);
    c.lineTo(cx + r * 0.72, cy + r * 0.32);
    c.lineTo(cx, cy + r);
    c.lineTo(cx - r * 0.72, cy + r * 0.32);
    c.lineTo(cx - r * 0.85, cy - r * 0.55);
    c.closePath();

    c.fillStyle = 'rgba(10, 15, 24, 0.85)';
    c.fill();

    if (full) {
      c.fillStyle = COLORS.shieldFull;
      c.fill();
    } else {
      c.save();
      c.clip();
      c.fillStyle = COLORS.shieldHalf;
      c.fillRect(cx - r, cy, r * 2, r);
      c.restore();
    }
    c.strokeStyle = full ? '#bfdbfe' : '#fde68a';
    c.lineWidth = 1.2;
    c.stroke();
    c.restore();
  }

  function drawCoverHintsAt(b, cell) {
    if (!cell || !engine.ctx.env) return;
    const around = coverAround(engine.ctx.env, cell);
    const size = state.cell;
    const { px, py } = cellCenter(cell.x, cell.y);
    const r = Math.max(5, Math.min(8, size * 0.14));
    const offset = size * 0.42;

    const dirs = [
      ['N', 0, -offset],
      ['E', offset, 0],
      ['S', 0, offset],
      ['W', -offset, 0],
    ];
    for (const [k, dx, dy] of dirs) {
      const lv = around[k];
      if (lv === COVER.NONE) continue;
      drawShieldIcon(ctx, px + dx, py + dy, r, lv === COVER.FULL);
    }
  }

  /* ---------------- 覆盖层 ---------------- */

  function drawOverlay(b) {
    const size = state.cell;
    const ov = state.overlay;
    const ox = state.originX;
    const oy = state.originY;

    // 1. 危险区（斜纹警戒感，清爽不脏）
    if (ov.threat && store.get().settings.showThreat) {
      ctx.save();
      for (const i of ov.threat) {
        const x = i % b.w;
        const y = Math.floor(i / b.w);
        if (!isExplored(x, y)) continue;
        const px = ox + x * size;
        const py = oy + y * size;
        ctx.fillStyle = COLORS.threatFill;
        ctx.fillRect(px + 1, py + 1, size - 2, size - 2);

        ctx.strokeStyle = COLORS.threatStripe;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px + 4, py + size - 4);
        ctx.lineTo(px + size - 4, py + 4);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. 可达范围（清透柔光 + 角落短线框）
    if (ov.reach) {
      const corner = Math.max(4, size * 0.16);
      for (const i of ov.reach.keys()) {
        const x = i % b.w;
        const y = Math.floor(i / b.w);
        const px = ox + x * size;
        const py = oy + y * size;
        ctx.fillStyle = COLORS.reachFill;
        ctx.fillRect(px + 2, py + 2, size - 4, size - 4);

        ctx.strokeStyle = COLORS.reachEdge;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        // 左上 / 右上 / 左下 / 右下四角小折线
        ctx.moveTo(px + 3, py + 3 + corner);
        ctx.lineTo(px + 3, py + 3);
        ctx.lineTo(px + 3 + corner, py + 3);
        ctx.moveTo(px + size - 3 - corner, py + 3);
        ctx.lineTo(px + size - 3, py + 3);
        ctx.lineTo(px + size - 3, py + 3 + corner);
        ctx.moveTo(px + 3, py + size - 3 - corner);
        ctx.lineTo(px + 3, py + size - 3);
        ctx.lineTo(px + 3 + corner, py + size - 3);
        ctx.moveTo(px + size - 3 - corner, py + size - 3);
        ctx.lineTo(px + size - 3, py + size - 3);
        ctx.lineTo(px + size - 3, py + size - 3 - corner);
        ctx.stroke();
      }
    }

    // 3. 技能作用范围
    if (ov.aoe) {
      for (const c of ov.aoe) {
        const px = ox + c.x * size;
        const py = oy + c.y * size;
        ctx.fillStyle = COLORS.aoe;
        ctx.fillRect(px + 1, py + 1, size - 2, size - 2);
        ctx.strokeStyle = COLORS.aoeEdge;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px + 2, py + 2, size - 4, size - 4);
      }
    }

    // 4. 路径预览（双层发光轨 + 终点圈）
    if (ov.path && ov.path.length > 1) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ov.path.forEach((c, i) => {
        const { px, py } = cellCenter(c.x, c.y);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = COLORS.pathGlow;
      ctx.lineWidth = Math.max(6, size * 0.18);
      ctx.stroke();

      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = Math.max(2.2, size * 0.065);
      ctx.stroke();

      const last = ov.path[ov.path.length - 1];
      const { px, py } = cellCenter(last.x, last.y);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(px, py, Math.max(3.5, size * 0.1), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = COLORS.path;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, Math.max(7, size * 0.2), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 5. 可攻击目标准星框
    if (ov.targets) {
      const arm = Math.max(6, size * 0.22);
      for (const t of ov.targets) {
        const u = b.units.find((x) => x.id === t.unitId);
        if (!u || !u.alive) continue;
        if (!isVisible(u.x, u.y) && !isEnemyKnown(u.id)) continue;
        const px = ox + u.x * size;
        const py = oy + u.y * size;
        ctx.strokeStyle = t.ok ? COLORS.target : 'rgba(180, 196, 218, 0.28)';
        ctx.lineWidth = t.ok ? 2.2 : 1;
        ctx.beginPath();
        ctx.moveTo(px + 3, py + 3 + arm);
        ctx.lineTo(px + 3, py + 3);
        ctx.lineTo(px + 3 + arm, py + 3);
        ctx.moveTo(px + size - 3 - arm, py + 3);
        ctx.lineTo(px + size - 3, py + 3);
        ctx.lineTo(px + size - 3, py + 3 + arm);
        ctx.moveTo(px + 3, py + size - 3 - arm);
        ctx.lineTo(px + 3, py + size - 3);
        ctx.lineTo(px + 3 + arm, py + size - 3);
        ctx.moveTo(px + size - 3 - arm, py + size - 3);
        ctx.lineTo(px + size - 3, py + size - 3);
        ctx.lineTo(px + size - 3, py + size - 3 - arm);
        ctx.stroke();
      }
    }

    // 6. 悬停框 + 悬停格掩体方向盾牌
    if (ov.hover) {
      const px = ox + ov.hover.x * size;
      const py = oy + ov.hover.y * size;
      ctx.strokeStyle = COLORS.hover;
      ctx.lineWidth = 1.8;
      roundRect(ctx, px + 2, py + 2, size - 4, size - 4, 4);
      ctx.stroke();

      const cellIdx = ov.hover.y * b.w + ov.hover.x;
      if (ov.reach && ov.reach.has(cellIdx)) {
        drawCoverHintsAt(b, ov.hover);
      }
    }
  }

  /* ---------------- 单位层 ---------------- */

  function drawUnitIcon(c, kind, cx, cy, r) {
    c.save();
    c.fillStyle = '#f8fafc';
    c.strokeStyle = '#f8fafc';
    c.lineWidth = Math.max(1.5, r * 0.18);
    c.lineCap = 'round';
    c.lineJoin = 'round';

    if (kind === 'assault') {
      // 双 V 尖兵徽章
      c.beginPath();
      c.moveTo(cx - r * 0.58, cy + r * 0.12);
      c.lineTo(cx, cy - r * 0.56);
      c.lineTo(cx + r * 0.58, cy + r * 0.12);
      c.moveTo(cx - r * 0.44, cy + r * 0.54);
      c.lineTo(cx, cy + r * 0.04);
      c.lineTo(cx + r * 0.44, cy + r * 0.54);
      c.stroke();
    } else if (kind === 'medic') {
      // 医疗粗十字
      const t = r * 0.34;
      const l = r * 0.68;
      c.fillRect(cx - t / 2, cy - l, t, l * 2);
      c.fillRect(cx - l, cy - t / 2, l * 2, t);
    } else if (kind === 'sniper' || kind === 'marksman') {
      // 瞄准十字倍镜
      c.beginPath();
      c.arc(cx, cy, r * 0.48, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.moveTo(cx, cy - r * 0.78);
      c.lineTo(cx, cy - r * 0.24);
      c.moveTo(cx, cy + r * 0.24);
      c.lineTo(cx, cy + r * 0.78);
      c.moveTo(cx - r * 0.78, cy);
      c.lineTo(cx - r * 0.24, cy);
      c.moveTo(cx + r * 0.24, cy);
      c.lineTo(cx + r * 0.78, cy);
      c.stroke();
    } else if (kind === 'heavy') {
      // 重装盾牌六边形
      c.beginPath();
      c.moveTo(cx, cy - r * 0.68);
      c.lineTo(cx + r * 0.58, cy - r * 0.34);
      c.lineTo(cx + r * 0.5, cy + r * 0.28);
      c.lineTo(cx, cy + r * 0.72);
      c.lineTo(cx - r * 0.5, cy + r * 0.28);
      c.lineTo(cx - r * 0.58, cy - r * 0.34);
      c.closePath();
      c.stroke();
    } else {
      // 步枪兵：菱形核心
      c.beginPath();
      c.moveTo(cx, cy - r * 0.6);
      c.lineTo(cx + r * 0.56, cy);
      c.lineTo(cx, cy + r * 0.6);
      c.lineTo(cx - r * 0.56, cy);
      c.closePath();
      c.fill();
    }
    c.restore();
  }

  function drawUnits(b) {
    const size = state.cell;
    const t = store.getTransient();
    const list = b.units.filter((u) => {
      if (u.team === TEAM.PLAYER) return u.alive || state.overrides.alpha.has(u.id);
      if (!u.alive && !state.overrides.alpha.has(u.id)) return false;
      return isVisible(u.x, u.y) || isEnemyKnown(u.id) || state.overrides.alpha.has(u.id);
    });

    list.sort((p, q) => {
      const pp = state.overrides.pos.get(p.id) ?? p;
      const qq = state.overrides.pos.get(q.id) ?? q;
      return pp.y - qq.y || pp.x - qq.x;
    });

    // 选中单位所在格也显示掩体盾牌提示
    const selUnit = b.units.find((u) => u.id === t.selectedUnitId && u.alive);
    if (selUnit && !state.overrides.pos.has(selUnit.id)) {
      drawCoverHintsAt(b, selUnit);
    }

    for (const u of list) {
      const pos = state.overrides.pos.get(u.id) ?? { x: u.x, y: u.y };
      const { px, py } = cellCenter(pos.x, pos.y);
      const hp = state.overrides.hp.get(u.id) ?? u.hp;
      const alpha = state.overrides.alpha.get(u.id) ?? 1;
      const isPlayer = u.team === TEAM.PLAYER;
      const r = size * 0.35;
      const cy = py - size * 0.04;
      const portraitImg = assets.getPortrait(u.kind);

      ctx.save();
      ctx.globalAlpha = alpha;

      // 地面柔影
      ctx.fillStyle = 'rgba(0, 0, 0, 0.54)';
      ctx.beginPath();
      ctx.ellipse?.(px, cy + r * 0.78, r * 1.04, r * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();

      // 选中单位发光战术光环
      if (isPlayer && t.selectedUnitId === u.id && u.alive) {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.38)';
        ctx.lineWidth = Math.max(4.5, size * 0.1);
        ctx.beginPath();
        ctx.arc(px, cy, r + size * 0.06, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = '#e0f2fe';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(px, cy, r + size * 0.06, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 战术头像圆兵牌（高对比蓝/红/金阵营环）
      const ringColor = isPlayer ? '#38bdf8' : u.elite ? '#fbbf24' : '#ef4444';
      const darkRim = isPlayer ? '#0c4a6e' : u.elite ? '#78350f' : '#7f1d1d';

      ctx.fillStyle = darkRim;
      ctx.beginPath();
      ctx.arc(px, cy, r * 1.06, 0, Math.PI * 2);
      ctx.fill();

      if (portraitImg) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, cy, r * 0.94, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(portraitImg, px - r * 0.96, cy - r * 0.96, r * 1.92, r * 1.92);
        ctx.restore();
      } else {
        const bodyColor = isPlayer ? COLORS.player : u.elite ? COLORS.elite : COLORS.enemy;
        ctx.fillStyle = bodyColor;
        ctx.beginPath();
        ctx.arc(px, cy, r * 0.94, 0, Math.PI * 2);
        ctx.fill();
        drawUnitIcon(ctx, u.kind, px, cy, r * 0.82);
      }

      ctx.strokeStyle = ringColor;
      ctx.lineWidth = Math.max(2, size * 0.048);
      ctx.beginPath();
      ctx.arc(px, cy, r * 0.98, 0, Math.PI * 2);
      ctx.stroke();

      // 精英外金环
      if (!isPlayer && u.elite) {
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(px, cy, r * 1.15, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 行动点耗尽：压暗提示
      if (isPlayer && u.alive && u.ap <= 0) {
        ctx.fillStyle = 'rgba(8, 12, 18, 0.56)';
        ctx.beginPath();
        ctx.arc(px, cy, r * 1.04, 0, Math.PI * 2);
        ctx.fill();
      }

      // 分段血条
      const barW = size * 0.78;
      const barH = Math.max(4, Math.floor(size * 0.1));
      const barX = px - barW / 2;
      const barY = py + size * 0.34;
      const ratio = Math.max(0, Math.min(1, hp / u.maxHp));

      ctx.fillStyle = COLORS.hpBack;
      roundRect(ctx, barX - 1, barY - 1, barW + 2, barH + 2, 2);
      ctx.fill();

      ctx.fillStyle = ratio > 0.6 ? COLORS.hpGreen : ratio > 0.3 ? COLORS.hpAmber : COLORS.hpRed;
      if (ratio > 0) {
        ctx.fillRect(barX, barY, barW * ratio, barH);
      }

      // 血条格段细线（超过 12 HP 时按 2 HP 一格，避免过密）
      const step = u.maxHp > 10 ? 2 : 1;
      ctx.strokeStyle = 'rgba(6, 10, 16, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let h = step; h < u.maxHp; h += step) {
        const sx = barX + (barW * h) / u.maxHp;
        ctx.moveTo(sx, barY);
        ctx.lineTo(sx, barY + barH);
      }
      ctx.stroke();

      // 玩家单位：血条下方极细 AP 蓝条
      if (isPlayer && u.alive) {
        const apRatio = Math.max(0, Math.min(1, u.ap / Math.max(1, u.maxAp)));
        const apY = barY + barH + 2;
        ctx.fillStyle = 'rgba(6, 10, 16, 0.75)';
        ctx.fillRect(barX, apY, barW, 2);
        ctx.fillStyle = COLORS.apBar;
        ctx.fillRect(barX, apY, barW * apRatio, 2);
      }

      // 状态指示胶囊点
      if (u.statuses.length > 0) {
        u.statuses.forEach((s, k) => {
          const sx = px - size * 0.32 + k * size * 0.16;
          const sy = py - size * 0.34;
          ctx.fillStyle = 'rgba(8, 12, 18, 0.85)';
          ctx.beginPath();
          ctx.arc(sx, sy, size * 0.08, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = s.id === 'suppressed' ? '#fbbf24' : s.id === 'marked' ? '#ff6b5a' : '#ef4444';
          ctx.beginPath();
          ctx.arc(sx, sy, size * 0.055, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // 敌人 AI 状态胶囊徽标
      if (!isPlayer && u.ai && u.alive) {
        const mark =
          u.ai.state === AI_STATE.PATROL
            ? ''
            : u.ai.state === AI_STATE.RETREAT
              ? '撤'
              : u.ai.state === AI_STATE.SEARCH
                ? '?'
                : '!';
        if (mark) {
          const bx = px + size * 0.32;
          const by = py - size * 0.32;
          const br = Math.max(7, size * 0.15);
          ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = u.ai.state === AI_STATE.RETREAT ? '#5eead4' : '#fbbf24';
          ctx.lineWidth = 1.4;
          ctx.stroke();

          ctx.fillStyle = u.ai.state === AI_STATE.RETREAT ? '#99f6e4' : '#fde68a';
          ctx.font = `700 ${Math.max(10, Math.floor(size * 0.22))}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(mark, bx, by + 0.5);
        }
      }

      ctx.restore();
    }
  }

  /* ---------------- 战场浮动提示：悬停敌人命中率气泡 ---------------- */

  function drawHoverBadge(b) {
    const ov = state.overlay;
    if (!ov.hover || !ov.targets || ov.targets.length === 0) return;

    const u = b.units.find((x) => x.alive && x.x === ov.hover.x && x.y === ov.hover.y);
    if (!u || u.team === TEAM.PLAYER) return;
    if (!isVisible(u.x, u.y) && !isEnemyKnown(u.id)) return;

    const info = ov.targets.find((t) => t.unitId === u.id);
    if (!info) return;

    const { px, py } = cellCenter(u.x, u.y);
    const text = info.ok
      ? `${info.chance}%${info.flanked ? ' 侧袭' : info.cover === 'full' ? ' 全掩' : info.cover === 'half' ? ' 半掩' : ''}`
      : info.reason === 'NO_LOS'
        ? '无视线'
        : '超射程';

    ctx.save();
    const fontSize = Math.max(11, Math.min(13, Math.floor(state.cell * 0.24)));
    ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
    const padX = 8;
    const textW = ctx.measureText?.(text)?.width ?? text.length * 8;
    const boxW = textW + padX * 2;
    const boxH = fontSize + 10;
    const bx = Math.max(8, Math.min(state.cssW - boxW - 8, px - boxW / 2));
    const by = Math.max(58, py - state.cell * 0.55 - boxH);

    ctx.fillStyle = 'rgba(11, 16, 25, 0.94)';
    roundRect(ctx, bx, by, boxW, boxH, 6);
    ctx.fill();
    ctx.strokeStyle = info.ok ? (info.flanked ? '#fbbf24' : '#f87171') : '#64748b';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = info.ok ? (info.flanked ? '#fde68a' : '#fecaca') : '#94a3b8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + boxW / 2, by + boxH / 2 + 0.5);
    ctx.restore();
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
      ctx.arc(px - size * 0.12, py - size * 0.06, size * 0.36, 0, Math.PI * 2);
      ctx.arc(px + size * 0.14, py + size * 0.08, size * 0.3, 0, Math.PI * 2);
      ctx.arc(px, py + size * 0.12, size * 0.28, 0, Math.PI * 2);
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
        ctx.strokeStyle = 'rgba(255, 224, 138, 0.35)';
        ctx.lineWidth = (s.width ?? 2) * 2.5;
        ctx.beginPath();
        ctx.moveTo(from.px, from.py);
        ctx.lineTo(to.px, to.py);
        ctx.stroke();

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
        ctx.font = `700 ${Math.max(13, Math.floor(state.cell * 0.32))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = 'rgba(6, 10, 16, 0.85)';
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
    ctx.fillStyle = 'rgba(186, 214, 248, 0.45)';
    ctx.font = `${Math.max(9, Math.floor(size * 0.2))}px monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        ctx.fillText(`${x},${y}`, state.originX + x * size + 3, state.originY + y * size + 2);
      }
    }
  }

  /* ---------------- 主绘制 ---------------- */

  function render() {
    state.rafId = 0;
    const b = store.get().battle;
    if (!b) {
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
      drawBackdrop(ctx, state.cssW / 2, state.cssH / 2, Math.min(state.cssW, state.cssH) * 0.6);
      return;
    }

    layoutBoard(b);
    updateVision();
    drawTerrain(b);

    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.cssW, state.cssH);
    ctx.drawImage(terrain, 0, 0, state.cssW, state.cssH);

    drawOverlay(b);
    drawSmoke(b);
    drawUnits(b);
    drawFog(b);
    drawSprites();
    drawHoverBadge(b);
    drawDebug(b);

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

  function tick() {
    requestRender();
  }

  function invalidateTerrain() {
    state.boardLayoutKey = '';
    state.terrainKey = '';
    requestRender();
  }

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

/** 供面板显示的兵种说明 */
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
