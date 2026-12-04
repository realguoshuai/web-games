/**
 * 游戏视觉资产清单与异步预加载器（全部使用相对路径，适配 GitHub Pages 子路径）。
 *
 * 约定：
 *  - 所有原始高清素材归档在 D:\GameAssets\web-games\grey-zone-tactics\raw\（不入 Git）；
 *  - 此处引用的 assets/*.webp 均为压缩后的轻量资源（整包 ~153 KB）；
 *  - 在 Node 无头环境（无 Image 构造器）下自动静默降级返回 null，不影响 57 条单测与冒烟测试。
 */

export const PORTRAIT_SRC = Object.freeze({
  assault: 'assets/portraits/assault.webp',
  medic: 'assets/portraits/medic.webp',
  sniper: 'assets/portraits/sniper.webp',
  grunt: 'assets/portraits/grunt.webp',
  marksman: 'assets/portraits/marksman.webp',
  heavy: 'assets/portraits/heavy.webp',
});

export const ICON_SRC = Object.freeze({
  frag: 'assets/icons/frag.webp',
  dash: 'assets/icons/dash.webp',
  medkit: 'assets/icons/medkit.webp',
  smoke: 'assets/icons/smoke.webp',
  precise: 'assets/icons/precise.webp',
  suppress: 'assets/icons/suppress.webp',
  attack: 'assets/icons/attack.webp',
  shield: 'assets/icons/shield.webp',
});

export const TILE_SRC = Object.freeze({
  floor: 'assets/tiles/floor.webp',
  rubble: 'assets/tiles/rubble.webp',
  wall: 'assets/tiles/wall.webp',
  half_cover: 'assets/tiles/half_cover.webp',
  full_cover: 'assets/tiles/full_cover.webp',
  medkit: 'assets/tiles/medkit.webp',
  ammo: 'assets/tiles/ammo.webp',
  extract: 'assets/tiles/extract.webp',
});

export const ALL_ASSET_PATHS = Object.freeze([
  'assets/bg-title.webp',
  ...Object.values(PORTRAIT_SRC),
  ...Object.values(ICON_SRC),
  ...Object.values(TILE_SRC),
]);

export function portraitUrl(kind) {
  return PORTRAIT_SRC[kind] ?? null;
}

export function iconUrl(id) {
  return ICON_SRC[id] ?? null;
}

/**
 * 创建 Canvas 图像缓存池；每当有贴图完成加载时触发 onUpdate 以便重绘棋盘。
 * @param {{onUpdate?:(key:string)=>void}} [opts]
 */
export function createAssetBank({ onUpdate } = {}) {
  const tiles = new Map();
  const portraits = new Map();

  function loadMap(entries, targetMap, prefix) {
    if (typeof Image === 'undefined') return;
    for (const [key, src] of Object.entries(entries)) {
      const img = new Image();
      img.decoding = 'async';
      img.addEventListener('load', () => onUpdate?.(`${prefix}:${key}`));
      img.src = src;
      targetMap.set(key, img);
    }
  }

  loadMap(TILE_SRC, tiles, 'tile');
  loadMap(PORTRAIT_SRC, portraits, 'portrait');

  function ready(img) {
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }

  return {
    getTile: (key) => ready(tiles.get(key)),
    getPortrait: (kind) => ready(portraits.get(kind)),
  };
}
