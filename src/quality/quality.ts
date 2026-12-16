import type { DemLevel } from '../assets/schema';

/** 质量档位 */
export type QualityTier = 'high' | 'mid' | 'low';

export const QUALITY_TIERS: readonly QualityTier[] = ['high', 'mid', 'low'] as const;

/** DPR 硬上限：任何档位都不超过 2 */
export const MAX_DEVICE_PIXEL_RATIO = 2;

export interface QualityProfile {
  tier: QualityTier;
  /** DPR 上限（<= 2），实际取 min(devicePixelRatio, dprLimit) */
  dprLimit: number;
  /** 单张阴影贴图边长（px） */
  shadowMapSize: number;
  /** PCFSoft 采样半径 */
  shadowRadius: number;
  /** 是否投射阴影（低档关闭以省一次 shadow pass） */
  shadowEnabled: boolean;
  /** 后续 DOM 标签覆盖层的最大标签数 */
  labelMax: number;
  /** 该档位使用的 DEM 分辨率 */
  demLevel: DemLevel;
  /** 实例化渲染的建筑上限 */
  maxBuildings: number;
}

export const QUALITY_PROFILES: Readonly<Record<QualityTier, QualityProfile>> = {
  high: {
    tier: 'high',
    dprLimit: 2,
    shadowMapSize: 2048,
    shadowRadius: 4,
    shadowEnabled: true,
    labelMax: 120,
    demLevel: 'near',
    maxBuildings: 1800,
  },
  mid: {
    tier: 'mid',
    dprLimit: 1.5,
    shadowMapSize: 1024,
    shadowRadius: 3,
    shadowEnabled: true,
    labelMax: 48,
    demLevel: 'near',
    maxBuildings: 1200,
  },
  low: {
    tier: 'low',
    dprLimit: 1,
    shadowMapSize: 512,
    shadowRadius: 2,
    shadowEnabled: false,
    labelMax: 12,
    demLevel: 'far',
    maxBuildings: 600,
  },
};

export function isQualityTier(value: unknown): value is QualityTier {
  return value === 'high' || value === 'mid' || value === 'low';
}

/** 实际渲染 DPR：受档位上限与全局 2 倍硬上限双重约束 */
export function resolveDpr(tier: QualityTier, devicePixelRatio = 1): number {
  const raw = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.min(raw, QUALITY_PROFILES[tier].dprLimit, MAX_DEVICE_PIXEL_RATIO);
}

export interface NavigatorLike {
  hardwareConcurrency?: number;
  deviceMemory?: number;
}

/** 按设备能力猜一个默认档位（桌面三端为目标，不做移动端适配） */
export function detectDefaultTier(nav: NavigatorLike | undefined = globalThis.navigator): QualityTier {
  const cores = nav?.hardwareConcurrency ?? 4;
  const memory = nav?.deviceMemory ?? 4;

  if (cores <= 4 || memory <= 4) return 'low';
  if (cores >= 8 && memory >= 8) return 'high';
  return 'mid';
}

/** 从 URL 查询串读取档位入口，例如 ?quality=low */
export function readTierFromSearch(search: string): QualityTier | null {
  const value = new URLSearchParams(search).get('quality');
  return isQualityTier(value) ? value : null;
}

/** 从 localStorage 读取上次选择的档位 */
export function readStoredTier(storage: Pick<Storage, 'getItem'> | null): QualityTier | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(STORAGE_KEY);
    return isQualityTier(value) ? value : null;
  } catch {
    return null;
  }
}

/** 记住用户选择（隐私模式下会抛错，直接忽略） */
export function persistTier(storage: Pick<Storage, 'setItem'> | null, tier: QualityTier): void {
  try {
    storage?.setItem(STORAGE_KEY, tier);
  } catch {
    /* 忽略：无法写 localStorage 时只影响记忆，不影响运行 */
  }
}

export const STORAGE_KEY = 'webgl-3d-demo:quality';

export interface ResolveTierOptions {
  search?: string;
  storage?: Pick<Storage, 'getItem'> | null;
  nav?: NavigatorLike;
}

/**
 * 档位读取入口，优先级：URL 参数 > localStorage > 设备探测。
 */
export function resolveInitialTier(options: ResolveTierOptions = {}): QualityTier {
  const fromUrl = readTierFromSearch(options.search ?? '');
  if (fromUrl) return fromUrl;

  const fromStorage = readStoredTier(options.storage ?? null);
  if (fromStorage) return fromStorage;

  return detectDefaultTier(options.nav);
}

export type QualityListener = (profile: QualityProfile, previous: QualityProfile) => void;

/** 档位控制器：切换时通知渲染侧重新应用 DPR / 阴影 / 实例上限 */
export class QualityController {
  private current: QualityTier;
  private readonly listeners = new Set<QualityListener>();

  constructor(initial: QualityTier = 'mid') {
    this.current = initial;
  }

  get tier(): QualityTier {
    return this.current;
  }

  get profile(): QualityProfile {
    return QUALITY_PROFILES[this.current];
  }

  set(tier: QualityTier): QualityProfile {
    const previous = this.profile;
    if (tier === this.current) return previous;

    this.current = tier;
    const next = this.profile;
    for (const listener of this.listeners) listener(next, previous);
    return next;
  }

  onChange(listener: QualityListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
