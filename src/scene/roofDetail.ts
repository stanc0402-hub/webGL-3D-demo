import { BUILDING_FLAGS, type BuildingRecord, type FootprintRecord } from '../assets/schema';
import { assignBuildingMaterials } from './buildingStyles';
import {
  DSM_URBAN_OFFSET_M,
  distanceToRing,
  dominantRingAngle,
  fitFootprint,
  fitRectangle,
  normalizeRingCw,
  pointInRing,
  ringArea,
  signedArea2,
  type Point2,
} from './footprints';

/**
 * 建筑屋顶细节（M8）：女儿墙 + 屋顶设备（楼梯间 / 水箱 / 空调机组）。
 *
 * 确定性：所有尺寸、件数、朝向抖动都由「建筑几何」哈希出的固定种子驱动，
 * 重载 / 切城 / 换机位后位置完全一致，不依赖 Math.random。
 *
 * 预算：
 * - 女儿墙并入近档合并几何（每边 4 个三角形），draw call +0；
 * - 设备合并成 2 个 InstancedMesh（方体类 / 圆柱类），draw call +2；
 * - 设备只在相机距离 ≤1200m 时显示（1080m 回差），整组一次 visible 切换。
 */

export const ROOF_DETAIL = {
  /** 女儿墙离屋顶外轮廓的内缩距离，米 */
  parapetSetbackMinM: 0.35,
  parapetSetbackMaxM: 0.6,
  /** 女儿墙高度（外侧立面），米 */
  parapetHeightMinM: 0.8,
  parapetHeightMaxM: 1.2,
  /** 女儿墙水平厚度（内倾压顶的水平宽度），米 */
  parapetThicknessMinM: 0.25,
  parapetThicknessMaxM: 0.35,
  /** 设备只放在屋顶面积 ≥ 该值、建筑高度 ≥ 该值的楼顶 */
  equipmentMinRoofAreaM2: 150,
  equipmentMinHeightM: 15,
  /** 设备离屋顶边缘 / 女儿墙的最小净距，米（> 内缩 + 墙厚） */
  equipmentEdgeMarginM: 1.5,
  /** 每栋最多 1–3 件 */
  equipmentMaxItems: 3,
  /** 相机距离 > 该值时整组隐藏设备，米 */
  equipmentHideDistanceM: 1200,
  /** 回差：隐藏后要回到该距离以内才重新显示，米 */
  equipmentShowDistanceM: 1080,
  /** 方体类（楼梯间 / 空调机组）单个三角形数：5 个面，不含埋进屋顶的底面 */
  boxTriangles: 10,
  /** 圆柱类（水箱）单个三角形数：6 边侧面 + 顶盖，不含底面 */
  cylinderTriangles: 18,
  /** 设备批次：1 个方体 InstancedMesh + 1 个圆柱 InstancedMesh */
  equipmentBatches: 2,
} as const;

export interface ParapetSpec {
  /** 外轮廓内缩，米 */
  setback: number;
  height: number;
  thickness: number;
}

export type RoofEquipmentKind = 'stair' | 'tank' | 'ac';

export interface RoofEquipmentInstance {
  kind: RoofEquipmentKind;
  /** 所属建筑记录下标（调试 / 校验用） */
  buildingId: number;
  /** ENU 东向，米 */
  east: number;
  /** ENU 北向，米 */
  north: number;
  /** 屋面高程（设备底面），米 */
  baseY: number;
  /** 绕 Y 旋转（建筑朝向 + 小幅抖动），弧度 */
  rotation: number;
  /** 方体：东西向边长；圆柱：直径，米 */
  width: number;
  /** 方体：南北向边长；圆柱：直径，米 */
  depth: number;
  height: number;
  /** 实例色（线性 RGB） */
  color: [number, number, number];
}

export interface RoofEquipmentStats {
  /** 实际放下设备的建筑数 */
  buildings: number;
  /** 满足面积 / 高度条件的建筑数（含绿化屋顶） */
  eligibleBuildings: number;
  /** 因屋面绿化跳过的建筑数 */
  greenRoofSkips: number;
  /** 设备总件数 / 方体 / 圆柱 */
  items: number;
  boxItems: number;
  cylinderItems: number;
  /** 设备三角形总数（按模板估算） */
  triangles: number;
  /** InstancedMesh 批次数（2） */
  batches: number;
  /** 布局签名：重载 / 切城后应完全一致 */
  signature: string;
}

export interface RoofEquipmentBuild {
  boxes: RoofEquipmentInstance[];
  cylinders: RoofEquipmentInstance[];
  stats: RoofEquipmentStats;
}

export interface RoofEquipmentInput {
  records: readonly BuildingRecord[];
  footprints: ReadonlyMap<number, FootprintRecord>;
  heightAt: (x: number, z: number) => number;
  /** 地标占位体块等不放置设备的建筑 */
  excludeIds?: ReadonlySet<number>;
}

/** 建筑几何哈希 → 32 位稳定种子（尺寸按厘米量化，避免浮点末位抖动） */
export function buildingDetailSeed(record: BuildingRecord): number {
  let hash = 2166136261;
  const values = [record.x, record.z, record.width, record.depth, record.height];
  for (const value of values) {
    const quantized = Math.round(value * 100) | 0;
    hash ^= quantized & 0xffff;
    hash = Math.imul(hash, 16777619);
    hash ^= (quantized >>> 16) & 0xffff;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 固定种子 PRNG（mulberry32），同一栋楼每次得到同一序列 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 女儿墙尺寸（确定性）：内缩 0.35–0.6、高 0.8–1.2、厚 0.25–0.35 */
export function parapetSpecFor(record: BuildingRecord): ParapetSpec {
  const rand = mulberry32(buildingDetailSeed(record) ^ 0x9e3779b9);
  const width = ROOF_DETAIL.parapetSetbackMaxM - ROOF_DETAIL.parapetSetbackMinM;
  const height = ROOF_DETAIL.parapetHeightMaxM - ROOF_DETAIL.parapetHeightMinM;
  const thickness = ROOF_DETAIL.parapetThicknessMaxM - ROOF_DETAIL.parapetThicknessMinM;
  return {
    setback: ROOF_DETAIL.parapetSetbackMinM + width * rand(),
    height: ROOF_DETAIL.parapetHeightMinM + height * rand(),
    thickness: ROOF_DETAIL.parapetThicknessMinM + thickness * rand(),
  };
}

/** 建筑屋顶世界坐标环（俯视顺时针），程序化盒体按矩形 + 旋转计算 */
export function roofRingFor(record: BuildingRecord, footprint?: FootprintRecord): Point2[] | null {
  if (footprint) {
    const local = normalizeRingCw(footprint.vertices);
    return local.map((point) => ({ x: record.x + point.x, z: record.z + point.z }));
  }
  const cos = Math.cos(record.rotation);
  const sin = Math.sin(record.rotation);
  const halfW = record.width / 2;
  const halfD = record.depth / 2;
  const ring = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ].map(([dx, dz]) => ({
    x: record.x + dx * cos + dz * sin,
    z: record.z - dx * sin + dz * cos,
  }));
  return signedArea2(ring) > 0 ? ring.reverse() : ring;
}

/** 屋面高程：与近档几何取同一套贴合参数 */
export function roofTopY(
  record: BuildingRecord,
  footprint: FootprintRecord | undefined,
  heightAt: (x: number, z: number) => number,
): number {
  if (footprint) {
    return fitFootprint(
      footprint.vertices,
      record.x,
      record.z,
      record.height,
      heightAt,
      DSM_URBAN_OFFSET_M,
    ).topY;
  }
  return fitRectangle(record, heightAt, DSM_URBAN_OFFSET_M).topY;
}

function itemDimensions(
  kind: RoofEquipmentKind,
  rand: () => number,
): { width: number; depth: number; height: number } {
  if (kind === 'stair') {
    return {
      width: 3 + rand() * 2,
      depth: 3 + rand() * 2,
      height: 2.6 + rand() * 0.6,
    };
  }
  if (kind === 'tank') {
    const diameter = 1.5 + rand();
    return { width: diameter, depth: diameter, height: 2 + rand() };
  }
  return {
    width: 1.2 + rand() * 1.2,
    depth: 1.2 + rand() * 1.2,
    height: 1.2 + rand() * 0.6,
  };
}

const EQUIPMENT_COLORS: Record<RoofEquipmentKind, [number, number, number]> = {
  stair: [0.62, 0.6, 0.56],
  tank: [0.6, 0.64, 0.68],
  ac: [0.55, 0.58, 0.6],
};

/**
 * 屋顶设备布局（纯函数、确定性）：
 * - 只考虑屋顶面积 ≥150m² 且高度 ≥15m 的建筑；
 * - 屋面绿化整块跳过（当前资产没有独立的绿化面，roofType=green 即整块绿化）；
 * - 候选点必须落在「边缘内缩 1.5m + 设备外接半径」后的区域内，件与件之间留 0.4m 净距；
 * - 每栋计划 1–3 件，放不下就少放（不重叠、不压边、不压女儿墙）。
 */
export function buildRoofEquipment(input: RoofEquipmentInput): RoofEquipmentBuild {
  const boxes: RoofEquipmentInstance[] = [];
  const cylinders: RoofEquipmentInstance[] = [];
  let eligibleBuildings = 0;
  let greenRoofSkips = 0;
  let equipmentBuildings = 0;

  for (let id = 0; id < input.records.length; id += 1) {
    const record = input.records[id];
    if (!record) continue;
    if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) continue;
    if (input.excludeIds?.has(id)) continue;
    if (record.height < ROOF_DETAIL.equipmentMinHeightM) continue;

    const footprint = input.footprints.get(id);
    let ring: Point2[] | null = null;
    try {
      ring = roofRingFor(record, footprint);
    } catch {
      ring = null;
    }
    if (!ring || ring.length < 3) continue;
    const area = ringArea(ring);
    if (area < ROOF_DETAIL.equipmentMinRoofAreaM2) continue;

    const material = assignBuildingMaterials({
      x: record.x,
      z: record.z,
      width: record.width,
      depth: record.depth,
      height: record.height,
      materialId: record.materialId,
    });
    eligibleBuildings += 1;
    if (material.roof === 'green') {
      greenRoofSkips += 1;
      continue;
    }

    const topY = roofTopY(record, footprint, input.heightAt);
    const rand = mulberry32(buildingDetailSeed(record) ^ 0x5df1a3);
    // 1–3 件，偏少：多数屋顶只放 1 件，设备三角形预算才能压住
    const countRoll = rand();
    const planned = countRoll < 0.5 ? 1 : countRoll < 0.83 ? 2 : 3;
    const orientation = dominantRingAngle(ring);
    const placed: { east: number; north: number; radius: number }[] = [];
    let placedForBuilding = 0;

    for (let item = 0; item < planned; item += 1) {
      const roll = rand();
      const kind: RoofEquipmentKind = roll < 0.44 ? 'stair' : roll < 0.66 ? 'tank' : 'ac';
      const size = itemDimensions(kind, rand);
      const radius = Math.hypot(size.width, size.depth) / 2;
      const clearance = ROOF_DETAIL.equipmentEdgeMarginM + radius;

      let minX = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (const point of ring) {
        if (point.x < minX) minX = point.x;
        if (point.x > maxX) maxX = point.x;
        if (point.z < minZ) minZ = point.z;
        if (point.z > maxZ) maxZ = point.z;
      }
      // 采样框按净距收缩；凹形屋顶再由「到各边距离」精确剔除
      minX += clearance;
      maxX -= clearance;
      minZ += clearance;
      maxZ -= clearance;
      if (!(maxX - minX > 0.05) || !(maxZ - minZ > 0.05)) break;

      let chosen: { east: number; north: number } | null = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const east = minX + rand() * (maxX - minX);
        const z = minZ + rand() * (maxZ - minZ);
        const scenePoint = { x: east, z };
        if (!pointInRing(scenePoint, ring)) continue;
        if (distanceToRing(scenePoint, ring) < clearance) continue;
        const north = -z;
        let overlap = false;
        for (const other of placed) {
          if (
            Math.hypot(east - other.east, north - other.north) <
            radius + other.radius + 0.4
          ) {
            overlap = true;
            break;
          }
        }
        if (overlap) continue;
        chosen = { east, north };
        break;
      }
      if (!chosen) break;

      const jitter = (rand() * 2 - 1) * 0.18;
      const instance: RoofEquipmentInstance = {
        kind,
        buildingId: id,
        east: chosen.east,
        north: chosen.north,
        baseY: topY,
        rotation: orientation + jitter,
        width: size.width,
        depth: size.depth,
        height: size.height,
        color: EQUIPMENT_COLORS[kind],
      };
      if (kind === 'tank') cylinders.push(instance);
      else boxes.push(instance);
      placed.push({ east: chosen.east, north: chosen.north, radius });
      placedForBuilding += 1;
    }

    if (placedForBuilding > 0) equipmentBuildings += 1;
  }

  const boxItems = boxes.length;
  const cylinderItems = cylinders.length;
  const allItems = [...boxes, ...cylinders];
  let signatureHash = 2166136261;
  const mix = (value: number): void => {
    signatureHash ^= Math.round(value * 100) | 0;
    signatureHash = Math.imul(signatureHash, 16777619);
  };
  for (const item of allItems) {
    mix(item.east);
    mix(item.north);
    mix(item.baseY);
    mix(item.rotation);
    mix(item.width);
    mix(item.depth);
    mix(item.height);
    mix(item.kind === 'stair' ? 1 : item.kind === 'tank' ? 2 : 3);
  }
  return {
    boxes,
    cylinders,
    stats: {
      buildings: equipmentBuildings,
      eligibleBuildings,
      greenRoofSkips,
      items: boxItems + cylinderItems,
      boxItems,
      cylinderItems,
      triangles:
        boxItems * ROOF_DETAIL.boxTriangles + cylinderItems * ROOF_DETAIL.cylinderTriangles,
      batches: ROOF_DETAIL.equipmentBatches,
      signature: (signatureHash >>> 0).toString(36),
    },
  };
}
