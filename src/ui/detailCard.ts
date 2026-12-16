import type { LabelDetail } from './labels';

/**
 * 详情卡（M1）：两种形态共用一套 DOM。
 *
 * - POI 卡：中英标题、正文、经纬度、DEM 高程、定位来源、AI 插画占位；
 * - 普通建筑卡：额外显示高度、估算层数、占地、几何来源与高度来源。
 *
 * 插画没有真实图片，因此用带「示意插画」角标的渐变占位，不伪造图片。
 * 开卡耗时由 open() 同步测量（DOM 构建 + 显隐），供 perf 快照与冒烟断言使用。
 */
export type CardMode = 'poi' | 'building';

export interface DetailCardData extends LabelDetail {
  /** 卡片唯一键：POI id 或 building-<记录下标> */
  id: string;
  mode?: CardMode;
  lat: number;
  lon: number;
  /** 地形高程，米 */
  elevation: number;
  /** 插画占位文案；普通建筑卡不传，直接隐藏插画区 */
  illustrationLabel?: string;
  /** 类型行：POI · 公园 / 普通建筑 */
  kindLabel?: string;
  /** 普通建筑：高度，米 */
  heightM?: number;
  /** 普通建筑：估算层数 */
  floors?: number;
  /** 普通建筑：占地，平方米 */
  footprintM2?: number;
  /** 普通建筑：高度来源说明 */
  heightSource?: string;
}

export interface DetailCard {
  open(data: DetailCardData): number;
  close(): void;
  isOpen(): boolean;
  getLastOpenMs(): number | null;
  getCurrentId(): string | null;
  getCurrentMode(): CardMode | null;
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
  let currentMode: CardMode | null = null;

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

  const rowDefs: { key: string; label: string }[] = [
    { key: 'kind', label: '类型' },
    { key: 'location', label: '位置经纬度' },
    { key: 'elevation', label: '地形高程' },
    { key: 'source', label: '定位来源' },
    { key: 'height', label: '建筑高度' },
    { key: 'floors', label: '估算层数' },
    { key: 'footprint', label: '占地' },
    { key: 'heightSource', label: '高度来源' },
  ];
  const rows = new Map<string, { dt: HTMLElement; dd: HTMLElement }>();
  for (const row of rowDefs) {
    const dt = document.createElement('dt');
    dt.textContent = row.label;
    const dd = document.createElement('dd');
    dd.dataset.cardField = row.key;
    meta.append(dt, dd);
    rows.set(row.key, { dt, dd });
  }

  root.append(head, media, body, meta);
  root.hidden = true;

  function setRow(key: string, value: string | undefined): void {
    const row = rows.get(key);
    if (!row) return;
    const visible = value !== undefined && value !== '';
    row.dt.hidden = !visible;
    row.dd.hidden = !visible;
    row.dd.textContent = visible ? value : '';
  }

  function close(): void {
    openFlag = false;
    currentId = null;
    currentMode = null;
    root.hidden = true;
    root.classList.remove('is-open');
  }

  closeButton.addEventListener('click', () => close());

  return {
    open(data: DetailCardData): number {
      const startedAt = performance.now();
      const mode = data.mode ?? 'poi';

      title.textContent = data.titleZh;
      subtitle.textContent = data.titleEn;
      body.textContent = data.body;

      setRow(
        'kind',
        data.kindLabel ??
          (mode === 'poi' ? 'POI · 数据集地点' : '普通建筑'),
      );
      setRow(
        'location',
        `${formatCoordinate(data.lat, 'N', 'S')} / ${formatCoordinate(data.lon, 'E', 'W')}`,
      );
      setRow('elevation', `${data.elevation.toFixed(1)} m（DEM 双线性插值）`);
      setRow('source', data.source);
      setRow(
        'height',
        data.heightM === undefined ? undefined : `${data.heightM.toFixed(1)} m`,
      );
      setRow(
        'floors',
        data.floors === undefined ? undefined : `${data.floors} 层（按 3.2m/层估算）`,
      );
      setRow(
        'footprint',
        data.footprintM2 === undefined ? undefined : `${data.footprintM2.toFixed(0)} m²`,
      );
      setRow('heightSource', data.heightSource);

      if (data.illustrationLabel) {
        media.hidden = false;
        badge.textContent = data.illustrationLabel;
        mediaHint.textContent = '无真实插画，使用渐变占位';
      } else {
        media.hidden = true;
      }

      root.dataset.cardKind = mode;
      root.dataset.cardId = data.id;
      root.hidden = false;
      root.classList.add('is-open');

      const elapsed = performance.now() - startedAt;
      openFlag = true;
      lastOpenMs = elapsed;
      currentId = data.id;
      currentMode = mode;
      return elapsed;
    },
    close,
    isOpen: () => openFlag,
    getLastOpenMs: () => lastOpenMs,
    getCurrentId: () => currentId,
    getCurrentMode: () => currentMode,
    dispose(): void {
      root.textContent = '';
      root.hidden = true;
      openFlag = false;
      currentId = null;
      currentMode = null;
    },
  };
}
