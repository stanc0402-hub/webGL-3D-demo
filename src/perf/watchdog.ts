import { QUALITY_TIERS, type QualityTier } from '../quality/quality';

/**
 * 自适应看门狗：滚动窗口 P95 连续超预算就降一档，只降不升。
 *
 * - 窗口默认 120 帧，连续 3 个窗口超过本档阈值才降档（避免偶发卡顿误判）；
 * - high 20ms / mid 25ms / low 33.3ms（约 50 / 40 / 30 FPS）；
 * - 已经在 low 时不再降，也不会自动升档（升档只允许用户手动切）。
 */

export const TIER_FRAME_BUDGET_MS: Readonly<Record<QualityTier, number>> = {
  high: 20,
  mid: 25,
  low: 1000 / 30,
};

export const WATCHDOG_DEFAULTS = {
  windowSize: 120,
  consecutiveWindows: 3,
} as const;

export interface DowngradeEvent {
  atMs: number;
  from: QualityTier;
  to: QualityTier;
  /** 触发降档的那个窗口的 P95（毫秒） */
  windowP95: number;
  /** 第几个窗口（从 1 开始） */
  windowIndex: number;
  budgetMs: number;
}

export interface WatchdogOptions {
  windowSize?: number;
  consecutiveWindows?: number;
}

export class AdaptiveTierWatchdog {
  private current: QualityTier;
  private readonly windowSize: number;
  private readonly consecutiveWindows: number;
  private samples: number[] = [];
  private overCount = 0;
  private windowIndex = 0;
  private lastP95 = 0;

  constructor(tier: QualityTier, options: WatchdogOptions = {}) {
    this.current = tier;
    this.windowSize = options.windowSize ?? WATCHDOG_DEFAULTS.windowSize;
    this.consecutiveWindows = options.consecutiveWindows ?? WATCHDOG_DEFAULTS.consecutiveWindows;
  }

  get tier(): QualityTier {
    return this.current;
  }

  get budgetMs(): number {
    return TIER_FRAME_BUDGET_MS[this.current];
  }

  get windowP95(): number {
    return this.lastP95;
  }

  get windowsOverBudget(): number {
    return this.overCount;
  }

  get pendingSamples(): number {
    return this.samples.length;
  }

  get isAtFloor(): boolean {
    return this.current === 'low';
  }

  /** 用户手动切档 / 档位被外部改变时同步，并清空窗口 */
  reset(tier: QualityTier = this.current): void {
    this.current = tier;
    this.samples = [];
    this.overCount = 0;
    this.lastP95 = 0;
  }

  /** 每帧调用；返回降档事件或 null */
  observe(frameMs: number, atMs: number): DowngradeEvent | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return null;

    this.samples.push(frameMs);
    if (this.samples.length < this.windowSize) return null;

    const sorted = [...this.samples].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
    this.lastP95 = sorted[index];
    this.samples = [];
    this.windowIndex += 1;

    if (this.lastP95 <= this.budgetMs) {
      this.overCount = 0;
      return null;
    }

    this.overCount += 1;
    if (this.overCount < this.consecutiveWindows) return null;

    const next = nextTierDown(this.current);
    this.overCount = 0;
    if (!next) return null;

    const event: DowngradeEvent = {
      atMs: Math.round(atMs),
      from: this.current,
      to: next,
      windowP95: Math.round(this.lastP95 * 100) / 100,
      windowIndex: this.windowIndex,
      budgetMs: this.budgetMs,
    };
    this.current = next;
    return event;
  }
}

/** 只降不升：high → mid → low → null */
export function nextTierDown(tier: QualityTier): QualityTier | null {
  const index = QUALITY_TIERS.indexOf(tier);
  if (index < 0) return null;
  return QUALITY_TIERS[index + 1] ?? null;
}
