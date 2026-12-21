import type { WaterLayer } from '../assets/schema';
import type { PoiKind } from '../poi/pois';
import type { ProjectedPoint } from './labels';

/**
 * 展示模式标签：圆形图标 + 胶囊 + 引线 + 圆点。
 *
 * 与标准模式（`src/ui/labels.ts`）解耦：
 * - 图标是内联 SVG（地标 / 公园 / 桥梁 / 广场 / 水系五类），不引入外部图片；
 * - 每城 10–14 个、不显示路名、不做分层，全部常显，靠屏幕 AABB 去除重叠；
 * - 切城时整批重建，不复用旧 DOM，避免残留。
 */

export type DisplayIconKind = 'landmark' | 'park' | 'bridge' | 'plaza' | 'water';

export const DISPLAY_ICON_KINDS: readonly DisplayIconKind[] = [
  'landmark',
  'park',
  'bridge',
  'plaza',
  'water',
] as const;

/** 五类圆形图标（24×24 线性 SVG，颜色继承 currentColor） */
export const DISPLAY_ICON_SVG: Readonly<Record<DisplayIconKind, string>> = {
  landmark:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3"/><path d="M9 6h6l-1 3h-4L9 6Z"/><path d="M8 21v-7l4-2 4 2v7"/><path d="M4 21h16"/></svg>',
  park:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 6 12h3l-3 5h12l-3-5h3L12 3Z"/><path d="M12 17v4"/></svg>',
  bridge:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h18"/><path d="M5 18v-4a7 7 0 0 1 14 0v4"/><path d="M9 18v-3.2"/><path d="M15 18v-3.2"/></svg>',
  plaza:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16"/><path d="M6 20v-6h12v6"/><path d="M12 14V5"/><path d="M8.5 8.5 12 5l3.5 3.5"/></svg>',
  water:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/></svg>',
} as const;

export const DISPLAY_KIND_LABEL: Readonly<Record<DisplayIconKind, string>> = {
  landmark: '地标',
  park: '公园',
  bridge: '桥梁',
  plaza: '广场',
  water: '水系',
} as const;

/** 展示标签（轻量，不携带详情卡字段） */
export interface DisplayLabelSpec {
  id: string;
  kind: DisplayIconKind;
  name: string;
  east: number;
  north: number;
}

export interface DisplayPoiInput {
  id: string;
  kind: PoiKind;
  titleZh: string;
  east: number;
  north: number;
}

/** POI / 设施 → 五类图标：广场、水系按名称识别，其余沿用 POI 类型 */
export function classifyDisplayKind(kind: PoiKind, name: string): DisplayIconKind {
  if (name.includes('广场')) return 'plaza';
  if (/(湖|溪|池|港|风光带|风景名胜区)/.test(name)) return 'water';
  return kind;
}

function ringCentroid(ring: readonly number[]): { east: number; north: number } {
  let east = 0;
  let north = 0;
  let count = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    east += ring[i];
    north += ring[i + 1];
    count += 1;
  }
  return count === 0 ? { east: 0, north: 0 } : { east: east / count, north: north / count };
}

/** 鞋带公式，仅用于「水系」标签按面积从大到小挑选 */
export function ringArea(ring: readonly number[]): number {
  let area = 0;
  const count = Math.floor(ring.length / 2);
  for (let i = 0; i < count; i += 1) {
    const j = (i + 1) % count;
    area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return Math.abs(area) / 2;
}

function pathLength(path: readonly number[]): number {
  let length = 0;
  for (let i = 0; i + 3 < path.length; i += 2) {
    length += Math.hypot(path[i + 2] - path[i], path[i + 3] - path[i + 1]);
  }
  return length;
}

function pathMidpoint(path: readonly number[]): { east: number; north: number } | null {
  const count = Math.floor(path.length / 2);
  if (count === 0) return null;
  const index = Math.floor(count / 2);
  return { east: path[index * 2], north: path[index * 2 + 1] };
}

export const DISPLAY_LABEL_CAP = 14;

/**
 * 从 POI + 水系派生展示标签：POI 优先，剩余名额补给有名字的水系（面积 / 长度从大到小）。
 * 每城上限 14；同名或包含关系视为重复，不重复标注。
 */
export function buildDisplayLabels(
  pois: readonly DisplayPoiInput[],
  water: Pick<WaterLayer, 'areas' | 'lines'>,
  cap = DISPLAY_LABEL_CAP,
): DisplayLabelSpec[] {
  const specs: DisplayLabelSpec[] = [];
  const names: string[] = [];

  const isDuplicate = (name: string): boolean =>
    names.some((used) => used === name || used.includes(name) || name.includes(used));

  const push = (spec: DisplayLabelSpec): void => {
    if (specs.length >= cap || isDuplicate(spec.name)) return;
    specs.push(spec);
    names.push(spec.name);
  };

  for (const poi of pois) {
    // 不显示路名：POI 里以「路 / 大道 / 巷」结尾的条目（如湘江中路）在展示模式略过
    if (/(路|大道|巷)$/.test(poi.titleZh)) continue;
    push({
      id: poi.id,
      kind: classifyDisplayKind(poi.kind, poi.titleZh),
      // 程序化公园在资产里就叫「程序化公园 P01」，展示模式只做文案收口
      name: poi.titleZh.replace(/^程序化公园\s*/, '公园 '),
      east: poi.east,
      north: poi.north,
    });
  }

  /** 只保留中心点落在 4km 方框内的水系，避免把框外湖泊标到沙盘外 */
  const insideBoard = (point: { east: number; north: number }): boolean =>
    Math.abs(point.east) <= 2000 && Math.abs(point.north) <= 2000;

  const areas = water.areas
    .map((area, index) => ({
      index,
      name: area.name,
      center: area.ring ? ringCentroid(area.ring) : null,
      area: area.ring ? ringArea(area.ring) : 0,
    }))
    .filter((item): item is { index: number; name: string; center: { east: number; north: number }; area: number } =>
      typeof item.name === 'string' && item.name.length > 0 && item.center !== null,
    )
    .sort((a, b) => b.area - a.area);

  for (const item of areas) {
    if (specs.length >= cap) break;
    if (!insideBoard(item.center)) continue;
    push({
      id: `water-area-${item.index}`,
      kind: 'water',
      name: item.name,
      east: item.center.east,
      north: item.center.north,
    });
  }

  const lines = water.lines
    .map((line, index) => ({
      index,
      name: line.name,
      center: line.path ? pathMidpoint(line.path) : null,
      length: line.path ? pathLength(line.path) : 0,
    }))
    .filter((item): item is { index: number; name: string; center: { east: number; north: number }; length: number } =>
      typeof item.name === 'string' && item.name.length > 0 && item.center !== null,
    )
    .sort((a, b) => b.length - a.length);

  for (const item of lines) {
    if (specs.length >= cap) break;
    if (!insideBoard(item.center)) continue;
    push({
      id: `water-line-${item.index}`,
      kind: 'water',
      name: item.name,
      east: item.center.east,
      north: item.center.north,
    });
  }

  return specs;
}

/** 胶囊尺寸估算（图标 22px + 间距 + 文字），用于屏幕 AABB 剔除 */
export function displayLabelBox(name: string): {
  width: number;
  height: number;
  offsetY: number;
} {
  return {
    width: name.length * 12 + 52,
    height: 30,
    // 胶囊底边距锚点 36px，高度 30px
    offsetY: 66,
  };
}

export interface DisplayLabelViewport {
  width: number;
  height: number;
}

export interface DisplayLabelStats {
  total: number;
  visible: number;
  landmark: number;
  park: number;
  bridge: number;
  plaza: number;
  water: number;
}

export interface DisplayLabelProjector {
  (east: number, north: number): ProjectedPoint;
}

export interface DisplayLabelLayerOptions {
  root: HTMLElement;
  projector: DisplayLabelProjector;
  /** 可点击标签（展示模式的地标）被点中时回调 */
  onSelect?: (spec: DisplayLabelSpec) => void;
  /** 哪些标签可点击；缺省不可点击 */
  isSelectable?: (spec: DisplayLabelSpec) => boolean;
}

/** 展示标签 DOM 层：逐帧只写 transform / opacity */
export class DisplayLabelLayer {
  private readonly root: HTMLElement;
  private readonly projector: DisplayLabelProjector;
  private readonly onSelect?: (spec: DisplayLabelSpec) => void;
  private readonly isSelectable?: (spec: DisplayLabelSpec) => boolean;
  private readonly elements = new Map<string, HTMLElement>();
  private readonly opacities = new Map<string, number>();
  /** 四层引线高度（0 / 22 / 44 / 66px）：碰撞时依次换层避让，尽量不丢标签 */
  private readonly liftIndex = new Map<string, number>();
  private readonly currentLift = new Map<string, number>();
  /** 当前可点击的标签 id 与规格（点击时读取最新 spec） */
  private readonly selectableIds = new Set<string>();
  private readonly specById = new Map<string, DisplayLabelSpec>();
  private specs: readonly DisplayLabelSpec[] = [];
  private visibleCount = 0;
  private hidden = false;
  /** 展示缩放的全局淡出系数（1 = 全景，0 = 近景完全让位给建筑） */
  private zoomFade = 1;

  constructor(options: DisplayLabelLayerOptions) {
    this.root = options.root;
    this.projector = options.projector;
    this.onSelect = options.onSelect;
    this.isSelectable = options.isSelectable;
  }

  setSpecs(specs: readonly DisplayLabelSpec[]): void {
    this.specs = specs;
    this.specById.clear();
    this.selectableIds.clear();
    const ids = new Set(specs.map((spec) => spec.id));
    for (const [id, element] of this.elements) {
      if (ids.has(id)) continue;
      element.remove();
      this.elements.delete(id);
      this.opacities.delete(id);
      this.liftIndex.delete(id);
      this.currentLift.delete(id);
    }
    specs.forEach((spec, index) => {
      this.specById.set(spec.id, spec);
      const selectable = Boolean(this.onSelect) && (this.isSelectable?.(spec) ?? false);
      if (selectable) this.selectableIds.add(spec.id);

      let el = this.elements.get(spec.id);
      if (!el) {
        const level = index % 4;
        const lift = level * 22;
        el = document.createElement('div');
        el.className = 'display-label';
        el.dataset.kind = spec.kind;
        el.dataset.labelId = spec.id;
        el.style.setProperty('--lift', `${lift}px`);
        el.innerHTML =
          '<span class="display-label__dot"></span>' +
          '<span class="display-label__leader"></span>' +
          '<span class="display-label__capsule">' +
          `<span class="display-label__icon">${DISPLAY_ICON_SVG[spec.kind]}</span>` +
          '<span class="display-label__name"></span>' +
          '</span>';
        this.root.append(el);
        this.elements.set(spec.id, el);
        this.opacities.set(spec.id, 0);
        this.liftIndex.set(spec.id, level);
        this.currentLift.set(spec.id, lift);
        // 标签点击 / 回车也算点中地标；是否生效由 selectableIds 决定
        el.addEventListener('click', () => this.handleSelect(spec.id));
        el.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          this.handleSelect(spec.id);
        });
      }
      const nameEl = el.querySelector<HTMLElement>('.display-label__name');
      if (nameEl) nameEl.textContent = spec.name;
      // 可点击标签加手型与键盘可达性；不可点击的保持纯装饰
      el.classList.toggle('display-label--selectable', selectable);
      if (selectable) {
        el.setAttribute('role', 'button');
        el.tabIndex = 0;
      } else {
        el.removeAttribute('role');
        el.removeAttribute('tabindex');
      }
      const currentOpacity = this.opacities.get(spec.id) ?? 0;
      el.style.pointerEvents = currentOpacity > 0 && selectable ? 'auto' : 'none';
    });
  }

  private handleSelect(id: string): void {
    if (!this.onSelect || !this.selectableIds.has(id)) return;
    const spec = this.specById.get(id);
    if (spec) this.onSelect(spec);
  }

  setVisible(visible: boolean): void {
    this.hidden = !visible;
    this.root.hidden = !visible;
  }

  isVisible(): boolean {
    return !this.hidden;
  }

  /**
   * 展示缩放淡出：全景为 1，推近时按距离收敛到 0。
   * 量化到 1/64，避免每帧都写 DOM 样式。
   */
  setZoomFade(fade: number): void {
    const clamped = Number.isFinite(fade) ? Math.min(1, Math.max(0, fade)) : 0;
    this.zoomFade = Math.round(clamped * 64) / 64;
  }

  getZoomFade(): number {
    return this.zoomFade;
  }

  getSpecs(): readonly DisplayLabelSpec[] {
    return this.specs;
  }

  private setOpacity(id: string, value: number): void {
    if (this.opacities.get(id) === value) return;
    this.opacities.set(id, value);
    const el = this.elements.get(id);
    if (!el) return;
    el.style.opacity = String(value);
    // 只有「可见 + 可点击」的标签接收指针事件，淡出 / 剔重后的标签不拦截画布点击
    el.style.pointerEvents = value > 0 && this.selectableIds.has(id) ? 'auto' : 'none';
  }

  update(viewport: DisplayLabelViewport): void {
    if (this.hidden) return;
    if (this.zoomFade <= 0) {
      for (const spec of this.specs) this.setOpacity(spec.id, 0);
      this.visibleCount = 0;
      return;
    }
    const placed: { x: number; y: number; width: number; height: number }[] = [];
    const margin = 120;
    let visible = 0;

    for (const spec of this.specs) {
      const el = this.elements.get(spec.id);
      if (!el) continue;
      const point = this.projector(spec.east, spec.north);
      if (
        !point.visible ||
        point.x < -margin ||
        point.y < -margin ||
        point.x > viewport.width + margin ||
        point.y > viewport.height + margin
      ) {
        this.setOpacity(spec.id, 0);
        continue;
      }

      const box = displayLabelBox(spec.name);
      const baseLevel = this.liftIndex.get(spec.id) ?? 0;
      let rect: { x: number; y: number; width: number; height: number } | null = null;
      let lift = 0;
      // 依次尝试 4 个引线高度，找到第一个不重叠的槽位；都冲突才隐藏
      for (let levelIndex = 0; levelIndex < 4; levelIndex += 1) {
        const level = (baseLevel + levelIndex) % 4;
        const candidateLift = level * 22;
        const candidate = {
          x: point.x - box.width / 2,
          y: point.y - box.offsetY - candidateLift,
          width: box.width,
          height: box.height,
        };
        const overlaps = placed.some(
          (other) =>
            candidate.x - 2 < other.x + other.width &&
            candidate.x + candidate.width + 2 > other.x &&
            candidate.y - 2 < other.y + other.height &&
            candidate.y + candidate.height + 2 > other.y,
        );
        if (overlaps) continue;
        rect = candidate;
        lift = candidateLift;
        break;
      }
      if (!rect) {
        this.setOpacity(spec.id, 0);
        continue;
      }

      if (this.currentLift.get(spec.id) !== lift) {
        this.currentLift.set(spec.id, lift);
        el.style.setProperty('--lift', `${lift}px`);
      }
      placed.push(rect);
      el.style.transform = `translate3d(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px, 0)`;
      this.setOpacity(spec.id, this.zoomFade);
      visible += 1;
    }

    this.visibleCount = visible;
  }

  getStats(): DisplayLabelStats {
    const stats: DisplayLabelStats = {
      total: this.specs.length,
      visible: this.visibleCount,
      landmark: 0,
      park: 0,
      bridge: 0,
      plaza: 0,
      water: 0,
    };
    for (const spec of this.specs) {
      if (this.opacities.get(spec.id) !== 1) continue;
      stats[spec.kind] += 1;
    }
    return stats;
  }

  dispose(): void {
    for (const el of this.elements.values()) el.remove();
    this.elements.clear();
    this.opacities.clear();
    this.liftIndex.clear();
    this.currentLift.clear();
    this.selectableIds.clear();
    this.specById.clear();
    this.specs = [];
    this.visibleCount = 0;
  }
}
