/**
 * 《凡人修仙录 · 实时版》美术资源清单与异步预加载器（全部相对路径，总包 ~211 KB）。
 * 在 Node 无头环境（无 Image）自动静默返回 null，保证自测零依赖。
 */

export const HERO_CARD_SRC = Object.freeze({
  sword: 'assets/heroes/sword.webp',
  thunder: 'assets/heroes/thunder.webp',
  blade: 'assets/heroes/blade.webp',
});

export const HERO_AVATAR_SRC = Object.freeze({
  sword: 'assets/heroes/sword_avatar.webp',
  thunder: 'assets/heroes/thunder_avatar.webp',
  blade: 'assets/heroes/blade_avatar.webp',
});

export const HERO_SPRITE_SRC = Object.freeze({
  sword: 'assets/heroes/sword_sprite.webp',
  thunder: 'assets/heroes/thunder_sprite.webp',
  blade: 'assets/heroes/blade_sprite.webp',
});

export const MONSTER_SRC = Object.freeze({
  wolf: 'assets/monsters/wolf.webp',
  spider: 'assets/monsters/spider.webp',
  toad: 'assets/monsters/toad.webp',
  ghost: 'assets/monsters/ghost.webp',
  serpent: 'assets/monsters/serpent.webp',
  boss: 'assets/monsters/boss.webp',
});

export const ICON_SRC = Object.freeze({
  sword: 'assets/icons/sword.webp',
  thunder: 'assets/icons/thunder.webp',
  blade: 'assets/icons/blade.webp',
  bagua: 'assets/icons/bagua.webp',
});

export const ALL_ASSET_PATHS = Object.freeze([
  'assets/bg-title.webp',
  ...Object.values(HERO_CARD_SRC),
  ...Object.values(HERO_AVATAR_SRC),
  ...Object.values(HERO_SPRITE_SRC),
  ...Object.values(MONSTER_SRC),
  ...Object.values(ICON_SRC),
]);

export function createAssetBank() {
  const monsters = new Map();
  const avatars = new Map();
  const heroSprites = new Map();

  function preload(entries, target) {
    if (typeof Image === 'undefined') return;
    for (const [k, src] of Object.entries(entries)) {
      const img = new Image();
      img.decoding = 'async';
      img.src = src;
      target.set(k, img);
    }
  }

  preload(MONSTER_SRC, monsters);
  preload(HERO_AVATAR_SRC, avatars);
  preload(HERO_SPRITE_SRC, heroSprites);

  function ready(img) {
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  return {
    getMonster: (type) => ready(monsters.get(type)),
    getAvatar: (heroId) => ready(avatars.get(heroId)),
    getHeroSprite: (heroId) => ready(heroSprites.get(heroId)),
  };
}
