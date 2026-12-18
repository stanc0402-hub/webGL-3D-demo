/**
 * 性能基线：滚动 60 秒窗口的帧时间统计。
 *
 * 输出三处：
 * 1. 页面 HUD（src/ui/hud.ts）
 * 2. console.info（首窗填满时打印一次汇总）
 * 3. window.__PERF_API__.getReport()（供 Playwright / 控制台脚本读取）
 */

export interface FrameSample {
  /** 采样时刻，performance.now() 毫秒 */
  time: number;
  /** 本帧耗时，毫秒 */
  duration: number;
}

export interface PerfReport {
  /** 统计窗口配置，毫秒 */
  windowMs: number;
  /** 当前样本实际覆盖的时间跨度，毫秒 */
  spanMs: number;
  frames: number;
  fpsAvg: number;
  frameMsAvg: number;
  frameMsP50: number;
  frameMsP95: number;
  frameMsMax: number;
  /** > 100ms 的卡顿帧数量 */
  longFrames: number;
  longFrameThresholdMs: number;
  drawCalls: number;
  triangles: number;
  /**
   * 首帧时间（毫秒）：导航开始 → 资产加载 + 预热结束后的第一帧。
   * rAF 时间戳以 timeOrigin 为 0，与 performance.now 同域；未就绪为 null。
   */
  firstInteractiveMs: number | null;
}

export const LONG_FRAME_THRESHOLD_MS = 100;
export const DEFAULT_WINDOW_MS = 60_000;

function percentile(sortedValues: readonly number[], ratio: number): number {
  if (sortedValues.length === 0) return 0;
  const index = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil(ratio * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

export interface PerfMonitorOptions {
  windowMs?: number;
  longFrameThresholdMs?: number;
}

export class PerfMonitor {
  private readonly windowMs: number;
  private readonly longFrameThresholdMs: number;
  private samples: FrameSample[] = [];
  private lastTimestamp: number | null = null;
  private firstInteractiveMs: number | null = null;
  private drawCalls = 0;
  private triangles = 0;

  constructor(options: PerfMonitorOptions = {}) {
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.longFrameThresholdMs = options.longFrameThresholdMs ?? LONG_FRAME_THRESHOLD_MS;
  }

  /** 资产 + 预热后的首帧渲染完成时调用一次，记录首帧时间 */
  markInteractive(timestampMs: number = performance.now()): number {
    if (this.firstInteractiveMs === null) {
      this.firstInteractiveMs = timestampMs;
    }
    return this.firstInteractiveMs;
  }

  /** 每帧调用一次，传入 rAF 时间戳 */
  recordFrame(timestampMs: number = performance.now()): void {
    if (this.lastTimestamp !== null) {
      const duration = timestampMs - this.lastTimestamp;
      if (duration > 0) {
        this.samples.push({ time: timestampMs, duration });
        this.prune(timestampMs);
      }
    }
    this.lastTimestamp = timestampMs;
  }

  /** 从 renderer.info 同步 draw call / 三角形数 */
  updateRendererInfo(info: { calls: number; triangles: number }): void {
    this.drawCalls = info.calls;
    this.triangles = info.triangles;
  }

  get windowDurationMs(): number {
    return this.windowMs;
  }

  /** 窗口是否已采满，用于只打印一次汇总日志 */
  isWindowFilled(): boolean {
    return this.samples.length > 0 && this.spanMs() >= this.windowMs * 0.98;
  }

  getReport(): PerfReport {
    const durations = this.samples.map((sample) => sample.duration);
    const sorted = [...durations].sort((a, b) => a - b);
    const total = durations.reduce((sum, value) => sum + value, 0);
    const spanMs = this.spanMs();
    const frames = durations.length;

    const fpsAvg = spanMs > 0 ? (frames / spanMs) * 1000 : 0;

    return {
      windowMs: this.windowMs,
      spanMs: Math.round(spanMs),
      frames,
      fpsAvg: Number(fpsAvg.toFixed(1)),
      frameMsAvg: frames > 0 ? Number((total / frames).toFixed(2)) : 0,
      frameMsP50: Number(percentile(sorted, 0.5).toFixed(2)),
      frameMsP95: Number(percentile(sorted, 0.95).toFixed(2)),
      frameMsMax: frames > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
      longFrames: durations.filter((value) => value > this.longFrameThresholdMs).length,
      longFrameThresholdMs: this.longFrameThresholdMs,
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      firstInteractiveMs:
        this.firstInteractiveMs === null ? null : Number(this.firstInteractiveMs.toFixed(1)),
    };
  }

  reset(): void {
    this.samples = [];
    this.lastTimestamp = null;
    this.firstInteractiveMs = null;
    this.drawCalls = 0;
    this.triangles = 0;
  }

  private spanMs(): number {
    if (this.samples.length === 0) return 0;
    return this.samples[this.samples.length - 1].time - this.samples[0].time;
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop].time < cutoff) drop += 1;
    if (drop > 0) this.samples.splice(0, drop);
  }
}
