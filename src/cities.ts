/**
 * 运行时城市注册表。
 *
 * 构建期以 `cities/<id>.json` 为唯一事实来源（见 scripts/build-assets.mjs）；
 * 运行时只保留 id / 名称 / 资产子目录这三项轻量信息，manifest 里还会带完整城市元数据。
 */
export const CITY_IDS = ['zhuzhou', 'changsha'] as const;

export type CityId = (typeof CITY_IDS)[number];

export const DEFAULT_CITY_ID: CityId = 'zhuzhou';

export interface CityOption {
  id: CityId;
  nameZh: string;
  /** 英文名（展示模式标题卡用） */
  nameEn: string;
  /** public/assets 下的子目录 */
  assetDir: string;
}

export const CITY_OPTIONS: readonly CityOption[] = [
  { id: 'zhuzhou', nameZh: '株洲', nameEn: 'Zhuzhou', assetDir: 'zhuzhou' },
  { id: 'changsha', nameZh: '长沙', nameEn: 'Changsha', assetDir: 'changsha' },
];

export function isCityId(value: string | null | undefined): value is CityId {
  return value === 'zhuzhou' || value === 'changsha';
}

/** URL `?city=` / localStorage 的值；未知值回落到株洲 */
export function resolveCityId(value: string | null | undefined): CityId {
  return isCityId(value) ? value : DEFAULT_CITY_ID;
}

export function cityOption(id: CityId): CityOption {
  const found = CITY_OPTIONS.find((item) => item.id === id);
  if (!found) throw new Error(`未知城市：${id}`);
  return found;
}

/**
 * 城市资产基路径：默认 `<BASE_URL>assets/<assetDir>/`。
 * Vite 在 Pages 子路径下会把 BASE_URL 设为 `/webGL-3D-demo/`，
 * 因此运行时代码里不能再出现写死的 `/assets/...`。
 */
export function cityAssetBase(id: CityId): string {
  return cityAssetBaseWith(import.meta.env.BASE_URL || '/', id);
}

/** 纯函数版本，便于单测覆盖子路径部署 */
export function cityAssetBaseWith(base: string, id: CityId): string {
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return `${prefix}assets/${cityOption(id).assetDir}/`;
}
