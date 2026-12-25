/**
 * 公园景观几何（three 侧）。
 *
 * 一次构建三样东西：
 * 1. 合并地面几何：草坪底色 / 主草坪 / 深浅斑块 / 园路 / 入口铺装 / 驳岸，
 *    全部写进同一个 BufferGeometry 的顶点色 → 复用原有公园网格的 1 个 draw call；
 * 2. 5 类树型的低模模板：4 个乔木 InstancedMesh + 1 个灌木 InstancedMesh
 *    （第 5 类「矮灌木」并入灌木批次）→ 固定 5 个 draw call，比上一轮 +2；
 * 3. 统计（三角形 / 乔木 / 灌木 / 园路 / 广场 / 驳岸），供 HUD、测试与报告读取。
 *
 * 树木与灌木同属一个组，只做「整组可见性」开关（距离阈值），不会每帧遍历实例。
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildRoadRibbonGeometry } from './roadRibbon';
import { PARK_DETAIL, WATER_LEVEL_M } from './palette';
import type {
  ParkLayout,
  ParkPathPlan,
  ParkPoint,
  ReedPlan,
  WaterRevetmentPlan,
  WaterfrontPlan,
} from './parkLayout';

export interface ParkDetailStats {
  parks: number;
  fragments: number;
  trees: number;
  /** 树型种类（5：阔叶 / 针叶 / 伞状 / 柱形 / 矮灌木） */
  treeSpecies: number;
  /** 5 类树型各自数量，顺序同上 */
  speciesCounts: number[];
  /** 乔木 draw call（4 个 InstancedMesh） */
  treeDrawCalls: number;
  /** 灌木层 draw call（1 个 InstancedMesh） */
  shrubDrawCalls: number;
  /** 灌木实例数（沿路 / 水岸成带 + 矮灌木） */
  shrubs: number;
  /** 公园地面仍是原有的 1 个合并网格，新增 draw call 为 0 */
  flatDrawCalls: number;
  flatTriangles: number;
  treeTriangles: number;
  shrubTriangles: number;
  /** 本城公园细化新增三角形合计（地面 + 树 + 灌木） */
  triangles: number;
  paths: number;
  plazas: number;
  patches: number;
  revetments: number;
  /** 水岸步道：环数 / 总长（米）/ 芦苇丛 / 亲水平台 / 接驳段 */
  walkways: number;
  walkwayMeters: number;
  reeds: number;
  platforms: number;
  connectors: number;
  /** 公园布局签名（确定性校验） */
  signature: string;
  /** 当前帧乔木组是否可见（远距整体隐藏） */
  visible: boolean;
}

export interface ParkTreeInstance {
  east: number;
  north: number;
  baseY: number;
  height: number;
  crown: number;
  rotation: number;
  tint: number;
  hue: number;
}

/** 灌木实例（矮灌木与沿路 / 水岸灌木带共用） */
export interface ParkShrubInstance {
  east: number;
  north: number;
  baseY: number;
  width: number;
  height: number;
  rotation: number;
  tint: number;
  hue: number;
}

export interface ParkDetailBuild {
  flatGeometry: THREE.BufferGeometry;
  /** 4 个乔木模板（阔叶 / 针叶 / 伞状 / 柱形，顺序与 buckets 一致） */
  treeGeometries: THREE.BufferGeometry[];
  treeBuckets: ParkTreeInstance[][];
  /** 灌木模板与实例（第 5 类矮灌木也走这里） */
  shrubGeometry: THREE.BufferGeometry;
  shrubInstances: ParkShrubInstance[];
  stats: ParkDetailStats;
}

export interface ParkDetailBuildInput {
  layout: ParkLayout;
  display: boolean;
  /** ENU（东, 北）→ 地形高程 */
  heightAt: (east: number, north: number) => number;
}

const PATH_CASING_WIDTH = 5;
const PATH_CORE_WIDTH = 4;
const PATH_CASING_OFFSET = 0.78;
const PATH_CORE_OFFSET = 0.82;
const LAWN_OFFSET = 0.45;
const PATCH_OFFSET = 0.55;
const PLAZA_OFFSET = 0.85;
const PLAZA_BORDER_OFFSET = 0.88;
const REVETMENT_LIP_RATIO = 0.28;

function colorOf(hex: number): [number, number, number] {
  const color = new THREE.Color(hex);
  return [color.r, color.g, color.b];
}

interface FlatAccumulator {
  positions: number[];
  colors: number[];
  indices: number[];
}

function pushPolygon(
  accumulator: FlatAccumulator,
  points: readonly ParkPoint[],
  yAt: (point: ParkPoint) => number,
  color: readonly [number, number, number],
  maxEdge = 0,
): void {
  if (points.length < 3) return;
  const shape = points.map((point) => new THREE.Vector2(point.east, point.north));
  const faces = THREE.ShapeUtils.triangulateShape(shape, []);

  let levels = 0;
  if (maxEdge > 0) {
    let longest = 0;
    for (let index = 0; index < points.length; index += 1) {
      const current = points[index];
      const next = points[(index + 1) % points.length];
      longest = Math.max(longest, Math.hypot(next.east - current.east, next.north - current.north));
    }
    levels = Math.min(5, Math.max(0, Math.ceil(Math.log2(Math.max(1, longest / maxEdge)))));
  }

  const vertices = points.map((point) => ({ point, y: yAt(point) }));
  const emit = (
    a: { point: ParkPoint; y: number },
    b: { point: ParkPoint; y: number },
    c: { point: ParkPoint; y: number },
    level: number,
  ): void => {
    if (level === 0) {
      const base = accumulator.positions.length / 3;
      for (const vertex of [a, b, c]) {
        accumulator.positions.push(vertex.point.east, vertex.y, -vertex.point.north);
        accumulator.colors.push(color[0], color[1], color[2]);
      }
      accumulator.indices.push(base, base + 1, base + 2);
      return;
    }
    const midpoint = (left: { point: ParkPoint }, right: { point: ParkPoint }) => {
      const point = {
        east: (left.point.east + right.point.east) / 2,
        north: (left.point.north + right.point.north) / 2,
      };
      return { point, y: yAt(point) };
    };
    const ab = midpoint(a, b);
    const bc = midpoint(b, c);
    const ca = midpoint(c, a);
    emit(a, ab, ca, level - 1);
    emit(ab, b, bc, level - 1);
    emit(ca, bc, c, level - 1);
    emit(ab, bc, ca, level - 1);
  };

  for (const face of faces) {
    emit(vertices[face[0]], vertices[face[1]], vertices[face[2]], levels);
  }
}

/** 两条环之间的四边形带（内外环必须等长且一一对应） */
function pushRingBand(
  accumulator: FlatAccumulator,
  inner: readonly ParkPoint[],
  outer: readonly ParkPoint[],
  innerY: (point: ParkPoint) => number,
  outerY: (point: ParkPoint) => number,
  color: readonly [number, number, number],
): void {
  const count = Math.min(inner.length, outer.length);
  if (count < 3) return;
  const base = accumulator.positions.length / 3;
  for (let index = 0; index < count; index += 1) {
    const innerPoint = inner[index];
    const outerPoint = outer[index];
    accumulator.positions.push(
      innerPoint.east,
      innerY(innerPoint),
      -innerPoint.north,
      outerPoint.east,
      outerY(outerPoint),
      -outerPoint.north,
    );
    accumulator.colors.push(color[0], color[1], color[2], color[0], color[1], color[2]);
  }
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    const i0 = base + index * 2;
    const o0 = i0 + 1;
    const i1 = base + next * 2;
    const o1 = i1 + 1;
    accumulator.indices.push(i0, i1, o0, o0, i1, o1);
  }
}

function pathSceneHeight(
  heightAt: (east: number, north: number) => number,
): (x: number, z: number) => number {
  // roadRibbon 的 heightAt 约定是场景坐标（x=东，z=南）
  return (x, z) => heightAt(x, -z);
}

function mergePathGeometry(
  accumulator: FlatAccumulator,
  paths: readonly ParkPathPlan[],
  heightAt: (east: number, north: number) => number,
  display: boolean,
): void {
  if (paths.length === 0) return;
  const palette = display ? PARK_DETAIL.display : PARK_DETAIL.standard;
  // 每条园路再切成若干块，块宽在 3–5m 之间缓慢变化，避免一眼看出等宽网格
  const scenePaths: number[][] = [];
  const widths: number[] = [];
  paths.forEach((path, pathIndex) => {
    const points = path.points;
    if (points.length < 2) return;
    const segmentCount = points.length - 1;
    const chunks = Math.max(1, Math.min(6, Math.round(segmentCount / 8)));
    const chunkSize = Math.max(1, Math.ceil(segmentCount / chunks));
    for (let start = 0; start < segmentCount; start += chunkSize) {
      const end = Math.min(segmentCount, start + chunkSize);
      const flat: number[] = [];
      for (let index = start; index <= end; index += 1) flat.push(points[index].east, points[index].north);
      const phase = Math.sin(pathIndex * 2.1 + (start / Math.max(1, segmentCount)) * Math.PI * 2);
      scenePaths.push(flat);
      widths.push(Math.max(3, Math.min(5, path.width + phase * 0.45)));
    }
  });
  if (scenePaths.length === 0) return;
  const ribbon = buildRoadRibbonGeometry(
    scenePaths,
    pathSceneHeight(heightAt),
    [
      {
        width: PATH_CASING_WIDTH,
        yOffset: PATH_CASING_OFFSET,
        color: colorOf(palette.pathEdge),
      },
      {
        width: PATH_CORE_WIDTH,
        yOffset: PATH_CORE_OFFSET,
        color: colorOf(palette.path),
      },
    ],
    { widths, maxSubdivisions: 1, heightToleranceMeters: 0.5 },
  );

  const base = accumulator.positions.length / 3;
  for (let index = 0; index < ribbon.positions.length; index += 3) {
    accumulator.positions.push(ribbon.positions[index], ribbon.positions[index + 1], ribbon.positions[index + 2]);
  }
  for (let index = 0; index < ribbon.colors.length; index += 1) {
    accumulator.colors.push(ribbon.colors[index]);
  }
  for (let index = 0; index < ribbon.indices.length; index += 1) {
    accumulator.indices.push(base + ribbon.indices[index]);
  }
}

function buildFlatGeometry(
  layout: ParkLayout,
  display: boolean,
  heightAt: (east: number, north: number) => number,
): { geometry: THREE.BufferGeometry; triangles: number } {
  const palette = display ? PARK_DETAIL.display : PARK_DETAIL.standard;
  const accumulator: FlatAccumulator = { positions: [], colors: [], indices: [] };
  const edgeColor = colorOf(palette.lawnEdge);
  const lawnColor = colorOf(palette.lawn);
  const patchLight = colorOf(palette.patchLight);
  const patchDark = colorOf(palette.patchDark);
  const plazaColor = colorOf(palette.plaza);
  const plazaEdge = colorOf(palette.plazaEdge);
  const revetmentColor = colorOf(palette.revetment);
  const revetmentWet = colorOf(palette.revetmentWet);
  const walkwayColor = colorOf(palette.walkway);
  const walkwayEdge = colorOf(palette.walkwayEdge);
  const platformColor = colorOf(palette.platform);
  const platformEdge = colorOf(palette.platformEdge);
  const reedColor = colorOf(palette.reed);
  const reedDark = colorOf(palette.reedDark);

  for (const park of layout.parks) {
    for (const fragment of park.fragments) {
      // 底色：贴地的深一档草边，只在主草坪外露出 3–14m 的一圈
      pushPolygon(
        accumulator,
        fragment.ring,
        (point) => heightAt(point.east, point.north) + 0.35,
        edgeColor,
        40,
      );
      if (fragment.lawn.length >= 3) {
        pushPolygon(
          accumulator,
          fragment.lawn,
          (point) => heightAt(point.east, point.north) + LAWN_OFFSET,
          lawnColor,
          40,
        );
      }
      fragment.patches.forEach((patch, index) => {
        pushPolygon(
          accumulator,
          patch,
          (point) => heightAt(point.east, point.north) + PATCH_OFFSET + (index % 3) * 0.002,
          index % 2 === 0 ? patchLight : patchDark,
          45,
        );
      });
    }

    for (const plaza of park.plazas) {
      pushPolygon(
        accumulator,
        plaza.points,
        (point) => heightAt(point.east, point.north) + PLAZA_OFFSET,
        plazaColor,
        45,
      );
      const inner = plaza.points.map((point) => {
        const dx = point.east - plaza.center.east;
        const dy = point.north - plaza.center.north;
        const scale = Math.max(0.55, 1 - 0.9 / Math.max(1, plaza.radius));
        return { east: plaza.center.east + dx * scale, north: plaza.center.north + dy * scale };
      });
      pushRingBand(
        accumulator,
        inner,
        plaza.points,
        (point) => heightAt(point.east, point.north) + PLAZA_BORDER_OFFSET + 0.01,
        (point) => heightAt(point.east, point.north) + PLAZA_BORDER_OFFSET,
        plazaEdge,
      );
    }

    mergePathGeometry(
      accumulator,
      park.paths,
      heightAt,
      display,
    );
  }

  for (const revetment of layout.revetments) {
    pushRevetment(accumulator, revetment, heightAt, revetmentColor, revetmentWet);
  }

  // 水岸层：步道环 + 亲水平台 + 芦苇（全部合进同一个公园地面网格）
  for (const waterfront of layout.waterfronts) {
    pushWalkway(accumulator, waterfront, heightAt, walkwayColor, walkwayEdge);
    for (const platform of waterfront.platforms) {
      pushPlatform(accumulator, platform, heightAt, platformColor, platformEdge);
    }
    pushReeds(accumulator, waterfront.reeds, reedColor, reedDark);
  }

  // 步道接驳段：接园路 / 外部道路
  mergePathGeometry(accumulator, layout.connectors, heightAt, display);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(accumulator.positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(accumulator.colors, 3));
  geometry.setIndex(accumulator.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return { geometry, triangles: accumulator.indices.length / 3 };
}

function pushRevetment(
  accumulator: FlatAccumulator,
  revetment: WaterRevetmentPlan,
  heightAt: (east: number, north: number) => number,
  bankColor: readonly [number, number, number],
  wetColor: readonly [number, number, number],
): void {
  const inner = revetment.inner;
  const outer = revetment.outer;
  if (inner.length < 3 || outer.length !== inner.length) return;
  const mid = inner.map((point, index) => {
    const target = outer[index];
    return {
      east: point.east + (target.east - point.east) * REVETMENT_LIP_RATIO,
      north: point.north + (target.north - point.north) * REVETMENT_LIP_RATIO,
    };
  });

  // 湿石压边：水面 → 中间线，外缘略高于水面，岸线跟随真实多边形
  pushRingBand(
    accumulator,
    inner,
    mid,
    () => WATER_LEVEL_M + 0.06,
    (point) => Math.max(WATER_LEVEL_M + 0.24, heightAt(point.east, point.north) + 0.08),
    wetColor,
  );
  // 干石驳岸：中间线 → 陆地，外缘贴地形
  pushRingBand(
    accumulator,
    mid,
    outer,
    (point) => Math.max(WATER_LEVEL_M + 0.24, heightAt(point.east, point.north) + 0.08),
    (point) => Math.max(WATER_LEVEL_M + 0.42, heightAt(point.east, point.north) + 0.16),
    bankColor,
  );
}

/* ----------------------------- 水岸步道 ----------------------------- */

/** 沿可铺标记生成一条带状步道（被道路 / 建筑占用处断开） */
function pushWalkway(
  accumulator: FlatAccumulator,
  waterfront: WaterfrontPlan,
  heightAt: (east: number, north: number) => number,
  color: readonly [number, number, number],
  edgeColor: readonly [number, number, number],
): void {
  const inner = waterfront.inner;
  const outer = waterfront.outer;
  const count = Math.min(inner.length, outer.length);
  if (count < 3) return;
  // 外缘 0.4m 收一条深色压边，步道轮廓更清楚
  const insetOuter = inner.map((innerPoint, index) => {
    const outerPoint = outer[index];
    const dx = outerPoint.east - innerPoint.east;
    const dy = outerPoint.north - innerPoint.north;
    const length = Math.hypot(dx, dy) || 1;
    return {
      east: outerPoint.east - (dx / length) * 0.4,
      north: outerPoint.north - (dy / length) * 0.4,
    };
  });

  const pushRun = (
    innerRing: readonly ParkPoint[],
    outerRing: readonly ParkPoint[],
    bandColor: readonly [number, number, number],
    yOffset: number,
  ): void => {
    for (let index = 0; index < count; index += 1) {
      const nextIndex = (index + 1) % count;
      if (!waterfront.enabled[index] || !waterfront.enabled[nextIndex]) continue;
      const base = accumulator.positions.length / 3;
      for (const point of [
        innerRing[index],
        outerRing[index],
        innerRing[nextIndex],
        outerRing[nextIndex],
      ]) {
        accumulator.positions.push(
          point.east,
          heightAt(point.east, point.north) + yOffset,
          -point.north,
        );
        accumulator.colors.push(bandColor[0], bandColor[1], bandColor[2]);
      }
      accumulator.indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
  };

  pushRun(inner, insetOuter, color, 0.9);
  pushRun(insetOuter, outer, edgeColor, 0.905);
}

/** 亲水平台：铺装面 + 深色压边，平台外挑到水面上 */
function pushPlatform(
  accumulator: FlatAccumulator,
  platform: { center: ParkPoint; points: readonly ParkPoint[] },
  heightAt: (east: number, north: number) => number,
  color: readonly [number, number, number],
  edgeColor: readonly [number, number, number],
): void {
  const points = platform.points;
  if (points.length < 3) return;
  const landHeight = Math.max(
    heightAt(platform.center.east, platform.center.north),
    WATER_LEVEL_M,
  );
  const deckY = Math.max(WATER_LEVEL_M + 0.6, landHeight + 0.55);
  pushPolygon(accumulator, points, () => deckY, color);
  const inner = points.map((point) => ({
    east: platform.center.east + (point.east - platform.center.east) * 0.86,
    north: platform.center.north + (point.north - platform.center.north) * 0.86,
  }));
  pushRingBand(
    accumulator,
    inner,
    points,
    () => deckY + 0.02,
    () => deckY,
    edgeColor,
  );
}

/** 芦苇丛：每丛 4 片交叉叶片（8 个三角形），成组落在浅水区 */
function pushReeds(
  accumulator: FlatAccumulator,
  reeds: readonly ReedPlan[],
  color: readonly [number, number, number],
  darkColor: readonly [number, number, number],
): void {
  const baseY = WATER_LEVEL_M + 0.04;
  reeds.forEach((reed, reedIndex) => {
    const bladeColor = reedIndex % 2 === 0 ? color : darkColor;
    const topY = baseY + reed.height;
    for (let blade = 0; blade < 4; blade += 1) {
      const angle = reed.rotation + (blade * Math.PI) / 4;
      const dx = Math.cos(angle) * 0.42 * reed.scale;
      const dz = Math.sin(angle) * 0.42 * reed.scale;
      const tipX = Math.cos(angle) * 0.09 * reed.scale;
      const tipZ = Math.sin(angle) * 0.09 * reed.scale;
      const base = accumulator.positions.length / 3;
      const corners: readonly [number, number, number][] = [
        [reed.east - dx, baseY, -reed.north + dz],
        [reed.east + dx, baseY, -reed.north - dz],
        [reed.east + tipX, topY, -reed.north - tipZ],
        [reed.east - tipX, topY, -reed.north + tipZ],
      ];
      for (const [east, height, z] of corners) {
        accumulator.positions.push(east, height, z);
        accumulator.colors.push(bladeColor[0], bladeColor[1], bladeColor[2]);
      }
      accumulator.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  });
}



/* ----------------------------- 树木模板 ----------------------------- */

function coloredPart(source: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  // 圆锥 / 圆柱是带索引的，二十面体不带索引；统一展开成非索引后再合并
  const geometry = source.index ? source.toNonIndexed() : source;
  if (geometry !== source) source.dispose();
  const color = new THREE.Color(hex);
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    colors[index * 3] = color.r;
    colors[index * 3 + 1] = color.g;
    colors[index * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

/** 低模树冠单元：八面体 8 个三角形，按非等比缩放拼出不同轮廓 */
function lobe(
  radius: number,
  scaleX: number,
  scaleY: number,
  scaleZ: number,
  color: number,
  x: number,
  y: number,
  z = 0,
): THREE.BufferGeometry {
  const geometry = coloredPart(new THREE.OctahedronGeometry(radius, 0), color);
  geometry.scale(scaleX, scaleY, scaleZ);
  geometry.translate(x, y, z);
  return geometry;
}

/** 分枝：三棱柱，斜插进树冠，近景能看出分枝感 */
function branch(
  height: number,
  tilt: number,
  yaw: number,
  color: number,
  y: number,
): THREE.BufferGeometry {
  const geometry = coloredPart(new THREE.CylinderGeometry(0.09, 0.16, height, 3, 1, true), color);
  geometry.translate(0, height / 2, 0);
  geometry.rotateZ(tilt);
  geometry.rotateY(yaw);
  geometry.translate(0, y, 0);
  return geometry;
}

interface TreeTemplates {
  trees: THREE.BufferGeometry[];
  shrub: THREE.BufferGeometry;
}

function buildTreeTemplates(display: boolean): TreeTemplates {
  const palette = display ? PARK_DETAIL.display : PARK_DETAIL.standard;
  const templates: THREE.BufferGeometry[] = [];

  // 0 阔叶球冠：树干 + 2 根分枝 + 3 层错落树冠（近景可见分层）
  {
    const trunk = coloredPart(new THREE.CylinderGeometry(0.18, 0.34, 3.2, 5, 1, true), palette.trunk);
    trunk.translate(0, 1.6, 0);
    templates.push(
      mergeOrThrow([
        trunk,
        branch(1.8, 0.62, 0.4, palette.trunk, 2.5),
        branch(1.6, -0.7, 2.4, palette.trunk, 2.2),
        lobe(1, 1.85, 1.45, 1.85, palette.leaves[0], 0, 5.5),
        lobe(1, 1.3, 1.05, 1.3, palette.leaves[0], -1.5, 4.45, 0.3),
        lobe(1, 1.15, 0.95, 1.15, palette.leaves[0], 1.45, 4.75, -0.35),
      ]),
    );
  }

  // 1 塔形针叶：三层递减圆锥叠成塔
  {
    const trunk = coloredPart(new THREE.CylinderGeometry(0.14, 0.28, 2.5, 5, 1, true), palette.trunk);
    trunk.translate(0, 1.25, 0);
    const tiers: THREE.BufferGeometry[] = [];
    const specs = [
      { radius: 2.45, height: 3.8, y: 1.9 },
      { radius: 1.7, height: 3.2, y: 4.2 },
    ];
    for (const spec of specs) {
      const tier = coloredPart(new THREE.ConeGeometry(spec.radius, spec.height, 6, 1, true), palette.leaves[1]);
      tier.translate(0, spec.y + spec.height / 2, 0);
      tiers.push(tier);
    }
    templates.push(mergeOrThrow([trunk, ...tiers]));
  }

  // 2 伞状：高干 + 平展双层伞冠
  {
    const trunk = coloredPart(new THREE.CylinderGeometry(0.16, 0.3, 3.8, 5, 1, true), palette.trunk);
    trunk.translate(0, 1.9, 0);
    templates.push(
      mergeOrThrow([
        trunk,
        branch(2.0, 0.85, 0.9, palette.trunk, 3.1),
        lobe(1, 2.9, 0.5, 2.9, palette.leaves[2], 0, 5.15),
        lobe(1, 1.75, 0.42, 1.75, palette.leaves[2], 0, 5.65),
      ]),
    );
  }

  // 3 柱形：短干 + 细高两层冠（街道 / 入口）
  {
    const trunk = coloredPart(new THREE.CylinderGeometry(0.13, 0.22, 2.0, 5, 1, true), palette.trunk);
    trunk.translate(0, 1.0, 0);
    templates.push(
      mergeOrThrow([
        trunk,
        lobe(1, 1.05, 2.6, 1.05, palette.leaves[3], 0, 4.2),
        lobe(1, 0.8, 1.5, 0.8, palette.leaves[3], 0, 6.0),
      ]),
    );
  }

  // 5 类里的「矮灌木」与沿路灌木带共用低矮双丘模板（16 个三角形，轮廓不是扁平薄片）
  const shrub = mergeOrThrow([
    lobe(1, 0.95, 0.82, 0.85, palette.shrub, 0, 0.66),
    lobe(1, 0.68, 0.6, 0.66, palette.shrub, 0.58, 0.38, -0.3),
  ]);

  for (const template of [...templates, shrub]) {
    template.computeVertexNormals();
    template.computeBoundingSphere();
  }
  return { trees: templates, shrub };
}

function mergeOrThrow(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(geometries, false);
  if (!merged) throw new Error('公园树木模板合并失败');
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

function geometryTriangles(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) return index.count / 3;
  return geometry.getAttribute('position').count / 3;
}

/* ----------------------------- 对外入口 ----------------------------- */

export function buildParkDetail(input: ParkDetailBuildInput): ParkDetailBuild {
  const { layout, display, heightAt } = input;
  const flat = buildFlatGeometry(layout, display, heightAt);
  const templates = buildTreeTemplates(display);
  const treeGeometries = templates.trees;
  const treeBuckets: ParkTreeInstance[][] = [[], [], [], []];
  const shrubInstances: ParkShrubInstance[] = [];
  const seen = new Set<string>();

  for (const park of layout.parks) {
    for (const tree of park.trees) {
      const key = `${tree.east.toFixed(2)}|${tree.north.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const baseY = heightAt(tree.east, tree.north) + 0.35;
      if (tree.species === 4) {
        // 第 5 类矮灌木：与灌木带共用批次，尺寸略大于路缘灌木
        shrubInstances.push({
          east: tree.east,
          north: tree.north,
          baseY,
          width: tree.crown * 1.25,
          height: tree.height * 1.15,
          rotation: tree.rotation,
          tint: tree.tint,
          hue: tree.hue,
        });
        continue;
      }
      treeBuckets[tree.species].push({
        east: tree.east,
        north: tree.north,
        baseY,
        height: tree.height,
        crown: tree.crown,
        rotation: tree.rotation,
        tint: tree.tint,
        hue: tree.hue,
      });
    }
  }

  // 沿园路 / 水岸的灌木带（几何与矮灌木共用）
  const shrubSeen = new Set<string>();
  for (const shrub of layout.shrubs) {
    const key = `${shrub.east.toFixed(2)}|${shrub.north.toFixed(2)}`;
    if (shrubSeen.has(key)) continue;
    shrubSeen.add(key);
    shrubInstances.push({
      east: shrub.east,
      north: shrub.north,
      baseY: heightAt(shrub.east, shrub.north) + 0.32,
      width: shrub.width,
      height: shrub.height,
      rotation: shrub.rotation,
      tint: shrub.tint,
      hue: shrub.hue,
    });
  }

  const treeTriangles = treeBuckets.reduce(
    (sum, bucket, index) => sum + bucket.length * geometryTriangles(treeGeometries[index]),
    0,
  );
  const shrubTriangles = shrubInstances.length * geometryTriangles(templates.shrub);
  const speciesCounts = [
    ...treeBuckets.map((bucket) => bucket.length),
    layout.speciesCounts[4] ?? 0,
  ];

  return {
    flatGeometry: flat.geometry,
    treeGeometries,
    treeBuckets,
    shrubGeometry: templates.shrub,
    shrubInstances,
    stats: {
      parks: layout.parks.length,
      fragments: layout.parks.reduce((sum, park) => sum + park.fragments.length, 0),
      trees: treeBuckets.reduce((sum, bucket) => sum + bucket.length, 0) + (layout.speciesCounts[4] ?? 0),
      treeSpecies: 5,
      speciesCounts,
      treeDrawCalls: treeGeometries.length,
      shrubDrawCalls: 1,
      shrubs: shrubInstances.length,
      flatDrawCalls: 0,
      flatTriangles: flat.triangles,
      treeTriangles,
      shrubTriangles,
      triangles: flat.triangles + treeTriangles + shrubTriangles,
      paths: layout.pathCount,
      plazas: layout.plazaCount,
      patches: layout.patchCount,
      revetments: layout.revetments.length,
      walkways: layout.walkwayCount,
      walkwayMeters: Math.round(layout.walkwayMeters),
      reeds: layout.reedCount,
      platforms: layout.platformCount,
      connectors: layout.connectors.length,
      signature: layout.signature,
      visible: true,
    },
  };
}

/** 把实例数据写进 InstancedMesh（只在构建 / 地形变化时调用） */
export function applyTreeInstances(
  mesh: THREE.InstancedMesh,
  instances: readonly ParkTreeInstance[],
): void {
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  instances.forEach((tree, index) => {
    dummy.position.set(tree.east, tree.baseY, -tree.north);
    dummy.rotation.set(0, tree.rotation, 0);
    dummy.scale.set(tree.crown, tree.height, tree.crown);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    // 明度 tint + 轻微色相偏移（红/蓝通道反向微调，避免整片同色）
    color.setRGB(tree.tint * (1 + tree.hue * 0.05), tree.tint, tree.tint * (1 - tree.hue * 0.05));
    mesh.setColorAt(index, color);
  });
  mesh.count = instances.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}

/** 灌木实例：宽 / 高分开缩放，颜色同样带轻微色相偏移 */
export function applyShrubInstances(
  mesh: THREE.InstancedMesh,
  instances: readonly ParkShrubInstance[],
): void {
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  instances.forEach((shrub, index) => {
    dummy.position.set(shrub.east, shrub.baseY, -shrub.north);
    dummy.rotation.set(0, shrub.rotation, 0);
    dummy.scale.set(shrub.width, shrub.height, shrub.width);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    color.setRGB(shrub.tint * (1 + shrub.hue * 0.05), shrub.tint, shrub.tint * (1 - shrub.hue * 0.05));
    mesh.setColorAt(index, color);
  });
  mesh.count = instances.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
}
