import type { CityId } from '../cities';
import { cityOption } from '../cities';

/**
 * 展示模式入口与 URL 状态（纯函数，可单测）。
 *
 * - `?view=display` 进入展示模式，与 `?city=zhuzhou|changsha` 互不干扰；
 * - 切城只改 `city` 参数，`view` 保持不变，因此展示模式在切城后仍然生效；
 * - 退出展示只删 `view`，其它查询参数原样保留。
 */

export function parseDisplayView(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get('view') === 'display';
}

/** 生成新的完整 URL：active 时写入 view=display，否则删除 view */
export function withDisplayView(href: string, active: boolean): string {
  const url = new URL(href);
  if (active) url.searchParams.set('view', 'display');
  else url.searchParams.delete('view');
  return url.toString();
}

/** 标题卡文案：中文 + 英文 */
export function displayTitle(city: CityId): { zh: string; en: string } {
  return { zh: cityOption(city).nameZh, en: cityOption(city).nameEn };
}
