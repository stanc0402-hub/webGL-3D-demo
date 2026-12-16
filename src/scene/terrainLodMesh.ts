import * as THREE from 'three';
import type { TerrainField } from '../assets/terrain';
import {
  TerrainLod,
  TILE_INDEX_BYTES,
  nearFadeAlpha,
  type LodTile,
  type TerrainLevel,
} from './lod';

/**
 * 地形 LOD 网格：近/远两层各一个 Mesh（共 2 个 draw call），
 * 每块 500m 瓦片在两层里都有固定顶点槽位，切换只重写索引缓冲（顶点数据一次上传、永不重建）。
 *
 * 为什么用「固定槽位 + 紧凑索引」而不是每块一个 Mesh：
 * - 每块一个 Mesh 会变成 64 个 draw call，直接突破 ≤30 的预算；
 * - 索引紧凑排列后 drawRange 只覆盖活跃瓦片，非活跃瓦片不产生三角形，
 *   也就不会出现“退化三角形占满三角形计数”的问题；
 * - 索引重写量 = 活跃瓦片数 × 单块索引字节（近档 24KB / 远档 6KB），
 *   由 TerrainLod 的每帧预算（≤1.5MB 或 ≤6ms）节流。
 *
 * 150m 过渡用逐顶点颜色 alpha 做交叉淡入：近档 alpha 由 410m 处的 1 线性降到 560m 处的 0，
 * 远档取 1-alpha，两层同时绘制、透明度互补，切换瞬间不跳变。
 */

export interface TerrainLodStats {
  nearTiles: number;
  farTiles: number;
  activeNear: number;
  activeFar: number;
  switched: number;
  deferred: number;
  /** 本帧实际写入的索引字节 */
  bytes: number;
  /** 本帧 LOD 相关工作耗时（毫秒） */
  elapsedMs: number;
  /** 本帧更新了 alpha 的瓦片数 */
  alphaTiles: number;
}

export interface TerrainLodMesh {
  group: THREE.Group;
  /** 每帧调用：推进 LOD、更新索引与透明度 */
  update(cameraPosition: THREE.Vector3): TerrainLodStats;
  /** low 档直接锁远档；传 null 恢复按距离调度 */
  forceLevel(level: TerrainLevel | null): void;
  getStats(): TerrainLodStats;
  dispose(): void;
}

interface LevelBuffer {
  geometry: THREE.BufferGeometry;
  mesh: THREE.Mesh;
  indices: Uint32Array;
  indexAttr: THREE.BufferAttribute;
  colors: Float32Array;
  colorAttr: THREE.BufferAttribute;
  /** 每块瓦片的索引（已加上该瓦片的顶点基址） */
  slotIndices: Uint32Array[];
  slotVertexBase: number[];
  slotVertexCount: number;
  slotCount: number;
  /** 上一帧每块瓦片的 alpha，用于减少顶点属性上传 */
  lastAlpha: Float32Array;
  /** 上一帧是否参与绘制，用于判断索引是否需要重建 */
  lastActive: Uint8Array;
}

function buildLevel(
  field: TerrainField,
  level: TerrainLevel,
  material: THREE.Material,
): LevelBuffer {
  const tilesPerSide = field.tilesPerSide;
  const grid = field.tiles[0].gridSize;
  const spacing = field.spacing;
  const slotVertexCount = grid * grid;
  const slotCount = tilesPerSide * tilesPerSide;
  const totalVertices = slotCount * slotVertexCount;

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const colors = new Float32Array(totalVertices * 4);
  const slotIndices = new Array<Uint32Array>(slotCount);
  const slotVertexBase = new Array<number>(slotCount);

  for (const tile of field.tiles) {
    const slot = tile.row * tilesPerSide + tile.col;
    const base = slot * slotVertexCount;
    slotVertexBase[slot] = base;

    for (let row = 0; row < grid; row += 1) {
      for (let col = 0; col < grid; col += 1) {
        const east = tile.originEast + col * spacing;
        const north = tile.originNorth - row * spacing;
        const index = base + row * grid + col;

        const height = field.heightAt(east, north);
        positions[index * 3] = east;
        positions[index * 3 + 1] = height;
        positions[index * 3 + 2] = -north;

        // 中心差分法线：采样跨越瓦片边界，接缝处法线连续
        const west = field.heightAt(east - spacing, north);
        const eastH = field.heightAt(east + spacing, north);
        const south = field.heightAt(east, north - spacing);
        const northH = field.heightAt(east, north + spacing);
        const dhdx = (eastH - west) / (2 * spacing);
        // 场景 z 轴朝南：z 增大对应 north 减小，因此 dh/dz = (h(north-ε) - h(north+ε)) / 2ε
        const dhdz = (south - northH) / (2 * spacing);
        const nx = -dhdx;
        const ny = 1;
        const nz = -dhdz;
        const length = Math.hypot(nx, ny, nz);
        normals[index * 3] = nx / length;
        normals[index * 3 + 1] = ny / length;
        normals[index * 3 + 2] = nz / length;

        // rgb 保持白色（不改变材质颜色），alpha 由 LOD 过渡写入
        colors[index * 4] = 1;
        colors[index * 4 + 1] = 1;
        colors[index * 4 + 2] = 1;
        colors[index * 4 + 3] = 0;
      }
    }

    const cellCount = (grid - 1) * (grid - 1);
    const indices = new Uint32Array(cellCount * 6);
    let cursor = 0;
    for (let row = 0; row < grid - 1; row += 1) {
      for (let col = 0; col < grid - 1; col += 1) {
        const a = base + row * grid + col;
        const b = a + 1;
        const c = a + grid;
        const d = c + 1;
        indices[cursor] = a;
        indices[cursor + 1] = c;
        indices[cursor + 2] = b;
        indices[cursor + 3] = b;
        indices[cursor + 4] = c;
        indices[cursor + 5] = d;
        cursor += 6;
      }
    }
    slotIndices[slot] = indices;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  const colorAttr = new THREE.BufferAttribute(colors, 4);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('color', colorAttr);

  // 索引缓冲按“全部瓦片都活跃”的上界预分配，实际用 drawRange 控制绘制量
  const maxIndices = slotCount * (grid - 1) * (grid - 1) * 6;
  const indexArray = new Uint32Array(maxIndices);
  const indexAttr = new THREE.BufferAttribute(indexArray, 1);
  indexAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setIndex(indexAttr);
  geometry.setDrawRange(0, 0);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `terrain-${level}`;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.matrixAutoUpdate = false;
  mesh.frustumCulled = false;
  mesh.visible = false;

  return {
    geometry,
    mesh,
    indices: indexArray,
    indexAttr,
    colors,
    colorAttr,
    slotIndices,
    slotVertexBase,
    slotVertexCount,
    slotCount,
    lastAlpha: new Float32Array(slotCount).fill(-1),
    lastActive: new Uint8Array(slotCount),
  };
}

function rebuildIndices(buffer: LevelBuffer, activeSlots: readonly number[]): number {
  let cursor = 0;
  for (const slot of activeSlots) {
    const source = buffer.slotIndices[slot];
    buffer.indices.set(source, cursor);
    cursor += source.length;
  }

  buffer.indexAttr.clearUpdateRanges();
  if (cursor > 0) buffer.indexAttr.addUpdateRange(0, cursor);
  buffer.indexAttr.needsUpdate = true;
  buffer.geometry.setDrawRange(0, cursor);
  buffer.mesh.visible = cursor > 0;
  return cursor * 4;
}

export function createTerrainLodMesh(
  nearField: TerrainField,
  farField: TerrainField,
  material: THREE.Material,
): TerrainLodMesh {
  const group = new THREE.Group();
  group.name = 'terrain-lod';

  const near = buildLevel(nearField, 'near', material);
  const far = buildLevel(farField, 'far', material);
  group.add(far.mesh, near.mesh);

  const tilesPerSide = nearField.tilesPerSide;
  const tiles: LodTile[] = nearField.tiles.map((tile) => ({
    id: tile.id,
    row: tile.row,
    col: tile.col,
    centerEast: tile.originEast + ((tile.gridSize - 1) * tile.spacing) / 2,
    centerNorth: tile.originNorth - ((tile.gridSize - 1) * tile.spacing) / 2,
  }));
  const lod = new TerrainLod(tiles, 'far');

  const activeNear: number[] = [];
  const activeFar: number[] = [];
  let stats: TerrainLodStats = {
    nearTiles: 0,
    farTiles: tiles.length,
    activeNear: 0,
    activeFar: 0,
    switched: 0,
    deferred: 0,
    bytes: 0,
    elapsedMs: 0,
    alphaTiles: 0,
  };

  function update(cameraPosition: THREE.Vector3): TerrainLodStats {
    const cameraEast = cameraPosition.x;
    const cameraNorth = -cameraPosition.z;
    const startedAt = performance.now();

    const tick = lod.tick(cameraEast, cameraNorth);
    const forced = lod.getForcedLevel();

    activeNear.length = 0;
    activeFar.length = 0;
    const nearAlphaSlots: number[] = [];
    const farAlphaSlots: number[] = [];

    for (const tile of tiles) {
      const slot = tile.row * tilesPerSide + tile.col;
      const distance = Math.hypot(cameraEast - tile.centerEast, cameraNorth - tile.centerNorth);
      const alpha =
        forced === 'far' ? 0 : forced === 'near' ? 1 : nearFadeAlpha(distance);
      const level = lod.getLevel(tile.id) ?? 'far';

      // 近档只在被调度为 near 且还没完全透明时参与绘制；远档在近档未完全不透明时兜底
      const drawNear = level === 'near' && alpha > 0.01;
      const drawFar = alpha < 0.99;

      if (drawNear) activeNear.push(slot);
      if (drawFar) activeFar.push(slot);

      if (Math.abs(near.lastAlpha[slot] - alpha) > 0.02) {
        near.lastAlpha[slot] = alpha;
        far.lastAlpha[slot] = 1 - alpha;
        nearAlphaSlots.push(slot);
        farAlphaSlots.push(slot);
      }
    }

    // 只有活跃集合变化时才重写索引，避免每帧无谓上传
    let bytes = 0;
    if (membershipChanged(near, activeNear)) bytes += rebuildIndices(near, activeNear);
    if (membershipChanged(far, activeFar)) bytes += rebuildIndices(far, activeFar);

    writeAlphas(near, nearAlphaSlots, (slot) => near.lastAlpha[slot]);
    writeAlphas(far, farAlphaSlots, (slot) => far.lastAlpha[slot]);

    near.lastActive.fill(0);
    far.lastActive.fill(0);
    for (const slot of activeNear) near.lastActive[slot] = 1;
    for (const slot of activeFar) far.lastActive[slot] = 1;

    stats = {
      nearTiles: tick.nearCount,
      farTiles: tick.farCount,
      activeNear: activeNear.length,
      activeFar: activeFar.length,
      switched: tick.switched.length,
      deferred: tick.deferred,
      bytes,
      elapsedMs: performance.now() - startedAt,
      alphaTiles: nearAlphaSlots.length,
    };
    return stats;
  }

  return {
    group,
    update,
    forceLevel(level) {
      lod.forceLevel(level);
      // 只重置 alpha 缓存；lastActive 必须保留，否则下一帧会误判“活跃集合没变”
      // 而不重建索引，导致已经清空的近档网格继续按旧 drawRange 绘制。
      near.lastAlpha.fill(-1);
      far.lastAlpha.fill(-1);
    },
    getStats: () => stats,
    dispose() {
      for (const buffer of [near, far]) {
        group.remove(buffer.mesh);
        buffer.geometry.dispose();
      }
      // 材质由场景统一持有与释放，这里只回收几何
    },
  };

  /** 写入单块瓦片所有顶点的 alpha（近档 1089 个，远档 289 个），按槽位批量上传 */
  function writeAlphas(
    buffer: LevelBuffer,
    slots: readonly number[],
    alphaOf: (slot: number) => number,
  ): void {
    if (slots.length === 0) return;
    buffer.colorAttr.clearUpdateRanges();
    for (const slot of slots) {
      const alpha = alphaOf(slot);
      const base = buffer.slotVertexBase[slot];
      const colors = buffer.colors;
      for (let i = 0; i < buffer.slotVertexCount; i += 1) {
        colors[(base + i) * 4 + 3] = alpha;
      }
      buffer.colorAttr.addUpdateRange(base * 4, buffer.slotVertexCount * 4);
    }
    buffer.colorAttr.needsUpdate = true;
  }

  /** 活跃集合是否与上一帧不同（在写回 lastActive 之前调用） */
  function membershipChanged(buffer: LevelBuffer, activeSlots: readonly number[]): boolean {
    let previous = 0;
    for (let i = 0; i < buffer.slotCount; i += 1) previous += buffer.lastActive[i];
    if (previous !== activeSlots.length) return true;
    for (const slot of activeSlots) {
      if (buffer.lastActive[slot] !== 1) return true;
    }
    return false;
  }
}

/** 单块瓦片索引字节数（供 HUD / 测试核对预算） */
export const TERRAIN_TILE_INDEX_BYTES = TILE_INDEX_BYTES;
