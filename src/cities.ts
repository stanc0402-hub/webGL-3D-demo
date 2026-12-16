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
  /** public/assets 下的子目录 */
  assetDir: string;
}

export const CITY_OPTIONS: readonly CityOption[] = [
  { id: 'zhuzhou', nameZh: '株洲', assetDir: 'zhuzhou' },
  { id: 'changsha', nameZh: '长沙', assetDir: 'changsha' },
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

/** 城市资产基路径：/assets/<assetDir>/ */
export function cityAssetBase(id: CityId): string {
  return `/assets/${cityOption(id).assetDir}/`;
}
