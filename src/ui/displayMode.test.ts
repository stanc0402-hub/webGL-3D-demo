import { describe, expect, it } from 'vitest';
import { displayTitle, parseDisplayView, withDisplayView } from './displayMode';

describe('展示模式 URL 状态', () => {
  it('?view=display 进入展示模式，其它值不进入', () => {
    expect(parseDisplayView('?view=display')).toBe(true);
    expect(parseDisplayView('?view=display&city=changsha')).toBe(true);
    expect(parseDisplayView('?city=changsha')).toBe(false);
    expect(parseDisplayView('?view=standard')).toBe(false);
    expect(parseDisplayView('')).toBe(false);
  });

  it('切城保持 view=display，退出只删 view', () => {
    const base = 'http://127.0.0.1:5173/?city=zhuzhou&quality=high';

    const displayUrl = new URL(withDisplayView(base, true));
    expect(displayUrl.searchParams.get('view')).toBe('display');
    expect(displayUrl.searchParams.get('city')).toBe('zhuzhou');
    expect(displayUrl.searchParams.get('quality')).toBe('high');

    // 切城只改 city，view 不动
    displayUrl.searchParams.set('city', 'changsha');
    expect(parseDisplayView(displayUrl.search)).toBe(true);

    const exitUrl = new URL(withDisplayView(displayUrl.toString(), false));
    expect(exitUrl.searchParams.get('view')).toBeNull();
    expect(exitUrl.searchParams.get('city')).toBe('changsha');
    expect(exitUrl.searchParams.get('quality')).toBe('high');
  });

  it('标题卡同时有中文与英文城市名', () => {
    expect(displayTitle('zhuzhou')).toEqual({ zh: '株洲', en: 'Zhuzhou' });
    expect(displayTitle('changsha')).toEqual({ zh: '长沙', en: 'Changsha' });
  });
});
