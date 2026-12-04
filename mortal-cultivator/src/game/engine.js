/**
 * 《凡人修仙录 · 实时版》纯无头实时割草核心引擎（零 DOM 依赖）。
 *
 * 职责：
 *  - 维护完整对局状态（玩家、4 法宝、妖兽、妖皇 Boss、弹道/刀芒/天雷、灵珠/灵石/灵草、粒子与飘字）；
 *  - 固定步长安全更新 step(dt, input, viewport)，dt 严格钳制 ≤ 0.05s；
 *  - 通过 callbacks 向表现层/音效层广播低频事件（onSound / onBanner / onLevelUp / onGameOver）。
 */

import { WORLD, HEROES, TREASURES, PERKS, MONSTERS, DASH, LIMITS } from '../config.js';
import { xpForLevel, realmForLevel, rollLevelChoices } from './progression.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function distSq(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

export function createEngine({ saveData, callbacks = {}, rand = Math.random } = {}) {
  let uid = 0;

  const state = {
    phase: 'title', // 'title' | 'playing' | 'levelup' | 'paused' | 'gameover'
    elapsed: 0,
    kills: 0,
    bossKills: 0,
    stonesEarned: 0,
    combo: 0,
    comboTimer: 0,
    maxCombo: 0,
    shake: 0,
    camera: { x: 0, y: 0 },
    hero: HEROES[0],
    player: null,
    mods: null,
    treasures: {},
    treasureCd: {},
    perkStacks: {},
    level: 1,
    xp: 0,
    xpNeed: xpForLevel(1),
    realm: realmForLevel(1),
    pendingChoices: null,
    monsters: [],
    projectiles: [],
    slashes: [],
    hitSlashes: [],
    lightnings: [],
    shockwaves: [],
    orbs: [],
    particles: [],
    texts: [],
    afterimages: [],
    baguaAngle: 0,
    spawnTimer: 0,
    waveIndex: 1,
    nextBossAt: 75,
    bossId: null,
  };

  function emit(name, payload) {
    callbacks[name]?.(payload);
  }

  function sound(name, extra) {
    callbacks.onSound?.(name, extra);
  }

  function addShake(amount) {
    state.shake = Math.min(12, state.shake + amount);
  }

  function addText(x, y, text, color, scale = 1) {
    if (state.texts.length >= LIMITS.MAX_TEXTS) state.texts.shift();
    state.texts.push({ x, y, vy: -46, text, color, scale, life: 0.72, maxLife: 0.72 });
  }

  function spawnParticles(x, y, color, count = 6, speed = 130, size = 4) {
    for (let i = 0; i < count; i++) {
      if (state.particles.length >= LIMITS.MAX_PARTICLES) state.particles.shift();
      const a = rand() * Math.PI * 2;
      const sp = speed * (0.45 + rand() * 0.85);
      state.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        r: size * (0.65 + rand() * 0.75),
        color,
        life: 0.32 + rand() * 0.28,
        maxLife: 0.6,
      });
    }
  }

  function startRun(heroId = 'sword', viewport = { w: 1280, h: 720 }) {
    const hero = HEROES.find((h) => h.id === heroId) ?? HEROES[0];
    const up = saveData?.upgrades ?? {};

    state.hero = hero;
    state.phase = 'playing';
    state.elapsed = 0;
    state.kills = 0;
    state.bossKills = 0;
    state.stonesEarned = 0;
    state.combo = 0;
    state.comboTimer = 0;
    state.maxCombo = 0;
    state.shake = 0;
    state.level = 1;
    state.xp = 0;
    state.xpNeed = xpForLevel(1);
    state.realm = realmForLevel(1);
    state.pendingChoices = null;

    state.mods = {
      dmg: 1 + (up.atk ?? 0) * 0.06,
      cd: Math.pow(0.96, up.cd ?? 0),
      crit: hero.crit + (up.crit ?? 0) * 0.03,
      critMul: 1.9,
      leech: 0,
      magnet: 1 + (up.mag ?? 0) * 0.25,
      xpGain: 1,
      speed: 1,
      dashCd: 1,
    };

    const maxHp = hero.maxHp + (up.hp ?? 0) * 18;
    state.player = {
      x: WORLD.w / 2,
      y: WORLD.h / 2,
      radius: 19,
      hp: maxHp,
      maxHp,
      faceX: 1,
      faceY: 0,
      aimAngle: 0,
      invTimer: 0.6,
      dashTimer: 0,
      dashCd: 0,
      dashDirX: 1,
      dashDirY: 0,
      walkPhase: 0,
      moving: false,
      hitFlash: 0,
      castAnim: 0,
    };

    state.treasures = { sword: 0, thunder: 0, blade: 0, bagua: 0 };
    state.treasures[hero.starter] = 1;
    state.treasureCd = { sword: 0.2, thunder: 0.4, blade: 0.25, bagua: 0 };
    state.perkStacks = {};

    state.monsters = [];
    state.projectiles = [];
    state.slashes = [];
    state.hitSlashes = [];
    state.lightnings = [];
    state.shockwaves = [];
    state.orbs = [];
    state.particles = [];
    state.texts = [];
    state.afterimages = [];
    state.baguaAngle = 0;
    state.spawnTimer = 0.2;
    state.waveIndex = 1;
    state.nextBossAt = 75;
    state.bossId = null;

    state.camera.x = clamp(state.player.x - viewport.w / 2, 0, Math.max(0, WORLD.w - viewport.w));
    state.camera.y = clamp(state.player.y - viewport.h / 2, 0, Math.max(0, WORLD.h - viewport.h));

    // 开局直接从外围刷出第一小波妖兽，0 秒进入战斗心流
    for (let i = 0; i < 6; i++) spawnMonster('wolf', viewport, false);
    emit('onBanner', { title: `${hero.name} · 入阵斩妖`, sub: '自动御宝斩妖 · 吸取翡翠灵珠突破境界' });
  }

  function findNearestMonster(maxRange = 640) {
    const p = state.player;
    let best = null;
    let bestD2 = maxRange * maxRange;
    for (const m of state.monsters) {
      const d2 = distSq(p.x, p.y, m.x, m.y);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = m;
      }
    }
    return best;
  }

  function tryDash(moveX, moveY) {
    const p = state.player;
    if (!p || state.phase !== 'playing') return false;
    if (p.dashTimer > 0 || p.dashCd > 0) return false;
    let dx = moveX;
    let dy = moveY;
    const len = Math.hypot(dx, dy);
    if (len > 0.15) {
      dx /= len;
      dy /= len;
    } else {
      dx = p.faceX || 1;
      dy = p.faceY || 0;
    }
    p.dashDirX = dx;
    p.dashDirY = dy;
    p.dashTimer = DASH.DURATION;
    p.dashCd = DASH.COOLDOWN * state.mods.dashCd;
    p.invTimer = Math.max(p.invTimer, DASH.DURATION + 0.14);
    sound('dash');
    spawnParticles(p.x, p.y, state.hero.accent, 8, 120, 4);
    return true;
  }

  function rollDamage(base) {
    const crit = rand() < state.mods.crit;
    const val = Math.max(1, Math.round(base * state.mods.dmg * (crit ? state.mods.critMul : 1)));
    return { val, crit };
  }

  function addHitSlash(x, y, angle, color, scale = 1) {
    if (state.hitSlashes.length >= 42) state.hitSlashes.shift();
    state.hitSlashes.push({
      x,
      y,
      angle: angle + (rand() - 0.5) * 0.55,
      color,
      scale,
      life: 0.22,
      maxLife: 0.22,
    });
  }

  function buildLightningPaths(tx, ty) {
    const segs = 8;
    const topX = tx + (rand() - 0.5) * 70;
    const topY = ty - 340;
    const main = [{ x: topX, y: topY }];
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      const jitter = (1 - Math.abs(t - 0.5) * 1.4) * 44;
      main.push({
        x: topX + (tx - topX) * t + (rand() - 0.5) * jitter,
        y: topY + (ty - topY) * t,
      });
    }
    main.push({ x: tx, y: ty });

    const branches = [];
    for (let b = 0; b < 3; b++) {
      const idx = 2 + Math.floor(rand() * (segs - 3));
      const p0 = main[idx];
      const dir = rand() < 0.5 ? -1 : 1;
      const p1 = { x: p0.x + dir * (24 + rand() * 32), y: p0.y + 34 + rand() * 26 };
      const p2 = { x: p1.x + dir * (16 + rand() * 28), y: p1.y + 28 + rand() * 28 };
      branches.push([p0, p1, p2]);
    }
    return { main, branches };
  }

  function damageMonster(m, baseDmg, knockX = 0, knockY = 0, knockForce = 0, hitFx = null) {
    if (!m || m.hp <= 0) return false;
    const { val, crit } = rollDamage(baseDmg);
    m.hp -= val;
    m.hitFlash = 0.12;
    if (knockForce > 0) {
      const resist = m.isBoss ? 0.12 : m.elite ? 0.45 : 1;
      m.vx += knockX * knockForce * resist;
      m.vy += knockY * knockForce * resist;
    }

    if (hitFx) {
      addHitSlash(m.x, m.y, hitFx.angle ?? 0, crit ? '#fde047' : hitFx.color ?? '#67e8f9', crit ? 1.35 : 1);
    }

    addText(
      m.x + (rand() - 0.5) * 18,
      m.y - m.radius - 6,
      crit ? `${val}!` : `${val}`,
      crit ? '#fde047' : '#f1f5f9',
      crit ? 1.25 : 0.95,
    );

    if (crit) {
      sound('crit');
      spawnParticles(m.x, m.y, '#fde047', 6, 150, 3.5);
    } else {
      sound('hit');
    }

    if (m.hp <= 0) {
      onMonsterKilled(m);
      return true;
    }
    return false;
  }

  function spawnOrb(x, y, kind, value) {
    if (state.orbs.length >= LIMITS.MAX_ORBS) {
      // 合并最老的普通灵珠，避免经验蒸发
      const oldest = state.orbs.find((o) => o.kind === 'xp');
      if (oldest && kind === 'xp') {
        oldest.value += value;
        return;
      }
      state.orbs.shift();
    }
    state.orbs.push({ x, y, kind, value, magnet: false, age: 0 });
  }

  function onMonsterKilled(m) {
    state.kills++;
    state.combo++;
    state.comboTimer = 2.6;
    if (state.combo > state.maxCombo) state.maxCombo = state.combo;

    if (state.mods.leech > 0) {
      state.player.hp = Math.min(state.player.maxHp, state.player.hp + state.mods.leech);
    }

    spawnParticles(m.x, m.y, m.color, m.isBoss ? 26 : m.elite ? 14 : 8, m.isBoss ? 240 : 145, m.isBoss ? 6 : 4);
    spawnParticles(m.x, m.y, '#090d16', m.isBoss ? 14 : 5, 90, 5);
    addShake(m.isBoss ? 8 : m.elite ? 2.8 : 0.7);

    // 掉落灵珠 / 灵石 / 仙草
    spawnOrb(m.x, m.y, 'xp', m.xp);
    if (m.isBoss) {
      state.bossKills++;
      state.bossId = null;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        spawnOrb(m.x + Math.cos(a) * 34, m.y + Math.sin(a) * 34, 'stone', 3);
      }
      spawnOrb(m.x, m.y - 20, 'magnet', 1);
      spawnOrb(m.x, m.y + 20, 'herb', 1);
      emit('onBanner', { title: '镇渊妖皇伏诛！', sub: '掉落大量灵石与聚灵宝符' });
      sound('realm');
    } else if (m.elite) {
      spawnOrb(m.x + 12, m.y, 'stone', 2);
      if (rand() < 0.35) spawnOrb(m.x - 12, m.y, 'herb', 1);
    } else {
      if (rand() < 0.04) spawnOrb(m.x + 10, m.y, 'stone', 1);
      else if (rand() < 0.025) spawnOrb(m.x - 10, m.y, 'herb', 1);
      else if (rand() < 0.008) spawnOrb(m.x, m.y + 10, 'magnet', 1);
    }
  }

  function grantXp(amount) {
    state.xp += Math.round(amount * state.mods.xpGain);
    if (state.xp >= state.xpNeed && state.phase === 'playing') {
      state.xp -= state.xpNeed;
      state.level++;
      state.xpNeed = xpForLevel(state.level);

      const newRealm = realmForLevel(state.level);
      if (newRealm.id > state.realm.id) {
        state.realm = newRealm;
        state.player.maxHp += newRealm.hpBonus;
        state.player.hp = state.player.maxHp;
        // 破境冲击波：震飞并重创周围妖兽
        state.shockwaves.push({ x: state.player.x, y: state.player.y, r: 10, maxR: 280, color: newRealm.color, life: 0.45, maxLife: 0.45 });
        for (const m of state.monsters) {
          const dx = m.x - state.player.x;
          const dy = m.y - state.player.y;
          const d = Math.hypot(dx, dy) || 1;
          if (d < 280) damageMonster(m, 45, dx / d, dy / d, 260);
        }
        sound('realm');
        emit('onBanner', { title: `境界突破 · ${newRealm.name}`, sub: `气血上限 +${newRealm.hpBonus}，道体圆满回春！` });
      } else {
        sound('levelup');
      }

      state.pendingChoices = rollLevelChoices(state, rand);
      state.phase = 'levelup';
      emit('onLevelUp', { level: state.level, realm: state.realm, choices: state.pendingChoices });
    }
  }

  function chooseCard(index) {
    if (state.phase !== 'levelup' || !state.pendingChoices) return false;
    const card = state.pendingChoices[index];
    if (!card) return false;

    if (card.kind === 'treasure') {
      state.treasures[card.id] = card.nextLv;
      state.treasureCd[card.id] = Math.min(state.treasureCd[card.id] ?? 0.2, 0.15);
    } else if (card.kind === 'perk') {
      const def = PERKS.find((p) => p.id === card.id);
      if (def) {
        state.perkStacks[card.id] = (state.perkStacks[card.id] ?? 0) + 1;
        def.apply(state.mods, state.player);
      }
    } else if (card.kind === 'heal') {
      state.player.hp = Math.min(state.player.maxHp, state.player.hp + Math.round(state.player.maxHp * 0.5));
      state.stonesEarned += 15;
    }

    state.pendingChoices = null;
    state.phase = 'playing';
    state.player.invTimer = Math.max(state.player.invTimer, 0.55);
    sound('ui');

    // 如果一次吸太多经验够连升，下帧自动继续触发
    if (state.xp >= state.xpNeed) grantXp(0);
    return true;
  }

  /* ---------------- 四大法宝施放 ---------------- */

  function fireSword(lv) {
    const spec = TREASURES.sword.levels[lv - 1];
    const p = state.player;
    const target = findNearestMonster(660);
    const baseA = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.aimAngle;
    const count = spec.count;
    const spread = count <= 1 ? 0 : Math.min(1.5, 0.24 * (count - 1));
    p.castAnim = 1;

    for (let i = 0; i < count; i++) {
      if (state.projectiles.length >= LIMITS.MAX_PROJECTILES) state.projectiles.shift();
      const offset = count === 1 ? 0 : -spread / 2 + (spread * i) / (count - 1);
      const a = baseA + offset;
      const sx = p.x + Math.cos(a) * 24;
      const sy = p.y - 10 + Math.sin(a) * 24;
      state.projectiles.push({
        kind: 'sword',
        lv,
        x: sx,
        y: sy,
        vx: Math.cos(a) * spec.speed,
        vy: Math.sin(a) * spec.speed,
        angle: a,
        dmg: spec.dmg,
        pierce: spec.pierce,
        hitIds: new Set(),
        trail: [{ x: sx, y: sy }],
        life: 1.2,
        color: lv >= 5 ? '#f5c96a' : '#67e8f9',
      });
    }
    spawnParticles(p.x + Math.cos(baseA) * 20, p.y - 8 + Math.sin(baseA) * 20, lv >= 5 ? '#f5c96a' : '#67e8f9', 5, 110, 3);
    sound('sword');
  }

  function fireThunder(lv) {
    const spec = TREASURES.thunder.levels[lv - 1];
    const p = state.player;
    const visible = state.monsters.filter((m) => distSq(p.x, p.y, m.x, m.y) < 560 * 560);
    if (visible.length === 0) return false;
    p.castAnim = 1;

    for (let s = 0; s < spec.strikes; s++) {
      const target = visible[Math.floor(rand() * visible.length)];
      if (!target) continue;
      const bolt = buildLightningPaths(target.x, target.y);
      state.lightnings.push({ x: target.x, y: target.y, radius: spec.radius, main: bolt.main, branches: bolt.branches, life: 0.34, maxLife: 0.34 });
      state.shockwaves.push({ x: target.x, y: target.y, r: 8, maxR: spec.radius, color: '#c084fc', life: 0.3, maxLife: 0.3 });
      spawnParticles(target.x, target.y, '#e9d5ff', 8, 170, 3.5);
      for (const m of state.monsters) {
        if (distSq(target.x, target.y, m.x, m.y) <= (spec.radius + m.radius) ** 2) {
          damageMonster(m, spec.dmg, 0, 0, 0, { angle: Math.PI * 0.5, color: '#c084fc' });
        }
      }
    }
    addShake(1.8);
    sound('thunder');
    return true;
  }

  function fireBlade(lv) {
    const spec = TREASURES.blade.levels[lv - 1];
    const p = state.player;
    const target = findNearestMonster(360);
    const baseA = target ? Math.atan2(target.y - p.y, target.x - p.x) : p.aimAngle;
    const dirs = spec.dual && spec.arc < 3.1 ? [baseA, baseA + Math.PI] : [baseA];
    p.castAnim = 1;

    for (const a of dirs) {
      state.slashes.push({
        x: p.x,
        y: p.y - 6,
        angle: a,
        range: spec.range,
        arc: spec.arc,
        life: 0.26,
        maxLife: 0.26,
        color: '#fb923c',
      });
      spawnParticles(p.x + Math.cos(a) * spec.range * 0.65, p.y - 6 + Math.sin(a) * spec.range * 0.65, '#fb923c', 7, 160, 3.5);
      for (const m of state.monsters) {
        const dx = m.x - p.x;
        const dy = m.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d > spec.range + m.radius) continue;
        let diff = Math.atan2(dy, dx) - a;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        if (Math.abs(diff) <= spec.arc * 0.55) {
          const nx = d > 0.01 ? dx / d : Math.cos(a);
          const ny = d > 0.01 ? dy / d : Math.sin(a);
          damageMonster(m, spec.dmg, nx, ny, spec.knock, { angle: a, color: '#fb923c' });
        }
      }
    }
    addShake(1.4);
    sound('blade');
  }

  function updateBagua(dt, lv) {
    if (lv <= 0) return;
    const spec = TREASURES.bagua.levels[lv - 1];
    state.baguaAngle = (state.baguaAngle + spec.rotSpeed * dt) % (Math.PI * 2);
    const p = state.player;
    for (let i = 0; i < spec.orbs; i++) {
      const a = state.baguaAngle + (i / spec.orbs) * Math.PI * 2;
      const ox = p.x + Math.cos(a) * spec.radius;
      const oy = p.y + Math.sin(a) * spec.radius;
      for (const m of state.monsters) {
        if (m.baguaCd > 0) continue;
        if (distSq(ox, oy, m.x, m.y) <= (17 + m.radius) ** 2) {
          m.baguaCd = 0.28;
          const dx = m.x - p.x;
          const dy = m.y - p.y;
          const d = Math.hypot(dx, dy) || 1;
          damageMonster(m, spec.dmg, dx / d, dy / d, 85);
        }
      }
    }
  }

  /* ---------------- 妖兽与镇渊妖皇生成 ---------------- */

  function pickMonsterType() {
    const t = state.elapsed;
    const r = rand();
    if (t < 28) return r < 0.65 ? 'wolf' : 'spider';
    if (t < 65) return r < 0.4 ? 'wolf' : r < 0.72 ? 'spider' : 'toad';
    if (t < 115) return r < 0.25 ? 'wolf' : r < 0.48 ? 'spider' : r < 0.74 ? 'toad' : 'ghost';
    const list = ['wolf', 'spider', 'toad', 'ghost', 'serpent'];
    return list[Math.floor(rand() * list.length)];
  }

  function spawnMonster(type, viewport, forceBoss = false) {
    if (!forceBoss && state.monsters.length >= LIMITS.MAX_MONSTERS) return null;
    const def = MONSTERS[type] ?? MONSTERS.wolf;
    const p = state.player;
    const rMin = Math.max(viewport.w, viewport.h) * 0.48 + 40;
    const rMax = rMin + 150;
    const a = rand() * Math.PI * 2;
    const dist = rMin + rand() * (rMax - rMin);
    const x = clamp(p.x + Math.cos(a) * dist, 48, WORLD.w - 48);
    const y = clamp(p.y + Math.sin(a) * dist, 48, WORLD.h - 48);

    const timeScale = 1 + state.elapsed * 0.008 + (state.level - 1) * 0.06;
    const elite = !def.isBoss && state.elapsed > 40 && rand() < 0.1;
    const hp = Math.round(def.hp * timeScale * (elite ? 2.2 : 1));
    const dmg = Math.round(def.dmg * (1 + state.elapsed * 0.0025) * (elite ? 1.3 : 1));

    const m = {
      id: ++uid,
      type: def.id,
      name: def.name,
      isBoss: Boolean(def.isBoss),
      elite,
      x,
      y,
      vx: 0,
      vy: 0,
      face: x < p.x ? 1 : -1,
      radius: Math.round(def.radius * (elite ? 1.2 : 1)),
      hp,
      maxHp: hp,
      speed: def.speed * (elite ? 1.08 : 1) * (1 + Math.min(0.35, state.elapsed * 0.0012)),
      dmg,
      xp: Math.round(def.xp * (elite ? 2.5 : 1)),
      color: def.color,
      hitFlash: 0,
      baguaCd: 0,
      bobPhase: rand() * Math.PI * 2,
      // Boss 专属蓄力冲击波计时器
      slamCd: 4.5,
      slamTelegraph: 0,
      slamX: x,
      slamY: y,
      slamR: 138,
    };
    state.monsters.push(m);
    if (m.isBoss) {
      state.bossId = m.id;
      sound('boss');
      emit('onBanner', { title: '警告 · 镇渊妖皇降临', sub: '注意红圈蓄力，善用 Shift 冲遁闪避！' });
    }
    return m;
  }

  /* ---------------- 主循环单帧步进 ---------------- */

  function step(rawDt, input = {}, viewport = { w: 1280, h: 720 }) {
    if (state.phase !== 'playing') return;
    const dt = clamp(rawDt, 0, 0.05);
    state.elapsed += dt;
    state.waveIndex = 1 + Math.floor(state.elapsed / 30);

    const p = state.player;
    p.invTimer = Math.max(0, p.invTimer - dt);
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.hitFlash = Math.max(0, p.hitFlash - dt);
    p.castAnim = Math.max(0, p.castAnim - dt * 5.2);
    state.shake = Math.max(0, state.shake - dt * 24);
    if (state.comboTimer > 0) {
      state.comboTimer -= dt;
      if (state.comboTimer <= 0) state.combo = 0;
    }

    // 1) 玩家移动与冲遁
    let mx = input.moveX ?? 0;
    let my = input.moveY ?? 0;
    const mLen = Math.hypot(mx, my);
    if (mLen > 1) {
      mx /= mLen;
      my /= mLen;
    }

    if (input.dash) tryDash(mx, my);

    if (p.dashTimer > 0) {
      p.dashTimer = Math.max(0, p.dashTimer - dt);
      p.x += p.dashDirX * DASH.SPEED * dt;
      p.y += p.dashDirY * DASH.SPEED * dt;
      state.afterimages.push({ x: p.x, y: p.y, faceX: p.faceX, life: 0.22, maxLife: 0.22 });
    } else if (mLen > 0.08) {
      const spd = state.hero.speed * state.mods.speed;
      p.x += mx * spd * dt;
      p.y += my * spd * dt;
      p.faceX = mx >= 0 ? 1 : -1;
      p.faceY = my;
      p.aimAngle = Math.atan2(my, mx);
      p.walkPhase += dt * 11;
      p.moving = true;
    } else {
      p.moving = false;
    }

    p.x = clamp(p.x, 36, WORLD.w - 36);
    p.y = clamp(p.y, 36, WORLD.h - 36);

    // 相机平滑跟随
    const targetCamX = clamp(p.x - viewport.w / 2, 0, Math.max(0, WORLD.w - viewport.w));
    const targetCamY = clamp(p.y - viewport.h / 2, 0, Math.max(0, WORLD.h - viewport.h));
    const camLerp = 1 - Math.exp(-10 * dt);
    state.camera.x += (targetCamX - state.camera.x) * camLerp;
    state.camera.y += (targetCamY - state.camera.y) * camLerp;

    // 2) 四大法宝冷却与施放
    const canFire = (saveData?.settings?.autoAttack ?? true) || Boolean(input.attack);
    for (const id of ['sword', 'thunder', 'blade']) {
      const lv = state.treasures[id] ?? 0;
      if (lv <= 0) continue;
      state.treasureCd[id] = Math.max(0, (state.treasureCd[id] ?? 0) - dt);
      if (state.treasureCd[id] <= 0 && canFire) {
        const spec = TREASURES[id].levels[lv - 1];
        let fired = true;
        if (id === 'sword') fireSword(lv);
        else if (id === 'thunder') fired = fireThunder(lv);
        else if (id === 'blade') fireBlade(lv);
        state.treasureCd[id] = fired ? spec.cd * state.mods.cd : 0.25;
      }
    }
    updateBagua(dt, state.treasures.bagua ?? 0);

    // 3) 弹道移动与穿透碰撞
    for (let i = state.projectiles.length - 1; i >= 0; i--) {
      const pr = state.projectiles[i];
      pr.life -= dt;
      // 轻度自动微导（增加飞剑灵性）
      const near = findNearestMonster(240);
      if (near && !pr.hitIds.has(near.id)) {
        const desired = Math.atan2(near.y - pr.y, near.x - pr.x);
        let diff = desired - pr.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        pr.angle += clamp(diff, -2.2 * dt, 2.2 * dt);
        const sp = Math.hypot(pr.vx, pr.vy);
        pr.vx = Math.cos(pr.angle) * sp;
        pr.vy = Math.sin(pr.angle) * sp;
      }
      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      if (pr.trail) {
        pr.trail.push({ x: pr.x, y: pr.y });
        if (pr.trail.length > 12) pr.trail.shift();
      }

      if (pr.life <= 0 || pr.x < -40 || pr.x > WORLD.w + 40 || pr.y < -40 || pr.y > WORLD.h + 40) {
        state.projectiles.splice(i, 1);
        continue;
      }

      for (const m of state.monsters) {
        if (m.hp <= 0 || pr.hitIds.has(m.id)) continue;
        if (distSq(pr.x, pr.y, m.x, m.y) <= (18 + m.radius) ** 2) {
          pr.hitIds.add(m.id);
          const sp = Math.hypot(pr.vx, pr.vy) || 1;
          damageMonster(m, pr.dmg, pr.vx / sp, pr.vy / sp, 75, { angle: pr.angle, color: pr.color });
          spawnParticles(m.x, m.y, pr.color, 5, 165, 3);
          pr.pierce--;
          if (pr.pierce <= 0) {
            state.projectiles.splice(i, 1);
            break;
          }
        }
      }
    }

    // 4) 妖兽波次生成 & 妖皇定时降临
    const desiredCount = Math.min(LIMITS.MAX_MONSTERS, Math.round(10 + state.elapsed * 0.22 + state.level * 1.4));
    state.spawnTimer -= dt;
    if (state.spawnTimer <= 0 && state.monsters.length < desiredCount) {
      const burst = state.elapsed > 60 ? 3 : 2;
      for (let k = 0; k < burst; k++) spawnMonster(pickMonsterType(), viewport, false);
      state.spawnTimer = Math.max(0.45, 1.35 - state.elapsed * 0.004);
    }

    if (state.elapsed >= state.nextBossAt && state.bossId === null) {
      spawnMonster('boss', viewport, true);
      state.nextBossAt += 90;
    }

    // 5) 妖兽 AI、相互排斥、妖皇蓄力震荡 & 玩家受击
    const baguaLv = state.treasures.bagua ?? 0;
    const dmgReduction = baguaLv > 0 ? TREASURES.bagua.levels[baguaLv - 1].dr : 0;

    for (let i = state.monsters.length - 1; i >= 0; i--) {
      const m = state.monsters[i];
      if (m.hp <= 0) {
        state.monsters.splice(i, 1);
        continue;
      }
      m.hitFlash = Math.max(0, m.hitFlash - dt);
      m.baguaCd = Math.max(0, m.baguaCd - dt);
      m.bobPhase += dt * 7;

      const dx = p.x - m.x;
      const dy = p.y - m.y;
      const d = Math.hypot(dx, dy) || 1;
      m.face = dx >= 0 ? 1 : -1;

      // 妖皇红圈蓄力冲击波
      if (m.isBoss) {
        if (m.slamTelegraph > 0) {
          m.slamTelegraph -= dt;
          if (m.slamTelegraph <= 0) {
            state.shockwaves.push({ x: m.slamX, y: m.slamY, r: 12, maxR: m.slamR, color: '#ef4444', life: 0.36, maxLife: 0.36 });
            addShake(6);
            sound('thunder');
            if (p.invTimer <= 0 && distSq(p.x, p.y, m.slamX, m.slamY) <= (m.slamR + p.radius) ** 2) {
              applyPlayerDamage(Math.round(m.dmg * 1.4 * (1 - dmgReduction)));
            }
          }
          continue;
        }
        m.slamCd -= dt;
        if (m.slamCd <= 0 && d < 260) {
          m.slamTelegraph = 1.05;
          m.slamX = p.x;
          m.slamY = p.y;
          m.slamCd = 5.2;
          continue;
        }
      }

      // 追踪 + 击退衰减
      const speedMul = m.hitFlash > 0 ? 0.45 : 1;
      m.x += ((dx / d) * m.speed * speedMul + m.vx) * dt;
      m.y += ((dy / d) * m.speed * speedMul + m.vy) * dt;
      const drag = Math.exp(-9 * dt);
      m.vx *= drag;
      m.vy *= drag;
      m.x = clamp(m.x, 24, WORLD.w - 24);
      m.y = clamp(m.y, 24, WORLD.h - 24);

      // 近身碰撞伤害
      if (p.invTimer <= 0 && d <= m.radius + p.radius - 4) {
        applyPlayerDamage(Math.max(1, Math.round(m.dmg * (1 - dmgReduction))));
      }
    }

    // 简单群体分离（防妖兽完全叠成一个像素）
    for (let i = 0; i < state.monsters.length; i++) {
      const a = state.monsters[i];
      for (let j = i + 1; j < state.monsters.length; j++) {
        const b = state.monsters[j];
        const minDist = (a.radius + b.radius) * 0.72;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.01 && d2 < minDist * minDist) {
          const d = Math.sqrt(d2);
          const push = (minDist - d) * 0.35;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
        }
      }
    }

    // 6) 灵珠 / 灵石 / 灵草磁吸拾取
    const magR = 115 * state.mods.magnet;
    const magR2 = magR * magR;
    for (let i = state.orbs.length - 1; i >= 0; i--) {
      const o = state.orbs[i];
      o.age += dt;
      const d2 = distSq(p.x, p.y, o.x, o.y);
      if (d2 < magR2) o.magnet = true;
      if (o.magnet) {
        const d = Math.sqrt(d2) || 1;
        const pull = 460 + o.age * 80;
        o.x += ((p.x - o.x) / d) * pull * dt;
        o.y += ((p.y - o.y) / d) * pull * dt;
      }
      if (d2 <= (p.radius + 14) ** 2) {
        state.orbs.splice(i, 1);
        if (o.kind === 'xp') {
          sound('orb', state.combo % 9);
          grantXp(o.value);
        } else if (o.kind === 'stone') {
          state.stonesEarned += o.value;
          addText(p.x, p.y - 26, `+${o.value} 灵石`, '#f5c96a', 1.05);
          sound('ui');
        } else if (o.kind === 'herb') {
          const heal = Math.round(p.maxHp * 0.24);
          p.hp = Math.min(p.maxHp, p.hp + heal);
          addText(p.x, p.y - 26, `+${heal} 气血`, '#4ade80', 1.1);
          sound('levelup');
        } else if (o.kind === 'magnet') {
          for (const other of state.orbs) {
            if (other.kind === 'xp') other.magnet = true;
          }
          addText(p.x, p.y - 30, '聚灵吸纳！', '#67e8f9', 1.2);
          sound('realm');
        }
      }
    }

    // 7) 特效队列衰减
    decayList(state.slashes, dt);
    decayList(state.hitSlashes, dt);
    decayList(state.lightnings, dt);
    decayList(state.shockwaves, dt, (s) => {
      s.r = s.maxR * (1 - s.life / s.maxLife);
    });
    decayList(state.afterimages, dt);
    decayList(state.particles, dt, (pt) => {
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= 0.92;
      pt.vy *= 0.92;
    });
    decayList(state.texts, dt, (tx) => {
      tx.y += tx.vy * dt;
      tx.vy *= 0.94;
    });
  }

  function decayList(arr, dt, onTick) {
    for (let i = arr.length - 1; i >= 0; i--) {
      arr[i].life -= dt;
      if (arr[i].life <= 0) arr.splice(i, 1);
      else onTick?.(arr[i]);
    }
  }

  function applyPlayerDamage(dmg) {
    const p = state.player;
    p.hp = Math.max(0, p.hp - dmg);
    p.invTimer = 0.52;
    p.hitFlash = 0.22;
    addShake(4.2);
    addText(p.x, p.y - 28, `-${dmg}`, '#f87171', 1.15);
    sound('hurt');

    if (p.hp <= 0) {
      finishRun();
    }
  }

  function finishRun() {
    state.phase = 'gameover';
    const killBonus = Math.floor(state.kills / 8);
    const totalStones = state.stonesEarned + killBonus;
    state.stonesEarned = totalStones;

    if (saveData) {
      saveData.stones += totalStones;
      saveData.records.runs += 1;
      saveData.records.totalKills += state.kills;
      saveData.records.bestKills = Math.max(saveData.records.bestKills, state.kills);
      saveData.records.bestTime = Math.max(saveData.records.bestTime, Math.floor(state.elapsed));
      saveData.records.bestLevel = Math.max(saveData.records.bestLevel, state.level);
      saveData.records.bestBosses = Math.max(saveData.records.bestBosses, state.bossKills);
    }

    emit('onGameOver', {
      hero: state.hero,
      kills: state.kills,
      bossKills: state.bossKills,
      elapsed: state.elapsed,
      level: state.level,
      realm: state.realm,
      maxCombo: state.maxCombo,
      stonesEarned: totalStones,
    });
  }

  function togglePause() {
    if (state.phase === 'playing') {
      state.phase = 'paused';
      return true;
    }
    if (state.phase === 'paused') {
      state.phase = 'playing';
      return false;
    }
    return false;
  }

  return {
    state,
    startRun,
    step,
    tryDash,
    chooseCard,
    togglePause,
    grantXp,
    spawnMonster,
    finishRun,
  };
}
