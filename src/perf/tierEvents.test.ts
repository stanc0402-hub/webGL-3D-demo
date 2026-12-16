import { describe, expect, it } from 'vitest';
import { TierChangeLog } from './tierEvents';

describe('档位变更日志', () => {
  it('手动切档记 manual，带上当时的窗口 P95', () => {
    const log = new TierChangeLog();
    const event = log.recordManual({
      from: 'high',
      to: 'mid',
      atMs: 1234.56,
      windowP95: 17.567,
    });

    expect(event).not.toBeNull();
    expect(event!.source).toBe('manual');
    expect(event!.from).toBe('high');
    expect(event!.to).toBe('mid');
    expect(event!.atMs).toBe(1235);
    expect(event!.windowP95).toBe(17.57);
    expect(event!.windowIndex).toBeNull();
    expect(event!.budgetMs).toBeNull();
    expect(log.size).toBe(1);
  });

  it('没有窗口样本时 windowP95 记 null', () => {
    const log = new TierChangeLog();
    const event = log.recordManual({ from: 'high', to: 'low', atMs: 10, windowP95: null });
    expect(event!.windowP95).toBeNull();
  });

  it('档位没变不记录', () => {
    const log = new TierChangeLog();
    expect(log.recordManual({ from: 'high', to: 'high', atMs: 10, windowP95: 30 })).toBeNull();
    expect(log.size).toBe(0);
  });

  it('看门狗降档记 watchdog，保留窗口 P95 / 序号 / 预算', () => {
    const log = new TierChangeLog();
    const event = log.recordWatchdog({
      atMs: 9000,
      from: 'high',
      to: 'mid',
      windowP95: 24.31,
      windowIndex: 5,
      budgetMs: 20,
    });

    expect(event.source).toBe('watchdog');
    expect(event.atMs).toBe(9000);
    expect(event.windowP95).toBe(24.31);
    expect(event.windowIndex).toBe(5);
    expect(event.budgetMs).toBe(20);
  });

  it('按发生顺序保留两条来源不同的事件，reset 清空', () => {
    const log = new TierChangeLog();
    log.recordManual({ from: 'high', to: 'mid', atMs: 1000, windowP95: 17.6 });
    log.recordWatchdog({
      atMs: 2000,
      from: 'mid',
      to: 'low',
      windowP95: 26.1,
      windowIndex: 3,
      budgetMs: 25,
    });

    expect(log.list().map((event) => event.source)).toEqual(['manual', 'watchdog']);

    // list() 返回副本，外部改动不会污染内部记录
    const copy = log.list();
    copy.pop();
    expect(log.size).toBe(2);

    log.reset();
    expect(log.size).toBe(0);
    expect(log.list()).toEqual([]);
  });
});
