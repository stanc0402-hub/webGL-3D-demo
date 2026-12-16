import type { QualityTier } from '../quality/quality';
import type { DowngradeEvent } from './watchdog';

/**
 * 档位变更日志：手动切档与看门狗降档都落到同一份记录里，用 `source` 区分。
 *
 * 背景：真机 high 三连跑里 run2/run3 的 `tierAtEnd` 已降到 mid/low，但 `downgrades`
 * 是空数组 —— 手动切档那条路径根本没写事件，导致事后无法判断是谁改的档位。
 * 这里把两条路径收口，并统一带上触发时的窗口 P95。
 */

export type TierChangeSource = 'manual' | 'watchdog' | 'bench';

export interface TierChangeEvent {
  source: TierChangeSource;
  /** 触发时刻（performance.now / rAF 时间戳，毫秒） */
  atMs: number;
  from: QualityTier;
  to: QualityTier;
  /** 触发时的滚动窗口 P95；还没有窗口样本时为 null（手动切档常见） */
  windowP95: number | null;
  /** 看门狗事件来自第几个窗口；手动切档为 null */
  windowIndex: number | null;
  /** 触发时该档位的帧预算；手动切档为 null */
  budgetMs: number | null;
}

export interface ManualChangeInput {
  from: QualityTier;
  to: QualityTier;
  atMs: number;
  /** 当前看门狗窗口 P95（没有样本时传 null） */
  windowP95: number | null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export class TierChangeLog {
  private events: TierChangeEvent[] = [];

  get size(): number {
    return this.events.length;
  }

  list(): TierChangeEvent[] {
    return this.events.map((event) => ({ ...event }));
  }

  reset(): void {
    this.events = [];
  }

  /** 手动切档（HUD 按钮 / `__PERF_API__.setQuality`）。档位没变时不记录。 */
  recordManual(input: ManualChangeInput): TierChangeEvent | null {
    if (input.from === input.to) return null;
    const event: TierChangeEvent = {
      source: 'manual',
      atMs: Math.round(input.atMs),
      from: input.from,
      to: input.to,
      windowP95:
        input.windowP95 === null || !Number.isFinite(input.windowP95)
          ? null
          : round2(input.windowP95),
      windowIndex: null,
      budgetMs: null,
    };
    this.events.push(event);
    return event;
  }

  /** 看门狗降档：直接复用它的窗口 P95 / 窗口序号 / 预算 */
  recordWatchdog(event: DowngradeEvent): TierChangeEvent {
    const record: TierChangeEvent = {
      source: 'watchdog',
      atMs: event.atMs,
      from: event.from,
      to: event.to,
      windowP95: event.windowP95,
      windowIndex: event.windowIndex,
      budgetMs: event.budgetMs,
    };
    this.events.push(record);
    return record;
  }

  /** cycle 基准按分段计划自动切档：与手动 / 看门狗区分，便于事后归因 */
  recordBench(input: { from: QualityTier; to: QualityTier; atMs: number }): TierChangeEvent {
    const record: TierChangeEvent = {
      source: 'bench',
      atMs: Math.round(input.atMs),
      from: input.from,
      to: input.to,
      windowP95: null,
      windowIndex: null,
      budgetMs: null,
    };
    this.events.push(record);
    return record;
  }
}
