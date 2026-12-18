import type { CityId } from '../cities';
import type { LoadedAssets } from './loadAssets';

/**
 * 展示模式空闲预取：把「另一城」的资产提前下载并解析好，切城时直接取用。
 *
 * 设计约束：
 * - 只在空闲调度里启动，调用方负责在首屏 ready 之后才发起，避免影响首屏字节；
 * - 失败不抛出、不重试（本会话降级回按需加载），由调用方决定后续行为；
 * - 缓存一次只保留被取走前的目标城，切城成功后即移出，避免两份城市资产常驻内存。
 */

export type PrefetchStatus = 'idle' | 'pending' | 'ready' | 'failed';

export interface PrefetchState {
  cityId: CityId;
  status: PrefetchStatus;
  /** 编排进空闲队列的时间（performance.now 口径） */
  requestedAtMs: number | null;
  /** 真正开始下载 / 解析的时间 */
  startedAtMs: number | null;
  finishedAtMs: number | null;
  /** 预取总耗时（requested → finished） */
  durationMs: number | null;
  /** manifest.totals.bytes；失败时为 0 */
  bytes: number;
  error: string | null;
}

export interface AssetPrefetcherOptions {
  load: (cityId: CityId) => Promise<LoadedAssets>;
  now?: () => number;
  /** 默认 requestIdleCallback（timeout 2s），不可用时回退 setTimeout(200ms) */
  schedule?: (task: () => void) => void;
}

type Scheduler = (task: () => void) => void;

function idleSchedule(task: () => void): void {
  const idle = (
    globalThis as {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    }
  ).requestIdleCallback;
  if (typeof idle === 'function') {
    idle(task, { timeout: 2_000 });
    return;
  }
  setTimeout(task, 200);
}

function createState(cityId: CityId): PrefetchState {
  return {
    cityId,
    status: 'idle',
    requestedAtMs: null,
    startedAtMs: null,
    finishedAtMs: null,
    durationMs: null,
    bytes: 0,
    error: null,
  };
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

export class AssetPrefetcher {
  private readonly load: (cityId: CityId) => Promise<LoadedAssets>;

  private readonly now: () => number;

  private readonly schedule: Scheduler;

  /** cityId → 已解析、尚未被切城取走的资产 */
  private readonly cache = new Map<CityId, LoadedAssets>();

  private readonly pending = new Map<CityId, Promise<LoadedAssets | null>>();

  private readonly states = new Map<CityId, PrefetchState>();

  constructor(options: AssetPrefetcherOptions) {
    this.load = options.load;
    this.now = options.now ?? (() => performance.now());
    this.schedule = options.schedule ?? idleSchedule;
  }

  /** 已缓存且可直接取用 */
  isCached(cityId: CityId): boolean {
    return this.cache.has(cityId);
  }

  /** 已排队 / 正在预取 */
  isPending(cityId: CityId): boolean {
    return this.pending.has(cityId);
  }

  /**
   * 是否值得发起预取。本会话已经失败过的城市不再自动重试，
   * 让切城直接走按需加载，避免反复失败拖慢网络。
   */
  shouldPrefetch(cityId: CityId): boolean {
    if (this.cache.has(cityId) || this.pending.has(cityId)) return false;
    return this.states.get(cityId)?.status !== 'failed';
  }

  /** 预取（幂等）：已缓存直接返回，进行中返回同一 Promise；失败 resolve(null) 不 reject */
  prefetch(cityId: CityId): Promise<LoadedAssets | null> {
    const cached = this.cache.get(cityId);
    if (cached) return Promise.resolve(cached);

    const inflight = this.pending.get(cityId);
    if (inflight) return inflight;

    const state = this.states.get(cityId) ?? createState(cityId);
    state.status = 'pending';
    state.requestedAtMs = this.now();
    state.startedAtMs = null;
    state.finishedAtMs = null;
    state.durationMs = null;
    state.bytes = 0;
    state.error = null;
    this.states.set(cityId, state);

    const promise = new Promise<LoadedAssets | null>((resolve) => {
      this.schedule(() => {
        void this.run(cityId, state, resolve);
      });
    });
    this.pending.set(cityId, promise);
    return promise;
  }

  /** 取走已就绪缓存；没有则返回 null（不等待） */
  take(cityId: CityId): LoadedAssets | null {
    const assets = this.cache.get(cityId);
    if (!assets) return null;
    this.cache.delete(cityId);
    return assets;
  }

  /** 等待进行中的预取，完成后取走缓存；没有进行中的任务时等同于 take */
  async waitFor(cityId: CityId): Promise<LoadedAssets | null> {
    const inflight = this.pending.get(cityId);
    if (inflight) await inflight;
    return this.take(cityId);
  }

  getState(cityId: CityId): PrefetchState {
    const state = this.states.get(cityId);
    return { ...(state ?? createState(cityId)) };
  }

  dispose(): void {
    this.cache.clear();
    this.pending.clear();
    this.states.clear();
  }

  private async run(
    cityId: CityId,
    state: PrefetchState,
    resolve: (assets: LoadedAssets | null) => void,
  ): Promise<void> {
    const startedAt = this.now();
    state.startedAtMs = startedAt;
    try {
      const assets = await this.load(cityId);
      this.cache.set(cityId, assets);
      state.status = 'ready';
      state.bytes = assets.totalBytes;
      resolve(assets);
    } catch (error) {
      state.status = 'failed';
      state.error = error instanceof Error ? error.message : String(error);
      resolve(null);
    } finally {
      const finishedAt = this.now();
      state.finishedAtMs = finishedAt;
      state.durationMs = roundMs(Math.max(0, finishedAt - startedAt));
      this.pending.delete(cityId);
    }
  }
}
