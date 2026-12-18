import { describe, expect, it } from 'vitest';
import type { CityId } from '../cities';
import type { LoadedAssets } from './loadAssets';
import { AssetPrefetcher, type PrefetchState } from './assetPrefetch';

/** 只带预取需要的字段；其余资产字段在切城前不会被读 */
function fakeAssets(cityId: CityId, totalBytes = 1_000): LoadedAssets {
  return { cityId, totalBytes } as LoadedAssets;
}

function createHarness(options: { fail?: Error } = {}) {
  let clock = 100;
  const tasks: (() => void)[] = [];
  const loads: CityId[] = [];
  const prefetcher = new AssetPrefetcher({
    load: async (cityId) => {
      loads.push(cityId);
      clock += 8;
      if (options.fail) throw options.fail;
      return fakeAssets(cityId, 938_557);
    },
    now: () => clock,
    schedule: (task) => tasks.push(task),
  });

  const flush = async (): Promise<void> => {
    while (tasks.length > 0) {
      const task = tasks.shift();
      task?.();
      // 让 load / run 的 await 链走完
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
  };

  return { prefetcher, loads, tasks, flush, tick: (ms: number) => (clock += ms) };
}

describe('AssetPrefetcher', () => {
  it('空闲任务未执行前不发起加载，执行后缓存资产并记录时机 / 体积', async () => {
    const { prefetcher, loads, tasks, flush } = createHarness();

    const promise = prefetcher.prefetch('changsha');
    expect(tasks).toHaveLength(1);
    expect(loads).toEqual([]);
    const queued = prefetcher.getState('changsha');
    expect(queued.status).toBe('pending');
    expect(queued.requestedAtMs).toBe(100);
    expect(queued.startedAtMs).toBeNull();

    await flush();
    const assets = await promise;
    expect(assets?.cityId).toBe('changsha');
    expect(loads).toEqual(['changsha']);

    const state = prefetcher.getState('changsha');
    expect(state.status).toBe('ready');
    expect(state.bytes).toBe(938_557);
    expect(state.startedAtMs).toBe(100);
    expect(state.finishedAtMs).toBe(108);
    expect(state.durationMs).toBe(8);
    expect(prefetcher.isCached('changsha')).toBe(true);
  });

  it('同一个城市重复调用只加载一次，已缓存时直接命中', async () => {
    const { prefetcher, loads, flush } = createHarness();

    const first = prefetcher.prefetch('changsha');
    const second = prefetcher.prefetch('changsha');
    expect(second).toBe(first);
    await flush();
    await first;
    expect(loads).toEqual(['changsha']);

    const cachedCall = prefetcher.prefetch('changsha');
    await expect(cachedCall).resolves.toMatchObject({ cityId: 'changsha' });
    expect(loads).toEqual(['changsha']);
    expect(prefetcher.shouldPrefetch('changsha')).toBe(false);
  });

  it('take 只能取走一次；取走后允许重新预取', async () => {
    const { prefetcher, flush } = createHarness();
    void prefetcher.prefetch('changsha');
    await flush();

    const assets = prefetcher.take('changsha');
    expect(assets?.totalBytes).toBe(938_557);
    expect(prefetcher.take('changsha')).toBeNull();
    expect(prefetcher.isCached('changsha')).toBe(false);
    expect(prefetcher.shouldPrefetch('changsha')).toBe(true);
  });

  it('预取进行中切城：waitFor 等到完成并取走缓存，不重复加载', async () => {
    const { prefetcher, loads, flush } = createHarness();
    void prefetcher.prefetch('changsha');

    const waited = prefetcher.waitFor('changsha');
    await flush();
    await expect(waited).resolves.toMatchObject({ cityId: 'changsha' });
    expect(loads).toEqual(['changsha']);
    expect(prefetcher.take('changsha')).toBeNull();
  });

  it('没有进行中的预取时 waitFor 等价 take', async () => {
    const { prefetcher } = createHarness();
    await expect(prefetcher.waitFor('changsha')).resolves.toBeNull();
  });

  it('预取失败不抛出，标记 failed 并允许手动重试', async () => {
    const failure = new Error('HTTP 503');
    const { prefetcher, loads, flush } = createHarness({ fail: failure });

    const promise = prefetcher.prefetch('changsha');
    await flush();
    await expect(promise).resolves.toBeNull();

    const failed: PrefetchState = prefetcher.getState('changsha');
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('503');
    expect(prefetcher.isCached('changsha')).toBe(false);
    expect(prefetcher.shouldPrefetch('changsha')).toBe(false);
    expect(loads).toEqual(['changsha']);

    // 手动重试仍会重新发起（失败只影响自动预取）
    void prefetcher.prefetch('changsha');
    await flush();
    expect(loads).toEqual(['changsha', 'changsha']);
  });

  it('未知城市的状态为 idle，不伪造数值', () => {
    const { prefetcher } = createHarness();
    expect(prefetcher.getState('zhuzhou')).toMatchObject({
      cityId: 'zhuzhou',
      status: 'idle',
      bytes: 0,
      requestedAtMs: null,
      error: null,
    });
  });
});
