/**
 * 《凡人修仙录 · 实时版》全局配置与平衡数据唯一来源（零 DOM 依赖）。
 */

export const WORLD = Object.freeze({
  w: 2200,
  h: 1500,
});

export const SAVE_KEY = 'mc.save.v2';
export const SCHEMA_VERSION = 2;

export const REALMS = Object.freeze([
  Object.freeze({ id: 0, name: '炼气期', minLevel: 1,  color: '#67e8f9', hpBonus: 0  }),
  Object.freeze({ id: 1, name: '筑基期', minLevel: 4,  color: '#34d399', hpBonus: 18 }),
  Object.freeze({ id: 2, name: '金丹期', minLevel: 8,  color: '#fbbf24', hpBonus: 26 }),
  Object.freeze({ id: 3, name: '元婴期', minLevel: 13, color: '#c084fc', hpBonus: 36 }),
  Object.freeze({ id: 4, name: '化神期', minLevel: 19, color: '#fb7185', hpBonus: 50 }),
]);

export const HEROES = Object.freeze([
  Object.freeze({
    id: 'sword',
    name: '御剑仙',
    title: '青袍剑修',
    tagline: '太虚飞剑自动索敌穿透，灵动飘逸',
    starter: 'sword',
    maxHp: 110,
    speed: 196,
    crit: 0.1,
    accent: '#67e8f9',
    glow: 'rgba(103, 232, 249, 0.45)',
    robeMain: '#1e3a5f',
    robeTrim: '#67e8f9',
  }),
  Object.freeze({
    id: 'thunder',
    name: '雷法真君',
    title: '紫霄法修',
    tagline: '紫霄天雷范围轰杀，雷链清群极快',
    starter: 'thunder',
    maxHp: 98,
    speed: 188,
    crit: 0.14,
    accent: '#c084fc',
    glow: 'rgba(192, 132, 252, 0.45)',
    robeMain: '#3b1f5e',
    robeTrim: '#f5c96a',
  }),
  Object.freeze({
    id: 'blade',
    name: '赤焰刀客',
    title: '烈焰武修',
    tagline: '赤焰半月大范围横扫击退，体魄雄厚',
    starter: 'blade',
    maxHp: 142,
    speed: 204,
    crit: 0.08,
    accent: '#fb923c',
    glow: 'rgba(251, 146, 60, 0.45)',
    robeMain: '#5a1e1e',
    robeTrim: '#fb923c',
  }),
]);

/** 四大法宝（对应左下角 4 个玄金法宝槽，最高 5 级） */
export const TREASURES = Object.freeze({
  sword: Object.freeze({
    id: 'sword',
    name: '太虚飞剑',
    short: '飞剑',
    maxLv: 5,
    color: '#67e8f9',
    desc: '自动齐射翡翠飞剑追踪穿透妖群',
    levels: Object.freeze([
      { cd: 0.68, dmg: 22, count: 1, pierce: 1, speed: 540, desc: '凝气御剑：单锋飞剑索敌穿透' },
      { cd: 0.62, dmg: 27, count: 2, pierce: 2, speed: 580, desc: '双剑齐飞：数量 +1，穿透 +1' },
      { cd: 0.56, dmg: 33, count: 3, pierce: 2, speed: 620, desc: '三才剑阵：三剑扇射，伤害大增' },
      { cd: 0.50, dmg: 40, count: 4, pierce: 3, speed: 660, desc: '四象追魂：四剑连发，穿透 +1' },
      { cd: 0.44, dmg: 50, count: 6, pierce: 4, speed: 700, desc: '【万剑归宗】六剑齐发，横扫妖潮' },
    ]),
  }),
  thunder: Object.freeze({
    id: 'thunder',
    name: '紫霄神雷',
    short: '天雷',
    maxLv: 5,
    color: '#c084fc',
    desc: '召唤天雷直劈妖兽并震荡雷爆范围',
    levels: Object.freeze([
      { cd: 1.55, dmg: 38, strikes: 1, radius: 68, desc: '引雷符：召唤 1 道紫霄天雷轰击' },
      { cd: 1.40, dmg: 48, strikes: 2, radius: 76, desc: '双雷并落：天雷 +1 道，范围扩大' },
      { cd: 1.25, dmg: 58, strikes: 3, radius: 86, desc: '三雷轰顶：天雷 +1 道，雷域扩张' },
      { cd: 1.10, dmg: 72, strikes: 4, radius: 96, desc: '九霄奔雷：四道天雷连续炸裂' },
      { cd: 0.92, dmg: 92, strikes: 5, radius: 112, desc: '【紫霄神罚】五道天雷灭世清屏' },
    ]),
  }),
  blade: Object.freeze({
    id: 'blade',
    name: '赤焰斩月',
    short: '焰刀',
    maxLv: 5,
    color: '#fb923c',
    desc: '挥出宽幅水墨赤焰刀芒，重创并击退群妖',
    levels: Object.freeze([
      { cd: 0.92, dmg: 34, range: 118, arc: 1.65, knock: 165, dual: false, desc: '烈焰斩：前方扇形重斩击退' },
      { cd: 0.84, dmg: 44, range: 134, arc: 1.95, knock: 190, dual: false, desc: '裂空斩：刀芒更宽更远，伤害提升' },
      { cd: 0.76, dmg: 55, range: 148, arc: 2.25, knock: 215, dual: true,  desc: '回风双斩：前后双向同时斩出焰浪' },
      { cd: 0.68, dmg: 68, range: 164, arc: 2.55, knock: 240, dual: true,  desc: '焚天刀域：超大双向烈焰刀芒' },
      { cd: 0.58, dmg: 88, range: 185, arc: 3.14, knock: 280, dual: true,  desc: '【炎武破灭】周身 360° 赤焰斩环' },
    ]),
  }),
  bagua: Object.freeze({
    id: 'bagua',
    name: '八卦护灵阵',
    short: '八卦',
    maxLv: 5,
    color: '#34d399',
    desc: '周身环绕旋转金符灵刃，绞杀近身妖兽并减伤',
    levels: Object.freeze([
      { orbs: 2, dmg: 16, radius: 74,  rotSpeed: 2.7, dr: 0.06, desc: '两仪护体：2 枚灵刃环绕，减伤 6%' },
      { orbs: 3, dmg: 22, radius: 84,  rotSpeed: 3.1, dr: 0.10, desc: '三才灵阵：3 枚灵刃环绕，减伤 10%' },
      { orbs: 4, dmg: 28, radius: 92,  rotSpeed: 3.5, dr: 0.14, desc: '四象护阵：4 枚灵刃高速绞杀，减伤 14%' },
      { orbs: 5, dmg: 36, radius: 102, rotSpeed: 4.0, dr: 0.18, desc: '五行轮转：5 枚灵刃大圈清怪，减伤 18%' },
      { orbs: 6, dmg: 48, radius: 114, rotSpeed: 4.6, dr: 0.24, desc: '【太极周天阵】6 枚金符飞旋，减伤 24%' },
    ]),
  }),
});

export const TREASURE_ORDER = Object.freeze(['sword', 'thunder', 'blade', 'bagua']);

/** 通用仙法被动词条（升级三选一池） */
export const PERKS = Object.freeze([
  Object.freeze({ id: 'atk',    name: '锋锐剑意', desc: '全法宝伤害 +18%',        icon: '⚔', maxStack: 6, apply: (m) => { m.dmg += 0.18; } }),
  Object.freeze({ id: 'haste',  name: '灵气贯通', desc: '全法宝冷却 −12%',        icon: '✦', maxStack: 5, apply: (m) => { m.cd *= 0.88; } }),
  Object.freeze({ id: 'crit',   name: '破妄真瞳', desc: '暴击率 +12%，爆伤 +25%', icon: '◈', maxStack: 4, apply: (m) => { m.crit += 0.12; m.critMul += 0.25; } }),
  Object.freeze({ id: 'leech',  name: '噬灵道体', desc: '每斩妖回血 +1.2',        icon: '❖', maxStack: 4, apply: (m) => { m.leech += 1.2; } }),
  Object.freeze({ id: 'vital',  name: '洗髓淬体', desc: '气血上限 +28 并回血 45%', icon: '✚', maxStack: 5, apply: (m, p) => { p.maxHp += 28; p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * 0.45)); } }),
  Object.freeze({ id: 'magnet', name: '聚灵引气', desc: '吸珠范围 +60%，经验 +12%', icon: '◎', maxStack: 4, apply: (m) => { m.magnet += 0.6; m.xpGain += 0.12; } }),
  Object.freeze({ id: 'swift',  name: '御风遁影', desc: '移速 +10%，冲遁冷却 −15%', icon: '≈', maxStack: 4, apply: (m) => { m.speed += 0.1; m.dashCd *= 0.85; } }),
]);

/** 山海经妖兽 + 镇渊妖皇 Boss */
export const MONSTERS = Object.freeze({
  wolf:    Object.freeze({ id: 'wolf',    name: '青狼妖', hp: 28,  speed: 88,  dmg: 10, radius: 22, xp: 10, score: 1, color: '#67e8f9' }),
  spider:  Object.freeze({ id: 'spider',  name: '玄纹蛛', hp: 24,  speed: 78,  dmg: 9,  radius: 21, xp: 11, score: 1, color: '#c084fc' }),
  toad:    Object.freeze({ id: 'toad',    name: '焚天蟾', hp: 62,  speed: 58,  dmg: 15, radius: 26, xp: 18, score: 2, color: '#fb923c' }),
  ghost:   Object.freeze({ id: 'ghost',   name: '幽冥阴煞', hp: 32, speed: 108, dmg: 12, radius: 21, xp: 15, score: 2, color: '#93c5fd' }),
  serpent: Object.freeze({ id: 'serpent', name: '碧水玄蛟', hp: 52, speed: 116, dmg: 14, radius: 25, xp: 20, score: 2, color: '#34d399' }),
  boss:    Object.freeze({ id: 'boss',    name: '镇渊妖皇', hp: 680, speed: 74, dmg: 24, radius: 44, xp: 140, score: 15, color: '#f87171', isBoss: true }),
});

/** 洞府经脉永久成长项 */
export const META_UPGRADES = Object.freeze([
  Object.freeze({ id: 'atk',  name: '灵脉锻体', desc: '初始全伤害 +6%/级',  baseCost: 12, stepCost: 10, maxLv: 8 }),
  Object.freeze({ id: 'hp',   name: '气海扩容', desc: '初始气血 +18/级',    baseCost: 10, stepCost: 9,  maxLv: 8 }),
  Object.freeze({ id: 'cd',   name: '道心通明', desc: '初始冷却 −4%/级',    baseCost: 14, stepCost: 12, maxLv: 6 }),
  Object.freeze({ id: 'crit', name: '剑心通玄', desc: '初始暴击率 +3%/级',  baseCost: 14, stepCost: 12, maxLv: 6 }),
  Object.freeze({ id: 'mag',  name: '聚灵宝葫', desc: '吸珠范围 +25%/级',   baseCost: 10, stepCost: 8,  maxLv: 6 }),
]);

export const DASH = Object.freeze({
  SPEED: 680,
  DURATION: 0.19,
  COOLDOWN: 1.8,
});

export const LIMITS = Object.freeze({
  MAX_MONSTERS: 64,
  MAX_PROJECTILES: 90,
  MAX_ORBS: 160,
  MAX_PARTICLES: 140,
  MAX_TEXTS: 48,
});
