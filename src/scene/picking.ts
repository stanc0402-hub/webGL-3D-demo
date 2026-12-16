import * as THREE from 'three';

/**
 * 3D 拾取的纯逻辑部分（可单测，不依赖 WebGL）。
 *
 * 流程：canvas 像素坐标 → NDC → Raycaster 射线 → 500m 瓦片 AABB 粗筛候选建筑
 * → InstancedMesh raycast 拿 instanceId → 按批次的 ids 数组反查 buildings.bin 记录下标。
 *
 * 瓦片只是粗筛：真正判断命中仍然交给 three 的 InstancedMesh.raycast，
 * 这样盒体的旋转 / 缩放 / 地形基座高度都不用自己重写一套求交。
 */

/** 粗筛瓦片边长，与地形 LOD 的 500m 瓦片对齐 */
export const PICK_TILE_SIZE_M = 500;

/** 高亮提亮倍数：instanceColor 直接乘，最终 clamp 到 1 */
export const HIGHLIGHT_BOOST = 2.2;

export interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NdcPoint {
  x: number;
  y: number;
}

/** 屏幕像素 → NDC（[-1,1]，y 向上）；canvas 不铺满窗口时用 rect 抵消偏移 */
export function screenToNdc(clientX: number, clientY: number, rect: CanvasRect): NdcPoint {
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  return {
    x: ((clientX - rect.left) / width) * 2 - 1,
    y: -(((clientY - rect.top) / height) * 2 - 1),
  };
}

/** 场景坐标（x=东，z=南）所属瓦片的键 */
export function tileKeyAt(x: number, z: number, size = PICK_TILE_SIZE_M): string {
  const safeSize = Math.max(1, size);
  return `${Math.floor(x / safeSize)}:${Math.floor(z / safeSize)}`;
}

/** 建瓦片索引所需的最小建筑字段（与 buildings.bin 记录 + 地形基座对应） */
export interface PickableBuilding {
  id: number;
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  rotation: number;
  /** 建筑底面世界高程 */
  baseY: number;
}

export interface PickTile {
  key: string;
  box: THREE.Box3;
  ids: number[];
}

/** 按 500m 网格把建筑分桶，并给每桶算覆盖全部建筑的世界 AABB */
export function buildPickTiles(
  buildings: readonly PickableBuilding[],
  size = PICK_TILE_SIZE_M,
): PickTile[] {
  const tiles = new Map<string, PickTile>();
  const point = new THREE.Vector3();

  for (const building of buildings) {
    const key = tileKeyAt(building.x, building.z, size);
    let tile = tiles.get(key);
    if (!tile) {
      tile = { key, box: new THREE.Box3(), ids: [] };
      tiles.set(key, tile);
    }

    const halfW = Math.abs(building.width) / 2;
    const halfD = Math.abs(building.depth) / 2;
    const cos = Math.cos(building.rotation);
    const sin = Math.sin(building.rotation);
    const minY = building.baseY;
    const maxY = building.baseY + Math.abs(building.height) + 1;

    for (const [sx, sz] of [
      [-halfW, -halfD],
      [halfW, -halfD],
      [-halfW, halfD],
      [halfW, halfD],
    ] as const) {
      // three.js 的 rotationY：x' = x·cos + z·sin，z' = -x·sin + z·cos
      const px = building.x + sx * cos + sz * sin;
      const pz = building.z - sx * sin + sz * cos;
      tile.box.expandByPoint(point.set(px, minY, pz));
      tile.box.expandByPoint(point.set(px, maxY, pz));
    }

    tile.ids.push(building.id);
  }

  return [...tiles.values()];
}

/**
 * 瓦片 AABB 粗筛：返回射线可能穿过的瓦片内建筑下标集合。
 * 命中集合为空时可以直接跳过 InstancedMesh raycast。
 */
export function queryPickCandidates(
  tiles: readonly PickTile[],
  ray: THREE.Ray,
  out: Set<number> = new Set(),
): Set<number> {
  out.clear();
  const hit = new THREE.Vector3();
  for (const tile of tiles) {
    if (!ray.intersectBox(tile.box, hit)) continue;
    for (const id of tile.ids) out.add(id);
  }
  return out;
}

/**
 * instanceId → 建筑记录下标。
 * InstancedMesh 按材质合批后实例顺序与记录顺序不同，必须经 ids 数组反查；
 * 档位降载时 mesh.count 之外的实例不参与拾取。
 */
export function resolveInstanceId(
  instanceId: number | undefined,
  ids: readonly number[],
  count: number,
): number | null {
  if (instanceId === undefined || !Number.isInteger(instanceId)) return null;
  if (instanceId < 0 || instanceId >= count) return null;
  const id = ids[instanceId];
  return id === undefined ? null : id;
}

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 高亮颜色：按倍数提亮并 clamp 到 [0,1] */
export function brightenColor(color: Rgb, boost = HIGHLIGHT_BOOST): Rgb {
  return {
    r: Math.min(1, Math.max(0, color.r * boost)),
    g: Math.min(1, Math.max(0, color.g * boost)),
    b: Math.min(1, Math.max(0, color.b * boost)),
  };
}

/** 某实例当前是否应显示高亮（高亮可整体关闭） */
export function isHighlighted(
  enabled: boolean,
  selectedId: number | null,
  buildingId: number,
): boolean {
  return enabled && selectedId === buildingId;
}
