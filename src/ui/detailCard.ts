import type { LabelDetail } from './labels';

/**
 * 神农城详情卡。
 *
 * 字段：中英标题、正文、位置经纬度、地形高程、定位来源、AI 插画占位。
 * 插画没有真实图片，因此用带「示意插画」角标的渐变占位，不伪造图片。
 * 开卡耗时由 open() 同步测量（DOM 构建 + 显隐），供 perf 快照与冒烟断言使用。
 */
export interface DetailCardData extends LabelDetail {
  lat: number;
  lon: number;
  /** 地形高程，米 */
  elevation: number;
  /** 插画占位文案 */
  illustrationLabel: string;
}

export interface DetailCard {
  open(data: DetailCardData): number;
  close(): void;
  isOpen(): boolean;
  getLastOpenMs(): number | null;
  getCurrentId(): string | null;
  dispose(): void;
}

function formatCoordinate(value: number, positive: string, negative: string): string {
  const direction = value >= 0 ? positive : negative;
  return `${Math.abs(value).toFixed(6)}° ${direction}`;
}

export function createDetailCard(root: HTMLElement): DetailCard {
  let openFlag = false;
  let lastOpenMs: number | null = null;
  let currentId: string | null = null;

  const head = document.createElement('header');
  head.className = 'card__head';

  const titles = document.createElement('div');
  titles.className = 'card__titles';

  const title = document.createElement('h2');
  title.className = 'card__title';

  const subtitle = document.createElement('span');
  subtitle.className = 'card__subtitle';

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'card__close';
  closeButton.setAttribute('aria-label', '关闭详情');
  closeButton.textContent = '×';

  titles.append(title, subtitle);
  head.append(titles, closeButton);

  const media = document.createElement('figure');
  media.className = 'card__media';
  const badge = document.createElement('span');
  badge.className = 'card__media-badge';
  const mediaHint = document.createElement('span');
  mediaHint.className = 'card__media-hint';
  media.append(badge, mediaHint);

  const body = document.createElement('p');
  body.className = 'card__body';

  const meta = document.createElement('dl');
  meta.className = 'card__meta';

  const rows: { key: string; label: string }[] = [
    { key: 'location', label: '位置经纬度' },
    { key: 'elevation', label: '地形高程' },
    { key: 'source', label: '定位来源' },
  ];
  const values = new Map<string, HTMLElement>();
  for (const row of rows) {
    const dt = document.createElement('dt');
    dt.textContent = row.label;
    const dd = document.createElement('dd');
    dd.dataset.cardField = row.key;
    meta.append(dt, dd);
    values.set(row.key, dd);
  }

  root.append(head, media, body, meta);
  root.hidden = true;

  function close(): void {
    openFlag = false;
    currentId = null;
    root.hidden = true;
    root.classList.remove('is-open');
  }

  closeButton.addEventListener('click', () => close());

  return {
    open(data: DetailCardData): number {
      const startedAt = performance.now();

      title.textContent = data.titleZh;
      subtitle.textContent = data.titleEn;
      body.textContent = data.body;
      badge.textContent = data.illustrationLabel;
      mediaHint.textContent = '无真实插画，使用渐变占位';

      const location = values.get('location');
      if (location) {
        location.textContent = `${formatCoordinate(data.lat, 'N', 'S')} / ${formatCoordinate(data.lon, 'E', 'W')}`;
      }
      const elevation = values.get('elevation');
      if (elevation) elevation.textContent = `${data.elevation.toFixed(1)} m（DEM 双线性插值）`;
      const source = values.get('source');
      if (source) source.textContent = data.source;

      root.hidden = false;
      root.classList.add('is-open');

      const elapsed = performance.now() - startedAt;
      openFlag = true;
      lastOpenMs = elapsed;
      currentId = data.titleZh;
      return elapsed;
    },
    close,
    isOpen: () => openFlag,
    getLastOpenMs: () => lastOpenMs,
    getCurrentId: () => currentId,
    dispose(): void {
      root.textContent = '';
      root.hidden = true;
      openFlag = false;
      currentId = null;
    },
  };
}
