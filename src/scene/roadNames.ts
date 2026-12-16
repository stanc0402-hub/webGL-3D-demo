import * as THREE from 'three';
import type { RoadFeature } from '../assets/schema';

/**
 * 贴地路名（M1 第二批）的纯逻辑：选路、方向角、优先级、图集 UV 与几何顶点。
 *
 * 为什么从 DOM 标签搬走：道路有 140 条带名记录 / 57 个唯一名称，DOM 胶囊必须
 * 逐帧投影 + 碰撞，近层同屏 10 条以上就开始互相遮挡；改成贴地静态网格后
 * 整个世界只占 1 个 draw call，缩放时只改顶点 alpha，不再新建 / 销毁 DOM。
 */

/** 烘焙进图集的路名总量上限 */
export const ROAD_NAME_TOTAL_CAP = 200;

/** 单屏同时可见路名上限 */
export const ROAD_NAME_SCREEN_CAP = 60;

/** 图集宽度（2 的幂，便于 mipmap）；高度按 55 个中文路名实际占用裁到 768 */
export const ROAD_NAME_ATLAS_WIDTH = 2048;
export const ROAD_NAME_ATLAS_HEIGHT = 768;

/** 图集字号（像素）；中文 + 拉丁字符共用系统无衬线 */
export const ROAD_NAME_FONT_PX = 56;

/** 文字离地高度，避免与地形 z-fighting / 被坡度裁断 */
export const ROAD_NAME_LIFT_M = 1.6;

/** 字面世界高度，米（宽度按图集长宽比推算） */
export const ROAD_NAME_HEIGHT_M = 32;

/** 单条路名最大世界宽度，米：超长英文名按比例缩矮，避免横跨多个街区 */
export const ROAD_NAME_MAX_WIDTH_M = 130;

/** 沿道路长度方向的分段数：让长名字跟随地形起伏 */
export const ROAD_NAME_SEGMENTS = 4;

/** 相机像素/米低于 min 完全淡出，高于 full 完全显示 */
export const ROAD_NAME_FADE = { min: 0.6, full: 0.85 } as const;

/** 道路等级权重（与 DOM 标签的排序口径一致） */
export const ROAD_CLASS_WEIGHT: Readonly<Record<string, number>> = {
  primary: 5,
  primary_link: 5,
  secondary: 4,
  secondary_link: 4,
  tertiary: 3,
  tertiary_link: 3,
};

export interface RoadNameLabel {
  id: string;
  /** 直接使用 roads.json 的 name，不翻译、不补史实 */
  name: string;
  roadClass: string;
  /** 等级权重，用于截断与重叠时丢低优先级 */
  weight: number;
  /** 折线中点 ENU 东向 */
  east: number;
  /** 折线中点 ENU 北向 */
  north: number;
  /** 文字方向角（场景 x/z 平面，弧度），已翻转成不倒置 */
  angle: number;
  /** 折线总长，米（同等级时长的优先） */
  length: number;
}

export function roadClassWeight(roadClass: string): number {
  return ROAD_CLASS_WEIGHT[roadClass] ?? 0;
}

function segmentLength(path: readonly number[]): number {
  let total = 0;
  for (let i = 0; i + 3 < path.length; i += 2) {
    total += Math.hypot(path[i + 2] - path[i], path[i + 3] - path[i + 1]);
  }
  return total;
}

/**
 * 折线中点与中点所在段的方向。
 * 返回场景方向角 atan2(-dn, de)（场景 z 朝南），并翻转 180° 避免文字倒置。
 */
export function roadDirectionAngle(path: readonly number[]): number {
  const sampled = samplePathMidpoint(path);
  if (!sampled) return 0;
  let angle = Math.atan2(-sampled.dn, sampled.de);
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  return angle;
}

export interface PathSample {
  east: number;
  north: number;
  /** 中点所在段的 ENU 方向（未归一化） */
  de: number;
  dn: number;
}

/** 按长度取折线中点，避免长段/短段顶点密度影响位置 */
export function samplePathMidpoint(path: readonly number[]): PathSample | null {
  const points: { east: number; north: number }[] = [];
  for (let i = 0; i + 1 < path.length; i += 2) {
    points.push({ east: path[i], north: path[i + 1] });
  }
  if (points.length === 0) return null;
  if (points.length === 1) {
    return { east: points[0].east, north: points[0].north, de: 1, dn: 0 };
  }

  let total = 0;
  const lengths: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const length = Math.hypot(
      points[i + 1].east - points[i].east,
      points[i + 1].north - points[i].north,
    );
    lengths.push(length);
    total += length;
  }
  if (total === 0) {
    return { east: points[0].east, north: points[0].north, de: 1, dn: 0 };
  }

  let target = total / 2;
  for (let i = 0; i < lengths.length; i += 1) {
    if (target <= lengths[i] || i === lengths.length - 1) {
      const de = points[i + 1].east - points[i].east;
      const dn = points[i + 1].north - points[i].north;
      const ratio = lengths[i] === 0 ? 0 : Math.min(1, target / lengths[i]);
      return {
        east: points[i].east + de * ratio,
        north: points[i].north + dn * ratio,
        de: de === 0 && dn === 0 ? 1 : de,
        dn,
      };
    }
    target -= lengths[i];
  }

  const last = points[points.length - 1];
  return { east: last.east, north: last.north, de: 1, dn: 0 };
}

export interface SelectRoadNameOptions {
  /** 总量上限，默认 200 */
  cap?: number;
  /** 与 POI 重名的道路不再重复烘焙（例如桥名） */
  excludeNames?: Iterable<string>;
}

/**
 * 唯一名称去重后按「等级权重 → 折线长度 → 名称」排序，截断到 cap。
 * 输出顺序确定，便于图集缓存命中。
 */
export function selectRoadNameLabels(
  roads: readonly RoadFeature[],
  options: SelectRoadNameOptions = {},
): RoadNameLabel[] {
  const cap = Math.max(0, options.cap ?? ROAD_NAME_TOTAL_CAP);
  const excluded = new Set(options.excludeNames ?? []);

  // 同名道路取最长的一条作为代表，保证标签落在信息量最大的折线上
  const byName = new Map<string, { road: RoadFeature; length: number }>();
  for (const road of roads) {
    if (!road.name || excluded.has(road.name)) continue;
    const length = segmentLength(road.path);
    const existing = byName.get(road.name);
    if (!existing || length > existing.length) {
      byName.set(road.name, { road, length });
    }
  }

  const entries = [...byName.values()]
    .map(({ road, length }) => ({ road, length }))
    .sort((a, b) => {
      const weightDiff = roadClassWeight(b.road.class) - roadClassWeight(a.road.class);
      if (weightDiff !== 0) return weightDiff;
      if (b.length !== a.length) return b.length - a.length;
      return (a.road.name ?? '') < (b.road.name ?? '') ? -1 : 1;
    })
    .slice(0, cap);

  const labels: RoadNameLabel[] = [];
  for (const { road, length } of entries) {
    if (!road.name) continue;
    const sample = samplePathMidpoint(road.path);
    if (!sample) continue;
    labels.push({
      id: `roadname-${road.name}`,
      name: road.name,
      roadClass: road.class,
      weight: roadClassWeight(road.class),
      east: sample.east,
      north: sample.north,
      angle: roadDirectionAngle(road.path),
      length,
    });
  }
  return labels;
}

export interface ProjectedRoadName {
  x: number;
  y: number;
  visible: boolean;
  /** 屏幕宽度，像素 */
  width: number;
  /** 屏幕高度，像素 */
  height: number;
}

export interface RoadNameViewport {
  width: number;
  height: number;
  pixelsPerMeter: number;
  cameraEast: number;
  cameraNorth: number;
}

export interface ScreenBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function rectsOverlap(a: ScreenBox, b: ScreenBox, padding = 2): boolean {
  return (
    a.x - padding < b.x + b.width &&
    a.x + a.width + padding > b.x &&
    a.y - padding < b.y + b.height &&
    a.y + a.height + padding > b.y
  );
}

/**
 * 单屏可见路名：按等级权重降序、距离升序，屏幕 AABB 重叠时丢后面的（低优先级），
 * 最多 cap 条。projected 由渲染层每帧算好，本函数保持纯逻辑便于单测。
 */
export function rankRoadNames(
  labels: readonly RoadNameLabel[],
  projected: ReadonlyMap<string, ProjectedRoadName>,
  viewport: Pick<RoadNameViewport, 'width' | 'height' | 'cameraEast' | 'cameraNorth'>,
  cap = ROAD_NAME_SCREEN_CAP,
): RoadNameLabel[] {
  const margin = 60;
  const candidates: { label: RoadNameLabel; box: ScreenBox; distance: number }[] = [];

  for (const label of labels) {
    const point = projected.get(label.id);
    if (!point || !point.visible) continue;
    if (
      point.x < -margin ||
      point.y < -margin ||
      point.x > viewport.width + margin ||
      point.y > viewport.height + margin
    ) {
      continue;
    }
    candidates.push({
      label,
      box: {
        x: point.x - point.width / 2,
        y: point.y - point.height / 2,
        width: point.width,
        height: point.height,
      },
      distance: Math.hypot(viewport.cameraEast - label.east, viewport.cameraNorth - label.north),
    });
  }

  candidates.sort((a, b) => {
    if (a.label.weight !== b.label.weight) return b.label.weight - a.label.weight;
    if (a.distance !== b.distance) return a.distance - b.distance;
    return a.label.id < b.label.id ? -1 : 1;
  });

  const placed: ScreenBox[] = [];
  const result: RoadNameLabel[] = [];
  for (const candidate of candidates) {
    if (result.length >= cap) break;
    if (placed.some((box) => rectsOverlap(box, candidate.box))) continue;
    placed.push(candidate.box);
    result.push(candidate.label);
  }
  return result;
}

/** 缩放淡入淡出：ppm 低于 min 全隐，高于 full 全显，中间线性过渡 */
export function roadNameAlpha(pixelsPerMeter: number): number {
  if (!Number.isFinite(pixelsPerMeter)) return 0;
  const { min, full } = ROAD_NAME_FADE;
  if (pixelsPerMeter <= min) return 0;
  if (pixelsPerMeter >= full) return 1;
  return (pixelsPerMeter - min) / (full - min);
}

export interface AtlasItem {
  id: string;
  /** 文本像素宽度（不含内边距） */
  width: number;
  /** 文本像素高度 */
  height: number;
}

export interface AtlasSlot {
  id: string;
  /** 图集内左上角像素 */
  x: number;
  y: number;
  width: number;
  height: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** 世界尺寸：按图集长宽比得到文字宽度，超长名称等比缩矮 */
export function roadNameWorldSize(
  aspect: number,
  height = ROAD_NAME_HEIGHT_M,
  maxWidth = ROAD_NAME_MAX_WIDTH_M,
): { height: number; width: number } {
  const safeAspect = Math.max(0.01, aspect);
  const width = height * safeAspect;
  if (width <= maxWidth) return { height, width };
  const scaled = Math.max(0.01, maxWidth / safeAspect);
  return { height: scaled, width: maxWidth };
}

export interface AtlasLayout {
  width: number;
  height: number;
  padding: number;
  slots: AtlasSlot[];
  /** 实际占用的像素高度 */
  usedHeight: number;
}

/**
 * 确定性的货架式打包：按 id 排序后逐行摆放，同样输入永远得到同样 UV。
 * v 轴按图片坐标（左上角 y=0）转成 OpenGL 的 [0,1]。
 */
export function packAtlasSlots(
  items: readonly AtlasItem[],
  width = ROAD_NAME_ATLAS_WIDTH,
  height = ROAD_NAME_ATLAS_HEIGHT,
  padding = 4,
): AtlasLayout {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
  const slots: AtlasSlot[] = [];
  let cursorX = padding;
  let cursorY = padding;
  let rowHeight = 0;

  for (const item of sorted) {
    const itemWidth = Math.max(1, Math.ceil(item.width));
    const itemHeight = Math.max(1, Math.ceil(item.height));
    if (itemWidth + padding * 2 > width || itemHeight + padding * 2 > height) {
      throw new Error(`路名图集放不下：${item.id} 超出 ${width}×${height}`);
    }
    if (cursorX + itemWidth + padding > width) {
      cursorX = padding;
      cursorY += rowHeight + padding;
      rowHeight = 0;
    }
    if (cursorY + itemHeight + padding > height) {
      throw new Error(`路名图集放不下：${item.id} 超出 ${width}×${height}`);
    }
    slots.push({
      id: item.id,
      x: cursorX,
      y: cursorY,
      width: itemWidth,
      height: itemHeight,
      u0: cursorX / width,
      u1: (cursorX + itemWidth) / width,
      // flipY 纹理：图片顶部对应 v=1
      v0: 1 - cursorY / height,
      v1: 1 - (cursorY + itemHeight) / height,
    });
    cursorX += itemWidth + padding;
    rowHeight = Math.max(rowHeight, itemHeight);
  }

  return { width, height, padding, slots, usedHeight: cursorY + rowHeight + padding };
}

export interface RoadNameGeometryData {
  geometry: THREE.BufferGeometry;
  /** 每个 label 的顶点区间，用于逐条改 alpha */
  ranges: Map<string, { vertexStart: number; vertexCount: number }>;
  vertexCount: number;
  triangleCount: number;
}

/**
 * 把路名铺成贴地四边形：沿道路方向旋转、按地形逐顶点抬高 LIFT，
 * 每块文字沿长度方向再分 4 段，避免长名字在坡地上被地形裁断。
 */
export function buildRoadNameGeometry(
  labels: readonly RoadNameLabel[],
  slots: ReadonlyMap<string, AtlasSlot>,
  heightAt: (x: number, z: number) => number,
  options: { lift?: number; height?: number; segments?: number } = {},
): RoadNameGeometryData {
  const lift = options.lift ?? ROAD_NAME_LIFT_M;
  const height = options.height ?? ROAD_NAME_HEIGHT_M;
  const segments = Math.max(1, options.segments ?? ROAD_NAME_SEGMENTS);

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const ranges = new Map<string, { vertexStart: number; vertexCount: number }>();

  for (const label of labels) {
    const slot = slots.get(label.id);
    if (!slot) continue;

    const aspect = slot.width / Math.max(1, slot.height);
    const worldSize = roadNameWorldSize(aspect, height);
    const textWidth = worldSize.width;
    const textHeight = worldSize.height;
    const cos = Math.cos(label.angle);
    const sin = Math.sin(label.angle);
    const vertexStart = positions.length / 3;

    for (let along = 0; along <= segments; along += 1) {
      const u = along / segments - 0.5;
      for (let across = 0; across <= 1; across += 1) {
        const v = across - 0.5;
        // 场景方向 d=(cos,0,sin)，横向 p=(-sin,0,cos)
        const offsetAlong = u * textWidth;
        const offsetAcross = v * textHeight;
        const x = label.east + cos * offsetAlong - sin * offsetAcross;
        const z = -label.north + sin * offsetAlong + cos * offsetAcross;
        positions.push(x, heightAt(x, z) + lift, z);
        uvs.push(slot.u0 + (slot.u1 - slot.u0) * (along / segments), across === 0 ? slot.v0 : slot.v1);
        colors.push(1, 1, 1, 0);
      }
    }

    const stride = 2;
    for (let along = 0; along < segments; along += 1) {
      const a = vertexStart + along * stride;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // 逆时针朝上，保证法线朝 +Y（未来换 Standard 材质也不用改索引）
      indices.push(a, b, c, b, d, c);
    }

    ranges.set(label.id, { vertexStart, vertexCount: (segments + 1) * stride });
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  return {
    geometry,
    ranges,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}
