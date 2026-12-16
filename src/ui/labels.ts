import type { LoadedAssets } from '../assets/loadAssets';
import type { Poi } from '../poi/pois';

/**
 * DOM 标签层。
 *
 * 设计要点：
 * - 胶囊 + 引线 + 定位点都用绝对定位的 DOM 节点，每帧只写 `transform` 与 `opacity`，
 *   不读任何布局（`offsetWidth` / `getBoundingClientRect` 一律不用），避免强制同步布局。
 * - 分层按「屏幕像素 / 米」判定：远层只出地标，中层加公园名，近层才出道路名与全部标签；
 *   层级切换只改 opacity（CSS transition 200ms 淡入淡出），不跳变。
 * - 同屏上限 40（low 档 20），超出按「权重分桶 × 距离」丢弃；
 *   权重排序每 250ms 重排一次，帧内只做屏幕 AABB 碰撞剔除。
 */

export type LabelKind = 'landmark' | 'district' | 'park' | 'bridge' | 'road';

export type LabelLayerName = 'far' | 'mid' | 'near';

/** 标签详情（地标专用） */
export interface LabelDetail {
  titleZh: string;
  titleEn: string;
  body: string;
  /** 定位来源说明 */
  source: string;
}

export interface LabelSpec {
  id: string;
  kind: LabelKind;
  name: string;
  /** ENU 东向，米 */
  east: number;
  /** ENU 北向，米 */
  north: number;
  /** 权重桶：地标 4 > 公园 3 > 片区 2 > 道路 1 */
  bucket: number;
  /** 同桶内优先级（道路按等级排序），非道路为 0 */
  rank: number;
  detail?: LabelDetail;
}

/** 各层允许出现的标签类型 */
export const LABEL_LAYER_KINDS: Readonly<Record<LabelLayerName, readonly LabelKind[]>> = {
  far: ['landmark'],
  mid: ['landmark', 'park', 'bridge'],
  near: ['landmark', 'park', 'bridge', 'district', 'road'],
} as const;

/** 像素/米阈值：低于 farMax 是远层，低于 midMax 是中层，否则近层 */
export const LABEL_PPM_THRESHOLDS = { farMax: 0.35, midMax: 0.75 } as const;

/** 同屏标签上限 */
export const LABEL_CAP = { default: 40, low: 20, road: 20 } as const;

/** 重排间隔，毫秒 */
export const LABEL_RERANK_MS = 250;

/** 权重桶 */
export const LABEL_BUCKET: Readonly<Record<LabelKind, number>> = {
  landmark: 4,
  park: 3,
  bridge: 3,
  district: 2,
  road: 1,
} as const;

/** 道路等级 → 排序权重 */
const ROAD_CLASS_RANK: Readonly<Record<string, number>> = {
  primary: 5,
  primary_link: 5,
  secondary: 4,
  secondary_link: 4,
  tertiary: 3,
  tertiary_link: 3,
};

/** 只取主干/次干/支路级别的道路名做候选，其余等级不上标签 */
const ROAD_MIN_CLASS_RANK = 3;

/** 片区名（示意名，不对应真实行政区） */
const DISTRICTS: readonly { id: string; name: string; east: number; north: number }[] = [
  { id: 'district-xiangjiang', name: '湘江湾片区', east: -760, north: 880 },
  { id: 'district-shennong', name: '神农城片区', east: 220, north: 160 },
  { id: 'district-liyu', name: '栗雨片区', east: 1080, north: -820 },
];

/** 神农城地标：M0 数据集的 ENU 原点 */
export const LANDMARK_ID = 'landmark-shennongcheng';

export function layerForPixelsPerMeter(ppm: number): LabelLayerName {
  if (!Number.isFinite(ppm) || ppm < LABEL_PPM_THRESHOLDS.farMax) return 'far';
  if (ppm < LABEL_PPM_THRESHOLDS.midMax) return 'mid';
  return 'near';
}

/** 某类型在某层的目标不透明度 */
export function labelOpacity(kind: LabelKind, layer: LabelLayerName): number {
  return LABEL_LAYER_KINDS[layer].includes(kind) ? 1 : 0;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 胶囊尺寸估算（按中文字符数近似，避免每帧测量文本） */
export function labelBox(kind: LabelKind, name: string): {
  width: number;
  height: number;
  offsetY: number;
} {
  const charWidth = kind === 'road' ? 10 : 11;
  const width = Math.max(28, name.length * charWidth + 18);
  const height = kind === 'landmark' ? 22 : 18;
  // 引线长度 24px，胶囊底部再留 2px 间距
  return { width, height, offsetY: 26 };
}

/** 轴对齐矩形相交（含 2px 内边距） */
export function rectsOverlap(a: ScreenRect, b: ScreenRect, padding = 2): boolean {
  return (
    a.x - padding < b.x + b.width &&
    a.x + a.width + padding > b.x &&
    a.y - padding < b.y + b.height &&
    a.y + a.height + padding > b.y
  );
}

interface RankedCandidate {
  spec: LabelSpec;
  distance: number;
}

/**
 * 权重分桶排序：先按 bucket 降序，再按 rank 降序，同桶同 rank 按距离升序。
 * 截断时道路单独再受 20 条限制。
 */
export function rankLabels(
  specs: readonly LabelSpec[],
  layer: LabelLayerName,
  cameraEast: number,
  cameraNorth: number,
  cap: number = LABEL_CAP.default,
): LabelSpec[] {
  const allowed = new Set(LABEL_LAYER_KINDS[layer]);
  const candidates: RankedCandidate[] = [];

  for (const spec of specs) {
    if (!allowed.has(spec.kind)) continue;
    candidates.push({
      spec,
      distance: Math.hypot(cameraEast - spec.east, cameraNorth - spec.north),
    });
  }

  candidates.sort((a, b) => {
    if (a.spec.bucket !== b.spec.bucket) return b.spec.bucket - a.spec.bucket;
    if (a.spec.rank !== b.spec.rank) return b.spec.rank - a.spec.rank;
    if (a.distance !== b.distance) return a.distance - b.distance;
    return a.spec.id < b.spec.id ? -1 : 1;
  });

  const result: LabelSpec[] = [];
  let roadCount = 0;
  for (const candidate of candidates) {
    if (result.length >= cap) break;
    if (candidate.spec.kind === 'road') {
      if (roadCount >= LABEL_CAP.road) continue;
      roadCount += 1;
    }
    result.push(candidate.spec);
  }
  return result;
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

function pathMidpoint(path: readonly number[]): { east: number; north: number } | null {
  const count = Math.floor(path.length / 2);
  if (count === 0) return null;
  const index = Math.floor(count / 2);
  return { east: path[index * 2], north: path[index * 2 + 1] };
}

/**
 * 从真实资产派生全部标签候选（地标 1 + 公园 10 + 桥梁 + 道路 + 片区 3）。
 *
 * 传入 pois 时（M1），地标 / 公园 / 桥梁标签直接复用 POI 数据并带上详情，
 * 近层点击才能开对应卡；不传 pois 时保持 M0 的轻量标签行为（单测 / 旧调用方）。
 */
export function buildLabelSpecs(
  assets: Pick<LoadedAssets, 'parks' | 'roads'>,
  pois: readonly Poi[] = [],
): LabelSpec[] {
  const specs: LabelSpec[] = [];

  if (pois.length > 0) {
    for (const poi of pois) {
      specs.push({
        id: poi.id,
        kind: poi.kind,
        name: poi.titleZh,
        east: poi.east,
        north: poi.north,
        bucket: LABEL_BUCKET[poi.kind],
        // 桥梁与公园同桶，桥梁排前面（更少见、更值得先看到）
        rank: poi.kind === 'bridge' ? 1 : 0,
        detail: {
          titleZh: poi.titleZh,
          titleEn: poi.titleEn,
          body: poi.body,
          source: poi.source,
        },
      });
    }
  } else {
    specs.push({
      id: LANDMARK_ID,
      kind: 'landmark',
      name: '神农城',
      east: 0,
      north: 0,
      bucket: LABEL_BUCKET.landmark,
      rank: 0,
      detail: {
        titleZh: '神农城',
        titleEn: 'Shennong City',
        body: '以炎帝神农文化为主题的生态新城，含神农湖、神农塔与祭祀广场。M0 阶段使用程序化地形 + 真实路网 / 水系骨架，建筑为占位体块。',
        source: 'M0 数据集 ENU 原点（box_definition.json，27.8213698N / 113.1284767E）',
      },
    });

    assets.parks.items.forEach((park, index) => {
      const center = ringCentroid(park.ring ?? []);
      specs.push({
        id: `park-${index + 1}`,
        kind: 'park',
        name: park.name ?? `公园 ${index + 1}`,
        east: center.east,
        north: center.north,
        bucket: LABEL_BUCKET.park,
        rank: 0,
      });
    });
  }

  const seenRoads = new Set<string>();
  // 桥已经作为 POI 标签出现，同名的道路标签不再重复
  const poiNames = new Set(pois.map((poi) => poi.titleZh));
  for (const road of assets.roads.items) {
    if (!road.name) continue;
    if (poiNames.has(road.name)) continue;
    const rank = ROAD_CLASS_RANK[road.class] ?? 0;
    if (rank < ROAD_MIN_CLASS_RANK) continue;
    if (seenRoads.has(road.name)) continue;
    const midpoint = pathMidpoint(road.path);
    if (!midpoint) continue;
    seenRoads.add(road.name);
    specs.push({
      id: `road-${road.name}`,
      kind: 'road',
      name: road.name,
      east: midpoint.east,
      north: midpoint.north,
      bucket: LABEL_BUCKET.road,
      rank,
    });
  }

  for (const district of DISTRICTS) {
    specs.push({
      id: district.id,
      kind: 'district',
      name: district.name,
      east: district.east,
      north: district.north,
      bucket: LABEL_BUCKET.district,
      rank: 0,
    });
  }

  return specs;
}

/** 屏幕投影结果（由场景侧提供，避免标签层依赖相机实现） */
export interface ProjectedPoint {
  x: number;
  y: number;
  visible: boolean;
}

export interface LabelProjector {
  (east: number, north: number): ProjectedPoint;
}

export interface LabelViewport {
  width: number;
  height: number;
  /** 屏幕像素 / 米，用于分层 */
  pixelsPerMeter: number;
  /** 相机 ENU 坐标，用于权重排序 */
  cameraEast: number;
  cameraNorth: number;
}

export interface LabelLayerOptions {
  root: HTMLElement;
  projector: LabelProjector;
  onSelect: (spec: LabelSpec) => void;
}

export interface LabelStats {
  layer: LabelLayerName;
  cap: number;
  total: number;
  visible: number;
  landmark: number;
  park: number;
  bridge: number;
  road: number;
  district: number;
}

/** DOM 标签层：创建胶囊节点并逐帧更新 transform */
export class LabelLayer {
  private readonly root: HTMLElement;
  private readonly projector: LabelProjector;
  private readonly onSelect: (spec: LabelSpec) => void;
  private readonly elements = new Map<string, HTMLElement>();
  private readonly opacities = new Map<string, number>();

  private specs: readonly LabelSpec[] = [];
  private ranked: readonly LabelSpec[] = [];
  private layer: LabelLayerName = 'far';
  private cap: number = LABEL_CAP.default;
  private lastRankAt = Number.NEGATIVE_INFINITY;
  private focusedId: string | null = null;
  private visibleCount = 0;
  private paused = false;

  constructor(options: LabelLayerOptions) {
    this.root = options.root;
    this.projector = options.projector;
    this.onSelect = options.onSelect;
  }

  setSpecs(specs: readonly LabelSpec[]): void {
    this.specs = specs;
    for (const spec of specs) {
      if (this.elements.has(spec.id)) continue;

      const el = document.createElement('div');
      el.className = 'label';
      el.dataset.kind = spec.kind;
      el.dataset.labelId = spec.id;

      const dot = document.createElement('span');
      dot.className = 'label__dot';

      const leader = document.createElement('span');
      leader.className = 'label__leader';

      const capsule = document.createElement('button');
      capsule.type = 'button';
      capsule.className = 'label__capsule';
      capsule.textContent = spec.name;
      capsule.addEventListener('click', (event) => {
        event.stopPropagation();
        this.onSelect(spec);
      });

      el.append(dot, leader, capsule);
      this.root.append(el);
      this.elements.set(spec.id, el);
      this.opacities.set(spec.id, 0);
    }
    this.ranked = [];
    this.lastRankAt = Number.NEGATIVE_INFINITY;
  }

  setCap(cap: number): void {
    this.cap = cap;
    this.lastRankAt = Number.NEGATIVE_INFINITY;
  }

  /** 基准采集期间暂停重排与投影更新，避免把测量工具本身算进帧时间 */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.lastRankAt = Number.NEGATIVE_INFINITY;
  }

  setFocus(id: string | null): void {
    if (this.focusedId === id) return;
    if (this.focusedId) {
      this.elements.get(this.focusedId)?.classList.remove('is-focused');
    }
    this.focusedId = id;
    if (id) this.elements.get(id)?.classList.add('is-focused');
  }

  getLayer(): LabelLayerName {
    return this.layer;
  }

  getSpecs(): readonly LabelSpec[] {
    return this.specs;
  }

  setOpacity(id: string, value: number): void {
    if (this.opacities.get(id) === value) return;
    this.opacities.set(id, value);
    const el = this.elements.get(id);
    if (el) el.style.opacity = String(value);
  }

  /**
   * 每帧调用：每 250ms 重排一次候选；帧内只做投影 + 屏幕 AABB 剔除 + 写 transform。
   */
  update(now: number, viewport: LabelViewport): void {
    if (this.paused) return;
    const layer = layerForPixelsPerMeter(viewport.pixelsPerMeter);
    const layerChanged = layer !== this.layer;
    this.layer = layer;

    if (layerChanged || now - this.lastRankAt >= LABEL_RERANK_MS) {
      this.ranked = rankLabels(
        this.specs,
        layer,
        viewport.cameraEast,
        viewport.cameraNorth,
        this.cap,
      );
      this.lastRankAt = now;
    }

    const placed: ScreenRect[] = [];
    const margin = 90;
    let visible = 0;

    for (const spec of this.ranked) {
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

      const box = labelBox(spec.kind, spec.name);
      const rect: ScreenRect = {
        x: point.x - box.width / 2,
        y: point.y - box.offsetY - box.height,
        width: box.width,
        height: box.height,
      };

      if (placed.some((other) => rectsOverlap(other, rect))) {
        this.setOpacity(spec.id, 0);
        continue;
      }

      placed.push(rect);
      el.style.transform = `translate3d(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px, 0)`;
      this.setOpacity(spec.id, 1);
      visible += 1;
    }

    // 不在本帧候选里的标签淡出
    const rankedIds = new Set(this.ranked.map((spec) => spec.id));
    for (const spec of this.specs) {
      if (!rankedIds.has(spec.id)) this.setOpacity(spec.id, 0);
    }

    this.visibleCount = visible;
  }

  getStats(): LabelStats {
    const stats: LabelStats = {
      layer: this.layer,
      cap: this.cap,
      total: this.specs.length,
      visible: this.visibleCount,
      landmark: 0,
      park: 0,
      bridge: 0,
      road: 0,
      district: 0,
    };
    for (const spec of this.ranked) {
      if (this.opacities.get(spec.id) !== 1) continue;
      stats[spec.kind] += 1;
    }
    return stats;
  }

  dispose(): void {
    for (const el of this.elements.values()) el.remove();
    this.elements.clear();
    this.opacities.clear();
    this.ranked = [];
  }
}
