/**
 * 暗夜水墨仙侠 Canvas 2D 渲染器（复刻效果图：灵墨玄金古石战场 + 山海经精灵 + 水墨法宝特效）。
 */

import { WORLD, TREASURES } from '../config.js';
import { createAssetBank } from './assets.js';

function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  const assets = createAssetBank();
  let cssW = 1280;
  let cssH = 720;
  let dpr = 1;

  // 离屏预渲染古石灵脉战场（静态仅画一次，主循环零开销）
  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = WORLD.w;
  bgCanvas.height = WORLD.h;
  buildCourtyardBg(bgCanvas.getContext('2d'));

  // 离屏预绘三阶高精度立体古剑精灵（Lv1-2 青霜灵剑 / Lv3-4 玄冰太虚剑 / Lv5 万剑归宗鎏金仙剑）
  const swordSprites = [buildSwordSprite(0), buildSwordSprite(1), buildSwordSprite(2)];

  function buildSwordSprite(tier) {
    const c = document.createElement('canvas');
    c.width = 180;
    c.height = 64;
    const g = c.getContext('2d');
    const cy = 32;

    const palette =
      tier === 2
        ? { glow: 'rgba(245, 201, 106, 0.72)', bladeHi: '#fffbeb', bladeMid: '#fde047', bladeLo: '#b45309', gem: '#67e8f9', tassel: '#fb7185' }
        : tier === 1
          ? { glow: 'rgba(56, 189, 248, 0.72)', bladeHi: '#f0fdfa', bladeMid: '#67e8f9', bladeLo: '#0369a1', gem: '#fde047', tassel: '#38bdf8' }
          : { glow: 'rgba(103, 232, 249, 0.58)', bladeHi: '#ecfeff', bladeMid: '#5eead4', bladeLo: '#0f766e', gem: '#f5c96a', tassel: '#f87171' };

    // 外层剑气辉光
    g.save();
    g.shadowColor = palette.glow;
    g.shadowBlur = 16;

    // 剑刃上半受光面（立体斜面）
    g.fillStyle = palette.bladeHi;
    g.beginPath();
    g.moveTo(172, cy);
    g.lineTo(140, cy - 9.5);
    g.lineTo(54, cy - 7);
    g.lineTo(54, cy);
    g.closePath();
    g.fill();

    // 剑刃下半阴影面（深色立体折面）
    g.fillStyle = palette.bladeLo;
    g.beginPath();
    g.moveTo(172, cy);
    g.lineTo(140, cy + 9.5);
    g.lineTo(54, cy + 7);
    g.lineTo(54, cy);
    g.closePath();
    g.fill();

    // 中部灵气光晕
    const midGrad = g.createLinearGradient(54, cy, 170, cy);
    midGrad.addColorStop(0, palette.bladeMid);
    midGrad.addColorStop(0.7, palette.bladeHi);
    midGrad.addColorStop(1, '#ffffff');
    g.fillStyle = midGrad;
    g.beginPath();
    g.moveTo(170, cy);
    g.lineTo(138, cy - 4.5);
    g.lineTo(56, cy - 3);
    g.lineTo(56, cy + 3);
    g.lineTo(138, cy + 4.5);
    g.closePath();
    g.fill();
    g.restore();

    // 剑脊白炽高光线 + 符文刻点
    g.strokeStyle = '#ffffff';
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(58, cy);
    g.lineTo(164, cy);
    g.stroke();

    g.strokeStyle = 'rgba(10, 22, 34, 0.55)';
    g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(172, cy);
    g.lineTo(140, cy - 9.5);
    g.lineTo(54, cy - 7);
    g.lineTo(54, cy + 7);
    g.lineTo(140, cy + 9.5);
    g.closePath();
    g.stroke();

    // 镂空鎏金云纹剑格
    const goldGrad = g.createLinearGradient(46, cy - 16, 62, cy + 16);
    goldGrad.addColorStop(0, '#fef3c7');
    goldGrad.addColorStop(0.5, '#f5c96a');
    goldGrad.addColorStop(1, '#92400e');
    g.fillStyle = goldGrad;
    g.strokeStyle = '#1e1408';
    g.lineWidth = 1.4;
    g.beginPath();
    g.moveTo(60, cy - 5);
    g.quadraticCurveTo(54, cy - 18, 44, cy - 15);
    g.quadraticCurveTo(50, cy - 8, 48, cy);
    g.quadraticCurveTo(50, cy + 8, 44, cy + 15);
    g.quadraticCurveTo(54, cy + 18, 60, cy + 5);
    g.closePath();
    g.fill();
    g.stroke();

    // 剑格中央灵玉宝石
    g.fillStyle = palette.gem;
    g.beginPath();
    g.arc(54, cy, 3.6, 0, Math.PI * 2);
    g.fill();

    // 缠丝剑柄
    g.fillStyle = '#1e293b';
    g.fillRect(24, cy - 3.6, 25, 7.2);
    g.strokeStyle = '#f5c96a';
    g.lineWidth = 1.2;
    for (let x = 28; x <= 44; x += 5) {
      g.beginPath();
      g.moveTo(x, cy - 3.6);
      g.lineTo(x + 3, cy + 3.6);
      g.stroke();
    }

    // 鎏金剑首与飘逸剑穗
    g.fillStyle = goldGrad;
    g.beginPath();
    g.arc(22, cy, 5, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#1e1408';
    g.lineWidth = 1.2;
    g.stroke();

    g.strokeStyle = palette.tassel;
    g.lineWidth = 2.4;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(17, cy);
    g.quadraticCurveTo(10, cy - 5, 3, cy - 2);
    g.moveTo(17, cy + 1);
    g.quadraticCurveTo(9, cy + 5, 4, cy + 4);
    g.stroke();

    return c;
  }

  function buildCourtyardBg(g) {
    const W = WORLD.w;
    const H = WORLD.h;

    // 1) 深玄墨底色渐变
    const base = g.createRadialGradient(W * 0.5, H * 0.5, 120, W * 0.5, H * 0.5, W * 0.72);
    base.addColorStop(0, '#131d2f');
    base.addColorStop(0.6, '#0d1422');
    base.addColorStop(1, '#070b14');
    g.fillStyle = base;
    g.fillRect(0, 0, W, H);

    // 2) 古石地砖（84px 见方，带明暗石纹、青苔与裂缝）
    const T = 84;
    for (let ty = 0; ty * T < H; ty++) {
      for (let tx = 0; tx * T < W; tx++) {
        const ox = tx * T;
        const oy = ty * T;
        const h = hash2(tx, ty);
        const shade = ((tx + ty) & 1) ? 0.025 : -0.02;
        g.fillStyle = shade > 0 ? `rgba(148, 178, 214, ${(shade + h * 0.03).toFixed(3)})` : `rgba(0, 0, 0, ${(-shade + h * 0.04).toFixed(3)})`;
        g.fillRect(ox + 1, oy + 1, T - 2, T - 2);

        g.strokeStyle = 'rgba(4, 8, 16, 0.55)';
        g.lineWidth = 1.5;
        g.strokeRect(ox + 0.5, oy + 0.5, T - 1, T - 1);

        // 内高光边
        g.strokeStyle = 'rgba(130, 168, 210, 0.06)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(ox + 3, oy + T - 3);
        g.lineTo(ox + 3, oy + 3);
        g.lineTo(ox + T - 3, oy + 3);
        g.stroke();

        // 青苔与裂痕点缀
        if (h < 0.2) {
          g.fillStyle = `rgba(38, 130, 102, ${(0.08 + h * 0.35).toFixed(3)})`;
          g.beginPath();
          g.ellipse(ox + T * (0.25 + h * 2), oy + T * (0.3 + h), 14 + h * 35, 9 + h * 18, h * 6, 0, Math.PI * 2);
          g.fill();
        } else if (h > 0.72 && h < 0.85) {
          g.strokeStyle = 'rgba(4, 7, 14, 0.55)';
          g.lineWidth = 1.3;
          g.beginPath();
          g.moveTo(ox + 12, oy + (ty & 1 ? 16 : 64));
          g.lineTo(ox + 38, oy + 42);
          g.lineTo(ox + 70, oy + (ty & 1 ? 58 : 22));
          g.stroke();
        }
      }
    }

    // 3) 发光翡翠灵脉地裂（暗夜微青流光）
    const veins = [
      [[180, 260], [520, 410], [880, 320], [1260, 560], [1640, 440], [2020, 620]],
      [[240, 1180], [660, 980], [1080, 1080], [1500, 860], [1940, 1060]],
      [[840, 140], [960, 520], [1160, 820], [1040, 1320]],
    ];
    for (const pts of veins) {
      g.save();
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2;
        const my = (pts[i][1] + pts[i + 1][1]) / 2;
        g.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      const last = pts[pts.length - 1];
      g.lineTo(last[0], last[1]);

      g.strokeStyle = 'rgba(52, 211, 153, 0.08)';
      g.lineWidth = 18;
      g.stroke();
      g.strokeStyle = 'rgba(103, 232, 249, 0.16)';
      g.lineWidth = 5;
      g.stroke();
      g.strokeStyle = 'rgba(186, 248, 255, 0.32)';
      g.lineWidth = 1.6;
      g.stroke();
      g.restore();
    }

    // 4) 刻蚀太极八卦古石阵（中央主阵 + 四隅副阵）
    const arrays = [
      [W * 0.5, H * 0.5, 220, '103, 232, 249', 0.24],
      [W * 0.22, H * 0.28, 125, '245, 201, 106', 0.16],
      [W * 0.78, H * 0.28, 125, '192, 132, 252', 0.16],
      [W * 0.22, H * 0.74, 125, '52, 211, 153', 0.16],
      [W * 0.78, H * 0.74, 125, '251, 146, 60', 0.16],
    ];
    for (const [cx, cy, R, rgb, alpha] of arrays) {
      drawCarvedBagua(g, cx, cy, R, rgb, alpha);
    }

    // 5) 场地四周暗墨边界结界
    g.strokeStyle = 'rgba(245, 201, 106, 0.35)';
    g.lineWidth = 3;
    g.strokeRect(18, 18, W - 36, H - 36);
    g.strokeStyle = 'rgba(103, 232, 249, 0.18)';
    g.lineWidth = 1.5;
    g.strokeRect(28, 28, W - 56, H - 56);
  }

  function drawCarvedBagua(g, cx, cy, R, rgb, alpha) {
    g.save();
    g.strokeStyle = `rgba(${rgb}, ${alpha})`;
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, R, 0, Math.PI * 2);
    g.stroke();

    g.strokeStyle = `rgba(${rgb}, ${alpha * 0.72})`;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(cx, cy, R * 0.78, 0, Math.PI * 2);
    g.stroke();

    // 八卦八边形与卦象刻纹
    g.beginPath();
    for (let i = 0; i <= 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const x = cx + Math.cos(a) * R * 0.92;
      const y = cy + Math.sin(a) * R * 0.92;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      g.save();
      g.translate(cx + Math.cos(a) * R * 0.85, cy + Math.sin(a) * R * 0.85);
      g.rotate(a + Math.PI / 2);
      g.strokeStyle = `rgba(${rgb}, ${alpha * 0.85})`;
      g.lineWidth = 2;
      for (let bar = -1; bar <= 1; bar++) {
        const y = bar * 5;
        if ((i + bar) % 2 === 0) {
          g.beginPath();
          g.moveTo(-10, y);
          g.lineTo(10, y);
          g.stroke();
        } else {
          g.beginPath();
          g.moveTo(-10, y);
          g.lineTo(-2, y);
          g.moveTo(2, y);
          g.lineTo(10, y);
          g.stroke();
        }
      }
      g.restore();
    }

    // 中心阴阳圆
    g.strokeStyle = `rgba(${rgb}, ${alpha * 0.65})`;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(cx, cy, R * 0.34, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    cssW = Math.max(320, Math.floor(rect.width || window.innerWidth));
    cssH = Math.max(240, Math.floor(rect.height || window.innerHeight));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    return { w: cssW, h: cssH };
  }

  function drawHero(st, x, y, alpha = 1) {
    const p = st.player;
    const h = st.hero;
    const t = st.elapsed;
    const f = p.faceX >= 0 ? 1 : -1;
    const heroImg = assets.getHeroSprite(h.id);
    const bob = p.moving ? Math.sin(p.walkPhase) * 3 : Math.sin(t * 3.2) * 2.2;
    const lean = (p.moving ? 0.06 : 0) + (p.castAnim ?? 0) * 0.09;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);

    // 1) 地面立体接触投影 + 2.5D 透视旋转仙气阵环 + 脚下御剑/祥云台
    ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
    ctx.beginPath();
    ctx.ellipse(0, 26, 30, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(0, 22);
    ctx.scale(1, 0.38);
    ctx.rotate(t * 1.15);
    ctx.strokeStyle = h.glow;
    ctx.lineWidth = 2.6;
    ctx.setLineDash([14, 8]);
    ctx.beginPath();
    ctx.arc(0, 0, 38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // 脚下御风灵云与本命御行巨剑（让 2.5D 厚涂修士有仙人御空腾云质感）
    const cloudGrad = ctx.createRadialGradient(0, 18 + bob * 0.4, 4, 0, 18 + bob * 0.4, 34);
    cloudGrad.addColorStop(0, h.glow);
    cloudGrad.addColorStop(0.55, 'rgba(15, 28, 42, 0.48)');
    cloudGrad.addColorStop(1, 'rgba(15, 28, 42, 0)');
    ctx.fillStyle = cloudGrad;
    ctx.beginPath();
    ctx.ellipse(0, 18 + bob * 0.4, 34, 13, 0, 0, Math.PI * 2);
    ctx.fill();

    if (h.id === 'sword') {
      ctx.save();
      ctx.translate(0, 20 + bob * 0.4);
      ctx.scale(f, 0.65);
      ctx.drawImage(swordSprites[1], -36, -11, 72, 22);
      ctx.restore();
    }

    // 2) 背后双翼悬浮的待发立体仙剑（左右对称展翼，绝不遮挡头部与发冠）
    if (alpha >= 0.99 && (h.id === 'sword' || (st.treasures.sword ?? 0) > 0)) {
      const swLv = Math.max(1, st.treasures.sword ?? 1);
      const wingPairs = swLv >= 4 ? 2 : 1;
      const sp = swordSprites[swLv >= 5 ? 2 : swLv >= 3 ? 1 : 0];
      for (let pair = 0; pair < wingPairs; pair++) {
        for (const side of [-1, 1]) {
          const hx = side * (28 + pair * 14);
          const hy = -22 + pair * 8 + Math.sin(t * 4.5 + pair * 1.6 + side) * 3.5;
          ctx.save();
          ctx.translate(hx, hy);
          ctx.rotate(-Math.PI / 2 + side * (0.34 + pair * 0.22));
          ctx.drawImage(sp, -26, -9, 52, 18);
          ctx.restore();
        }
      }
    }

    // 3) 2.5D 高精国风厚涂透明修士本体（与六大山海经妖兽 100% 同规格厚涂画风！）
    ctx.save();
    ctx.translate(0, -14 + bob);
    ctx.scale(f, 1);
    ctx.rotate(lean);
    if (heroImg) {
      if (p.hitFlash > 0) ctx.filter = 'brightness(2.2) contrast(1.15)';
      ctx.drawImage(heroImg, -42, -46, 84, 84);
      ctx.filter = 'none';
    } else {
      ctx.fillStyle = h.robeMain;
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 脚下前层流光云气轻拂衣摆
    ctx.save();
    ctx.strokeStyle = h.accent;
    ctx.globalAlpha = alpha * 0.55;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, 18 + bob * 0.4, 24, 0.25, Math.PI - 0.25);
    ctx.stroke();
    ctx.restore();

    // 4) 角色脚下微缩气血条（仅受伤时显示）
    if (alpha >= 0.99 && p.hp < p.maxHp) {
      const bw = 46;
      const ratio = Math.max(0, p.hp / p.maxHp);
      ctx.fillStyle = 'rgba(6, 10, 18, 0.88)';
      ctx.fillRect(-bw / 2 - 1, 31, bw + 2, 6);
      ctx.fillStyle = ratio > 0.45 ? '#34d399' : '#f87171';
      ctx.fillRect(-bw / 2, 32, bw * ratio, 4);
    }

    ctx.restore();
  }

  function drawMonster(st, m) {
    const img = assets.getMonster(m.type);
    const bob = Math.sin(m.bobPhase) * (m.isBoss ? 3 : 2);
    const sz = m.radius * (m.isBoss ? 2.65 : 2.55);

    ctx.save();
    ctx.translate(m.x, m.y);

    // 妖皇红圈蓄力预警
    if (m.isBoss && m.slamTelegraph > 0) {
      ctx.save();
      ctx.translate(m.slamX - m.x, m.slamY - m.y);
      const prog = 1 - m.slamTelegraph / 1.05;
      ctx.fillStyle = `rgba(239, 68, 68, ${(0.12 + prog * 0.22).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(0, 0, m.slamR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#f87171';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, m.slamR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, m.slamR * prog, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 地面柔影
    ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
    ctx.beginPath();
    ctx.ellipse(0, m.radius * 0.72, m.radius * 0.95, m.radius * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();

    // 精英金环 / 妖皇赤炎环
    if (m.isBoss || m.elite) {
      ctx.strokeStyle = m.isBoss ? 'rgba(248, 113, 113, 0.72)' : 'rgba(245, 201, 106, 0.72)';
      ctx.lineWidth = m.isBoss ? 3 : 2;
      ctx.beginPath();
      ctx.ellipse(0, m.radius * 0.65, m.radius * 1.15, m.radius * 0.46, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 山海经妖兽透明精灵图
    ctx.save();
    ctx.translate(0, bob);
    if (m.face < 0) ctx.scale(-1, 1);
    if (img) {
      if (m.hitFlash > 0) ctx.filter = 'brightness(2.2) contrast(1.2)';
      ctx.drawImage(img, -sz / 2, -sz / 2, sz, sz);
      ctx.filter = 'none';
    } else {
      ctx.fillStyle = m.hitFlash > 0 ? '#ffffff' : m.color;
      ctx.beginPath();
      ctx.arc(0, 0, m.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 受伤血条
    if (!m.isBoss && m.hp < m.maxHp) {
      const bw = Math.max(26, m.radius * 1.3);
      const ratio = Math.max(0, m.hp / m.maxHp);
      ctx.fillStyle = 'rgba(6, 10, 18, 0.85)';
      ctx.fillRect(-bw / 2, -m.radius - 10, bw, 4);
      ctx.fillStyle = m.elite ? '#fbbf24' : '#ef4444';
      ctx.fillRect(-bw / 2, -m.radius - 10, bw * ratio, 4);
    }

    ctx.restore();
  }

  function render(st) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 震屏微偏移
    const sx = st.shake > 0 ? (Math.random() - 0.5) * st.shake * 1.4 : 0;
    const sy = st.shake > 0 ? (Math.random() - 0.5) * st.shake * 1.4 : 0;
    const camX = Math.floor(st.camera.x - sx);
    const camY = Math.floor(st.camera.y - sy);

    // 1) 离屏水墨古石战场（仅裁剪绘制视口范围，性能极高）
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, cssW, cssH);
    const srcX = Math.max(0, camX);
    const srcY = Math.max(0, camY);
    const srcW = Math.min(WORLD.w - srcX, cssW + Math.min(0, camX));
    const srcH = Math.min(WORLD.h - srcY, cssH + Math.min(0, camY));
    if (srcW > 0 && srcH > 0) {
      ctx.drawImage(bgCanvas, srcX, srcY, srcW, srcH, srcX - camX, srcY - camY, srcW, srcH);
    }

    ctx.save();
    ctx.translate(-camX, -camY);

    // 2) 冲击波与地面阵光
    for (const sw of st.shockwaves) {
      const a = Math.max(0, sw.life / sw.maxLife);
      ctx.save();
      ctx.strokeStyle = sw.color;
      ctx.globalAlpha = a * 0.85;
      ctx.lineWidth = 3 + a * 4;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3) 翡翠灵珠 / 灵石 / 仙草 / 聚灵符
    for (const o of st.orbs) {
      if (o.x < camX - 30 || o.x > camX + cssW + 30 || o.y < camY - 30 || o.y > camY + cssH + 30) continue;
      const pulse = 1 + Math.sin(st.elapsed * 7 + o.x * 0.1) * 0.14;
      ctx.save();
      ctx.translate(o.x, o.y);
      if (o.kind === 'xp') {
        const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 11 * pulse);
        g.addColorStop(0, '#ecfdf5');
        g.addColorStop(0.45, '#34d399');
        g.addColorStop(1, 'rgba(52, 211, 153, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, 11 * pulse, 0, Math.PI * 2);
        ctx.fill();
      } else if (o.kind === 'stone') {
        ctx.fillStyle = '#f5c96a';
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, -9);
        ctx.lineTo(7, 0);
        ctx.lineTo(0, 9);
        ctx.lineTo(-7, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (o.kind === 'herb') {
        ctx.fillStyle = '#4ade80';
        ctx.beginPath();
        ctx.arc(0, 0, 8 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-1.5, -5, 3, 10);
        ctx.fillRect(-5, -1.5, 10, 3);
      } else if (o.kind === 'magnet') {
        ctx.strokeStyle = '#67e8f9';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, 10 * pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#e0f2fe';
        ctx.beginPath();
        ctx.arc(0, 0, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 4) 冲遁水墨残影
    for (const af of st.afterimages) {
      drawHero(st, af.x, af.y, (af.life / af.maxLife) * 0.36);
    }

    // 5) 妖兽与玩家按 Y 深度排序绘制（立体感更自然）
    const drawList = [];
    for (const m of st.monsters) {
      if (m.x < camX - 90 || m.x > camX + cssW + 90 || m.y < camY - 90 || m.y > camY + cssH + 90) continue;
      drawList.push({ y: m.y, kind: 'monster', ref: m });
    }
    if (st.player) drawList.push({ y: st.player.y, kind: 'player', ref: st.player });
    drawList.sort((a, b) => a.y - b.y);

    for (const item of drawList) {
      if (item.kind === 'player') drawHero(st, item.ref.x, item.ref.y, 1);
      else drawMonster(st, item.ref);
    }

    // 6) 八卦护灵阵环绕飞符
    const baguaLv = st.treasures.bagua ?? 0;
    if (baguaLv > 0 && st.player) {
      const spec = TREASURES.bagua.levels[baguaLv - 1];
      ctx.save();
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(st.player.x, st.player.y, spec.radius, 0, Math.PI * 2);
      ctx.stroke();

      for (let i = 0; i < spec.orbs; i++) {
        const a = st.baguaAngle + (i / spec.orbs) * Math.PI * 2;
        const ox = st.player.x + Math.cos(a) * spec.radius;
        const oy = st.player.y + Math.sin(a) * spec.radius;
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(a + Math.PI / 2);
        ctx.fillStyle = '#f5c96a';
        ctx.shadowColor = '#34d399';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(0, -11);
        ctx.lineTo(7, 0);
        ctx.lineTo(0, 11);
        ctx.lineTo(-7, 0);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#ecfdf5';
        ctx.beginPath();
        ctx.arc(0, 0, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    // 7) 赤焰水墨半月刀芒
    for (const sl of st.slashes) {
      const a = Math.max(0, sl.life / sl.maxLife);
      ctx.save();
      ctx.translate(sl.x, sl.y);
      ctx.rotate(sl.angle);
      // 墨迹底弧
      ctx.strokeStyle = `rgba(10, 14, 24, ${(a * 0.72).toFixed(3)})`;
      ctx.lineWidth = 24 * a;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, sl.range * 0.82, -sl.arc * 0.5, sl.arc * 0.5);
      ctx.stroke();

      // 赤焰流光主弧
      ctx.strokeStyle = `rgba(251, 146, 60, ${(a * 0.92).toFixed(3)})`;
      ctx.lineWidth = 12 * a;
      ctx.beginPath();
      ctx.arc(0, 0, sl.range * 0.88, -sl.arc * 0.48, sl.arc * 0.48);
      ctx.stroke();

      ctx.strokeStyle = `rgba(254, 243, 199, ${a.toFixed(3)})`;
      ctx.lineWidth = 4 * a;
      ctx.beginPath();
      ctx.arc(0, 0, sl.range * 0.91, -sl.arc * 0.42, sl.arc * 0.42);
      ctx.stroke();
      ctx.restore();
    }

    // 8) 立体太虚古剑 + 三层弯曲水墨剑虹拖尾
    for (const pr of st.projectiles) {
      const lv = pr.lv ?? 1;
      const tier = lv >= 5 ? 2 : lv >= 3 ? 1 : 0;
      const swordImg = swordSprites[tier];
      const swLen = tier === 2 ? 70 : tier === 1 ? 62 : 54;
      const swH = Math.round(swLen * (64 / 180));

      // 8a) 弯曲三层水墨剑虹（按历史轨迹逐段渐粗）
      const tr = pr.trail;
      if (tr && tr.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < tr.length; i++) {
          const frac = i / (tr.length - 1);
          const p0 = tr[i - 1];
          const p1 = tr[i];

          // 浓墨底弧
          ctx.strokeStyle = `rgba(6, 10, 18, ${(frac * 0.65).toFixed(3)})`;
          ctx.lineWidth = 16 * frac;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          // 翡翠青芒 / 鎏金剑虹主尾
          ctx.strokeStyle =
            tier === 2
              ? `rgba(245, 201, 106, ${(frac * 0.82).toFixed(3)})`
              : `rgba(56, 189, 248, ${(frac * 0.82).toFixed(3)})`;
          ctx.lineWidth = 8.5 * frac;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          // 白炽剑心细流
          ctx.strokeStyle = `rgba(240, 253, 250, ${(frac * 0.95).toFixed(3)})`;
          ctx.lineWidth = 2.6 * frac;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 8b) 预绘高精度立体古剑本体
      ctx.save();
      ctx.translate(pr.x, pr.y);
      ctx.rotate(pr.angle);
      ctx.drawImage(swordImg, -swLen * 0.62, -swH / 2, swLen, swH);
      ctx.restore();
    }

    // 8.5) 命中斜向斩痕与十字剑花爆发
    for (const hs of st.hitSlashes ?? []) {
      const a = Math.max(0, hs.life / hs.maxLife);
      const grow = 1 + (1 - a) * 0.35;
      ctx.save();
      ctx.translate(hs.x, hs.y);
      ctx.rotate(hs.angle);
      ctx.globalAlpha = a;

      // 墨迹斩口
      ctx.strokeStyle = 'rgba(5, 8, 16, 0.8)';
      ctx.lineWidth = 8 * a * hs.scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-26 * grow * hs.scale, 0);
      ctx.lineTo(26 * grow * hs.scale, 0);
      ctx.stroke();

      // 发光剑气斩痕
      ctx.strokeStyle = hs.color;
      ctx.lineWidth = 4 * a * hs.scale;
      ctx.beginPath();
      ctx.moveTo(-28 * grow * hs.scale, 0);
      ctx.lineTo(28 * grow * hs.scale, 0);
      ctx.stroke();

      // 炽白十字剑花星芒
      ctx.fillStyle = '#ffffff';
      const star = 11 * a * hs.scale;
      ctx.beginPath();
      ctx.moveTo(0, -star);
      ctx.lineTo(star * 0.25, -star * 0.25);
      ctx.lineTo(star, 0);
      ctx.lineTo(star * 0.25, star * 0.25);
      ctx.lineTo(0, star);
      ctx.lineTo(-star * 0.25, star * 0.25);
      ctx.lineTo(-star, 0);
      ctx.lineTo(-star * 0.25, -star * 0.25);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 9) 多段分叉紫霄天雷
    for (const ln of st.lightnings) {
      const a = Math.max(0, ln.life / ln.maxLife);
      const mainPts = ln.main ?? [{ x: ln.x, y: ln.y - 320 }, { x: ln.x, y: ln.y }];
      const branches = ln.branches ?? [];

      const drawBolt = (pts, width, col) => {
        if (pts.length < 2) return;
        ctx.strokeStyle = col;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      };

      ctx.save();
      // 落雷地面电域焦光
      const rg = ctx.createRadialGradient(ln.x, ln.y, 4, ln.x, ln.y, ln.radius);
      rg.addColorStop(0, `rgba(245, 208, 254, ${(a * 0.55).toFixed(3)})`);
      rg.addColorStop(0.55, `rgba(168, 85, 247, ${(a * 0.28).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(168, 85, 247, 0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(ln.x, ln.y, ln.radius, 0, Math.PI * 2);
      ctx.fill();

      // 主雷干三层辉光
      drawBolt(mainPts, 16 * a, `rgba(168, 85, 247, ${(a * 0.45).toFixed(3)})`);
      drawBolt(mainPts, 7 * a, `rgba(216, 180, 254, ${(a * 0.92).toFixed(3)})`);
      drawBolt(mainPts, 2.8 * a, `rgba(255, 251, 235, ${a.toFixed(3)})`);

      // 锯齿分叉支雷
      for (const br of branches) {
        drawBolt(br, 6 * a, `rgba(168, 85, 247, ${(a * 0.5).toFixed(3)})`);
        drawBolt(br, 2.2 * a, `rgba(245, 243, 255, ${(a * 0.9).toFixed(3)})`);
      }
      ctx.restore();
    }

    // 10) 粒子碎屑
    for (const pt of st.particles) {
      ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 11) 伤害与暴击飘字
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const tx of st.texts) {
      const a = Math.max(0, tx.life / tx.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = `700 ${Math.round(14 * tx.scale)}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.fillStyle = 'rgba(5, 8, 16, 0.85)';
      ctx.fillText(tx.text, tx.x + 1, tx.y + 1);
      ctx.fillStyle = tx.color;
      ctx.fillText(tx.text, tx.x, tx.y);
      ctx.restore();
    }

    ctx.restore();

    // 12) 屏幕边缘水墨暗角
    const vig = ctx.createRadialGradient(cssW / 2, cssH / 2, Math.min(cssW, cssH) * 0.36, cssW / 2, cssH / 2, Math.max(cssW, cssH) * 0.72);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, 'rgba(4, 7, 14, 0.52)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, cssW, cssH);

    ctx.restore();
  }

  return {
    resize,
    render,
    get size() {
      return { w: cssW, h: cssH };
    },
  };
}
