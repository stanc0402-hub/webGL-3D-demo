#!/usr/bin/env node
/**
 * 烘焙环境光遮蔽（AO）资产：public/assets/<city>/ao.bin
 *
 * 输入只用仓库里已有的建筑 / DEM / 公园数据，不接外部抓取：
 * - 建筑：buildings.bin 的 32B 记录（旋转矩形 AABB 体块）
 * - 地形：dem/*_near.bin（或构建脚本内存里的 257 主网格）
 * - 公园：parks.json 的多边形（按低矮树冠计入遮蔽）
 *
 * 产物是 256×256、每格 15.625m 的地面天空可见度（u8）+ 每栋一个立面 AO 系数（u8），
 * 展示模式由地形 / 公园 / 道路 / 建筑材质采样，不增加 draw call，也不做后处理。
 *
 * 用法：
 *   node scripts/bake-ao.mjs --city all           # 从 public/assets 重新烘焙并更新 manifest
 *   node scripts/bake-ao.mjs --city zhuzhou
 *   node scripts/bake-ao.mjs --city all --dry-run # 只打印尺寸 / 耗时，不写文件
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/* ------------------------------------------------------------------ *
 * schema（与 src/assets/ao.ts 保持一致）
 * ------------------------------------------------------------------ */

export const AO_MAGIC = 0x414f4231; // 'AOB1'
export const AO_VERSION = 1;
export const AO_HEADER_BYTES = 32;
export const AO_GRID_SIZE = 256;
/** DSM 屋顶修正，与 src/scene/footprints.ts 的 DSM_URBAN_OFFSET_M 一致 */
const DSM_OFFSET_M = 3;
/** 建筑 AO 的地面天空可见度映射：越闭塞越接近 1（更暗） */
const AO_FLOOR = 0.5;
/** 每 15.625m 一格的最大遮蔽搜索半径（格数） */
const AO_RADIUS_CELLS = 12;
/** 8 个方位，足够平滑且烘焙时间 <200ms */
const AO_DIRECTIONS = 8;
/** 公园树冠高度（米），只做低矮、柔和的遮蔽 */
const PARK_CANOPY_M = 6;

const LITTLE_ENDIAN = true;

/* ------------------------------------------------------------------ *
 * 烘焙
 * ------------------------------------------------------------------ */

/** 确定性哈希：让公园内部有轻微的树冠起伏，不出现整片同色的死板 AO */
function parkNoise(x, z) {
  const value = Math.sin(x * 0.037 + z * 0.061) * 0.5 + Math.sin(x * 0.011 - z * 0.017) * 0.5;
  return 0.55 + 0.45 * (value * 0.5 + 0.5);
}

function pointInRing(x, z, ring) {
  // ring 是 ENU（x=东、y=北）扁平坐标；场景 z=-北
  let inside = false;
  const count = ring.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const xi = ring[i * 2];
    const yi = -ring[i * 2 + 1];
    const xj = ring[j * 2];
    const yj = -ring[j * 2 + 1];
    if ((yi > z) !== (yj > z) && x < ((xj - xi) * (z - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInRotatedRect(x, z, record) {
  const dx = x - record.x;
  const dz = z - record.z;
  const cos = Math.cos(record.rotation);
  const sin = Math.sin(record.rotation);
  // 与创建 InstancedMesh 的 rotation.y 一致：世界 = R * 局部
  const localX = dx * cos - dz * sin;
  const localZ = dx * sin + dz * cos;
  return Math.abs(localX) <= record.width / 2 && Math.abs(localZ) <= record.depth / 2;
}

/** 把高度场按 [1,2,1] 核做一次可分离模糊，去掉格点台阶 */
function blurGrid(values, size, passes = 2) {
  let source = values;
  let target = new Float32Array(values.length);
  const kernel = [1, 2, 1];
  for (let pass = 0; pass < passes; pass += 1) {
    // 横向
    for (let row = 0; row < size; row += 1) {
      const base = row * size;
      for (let col = 0; col < size; col += 1) {
        let sum = 0;
        let weight = 0;
        for (let k = -1; k <= 1; k += 1) {
          const c = Math.min(size - 1, Math.max(0, col + k));
          const w = kernel[k + 1];
          sum += source[base + c] * w;
          weight += w;
        }
        target[base + col] = sum / weight;
      }
    }
    // 纵向
    const temp = source;
    source = target;
    target = temp;
    for (let row = 0; row < size; row += 1) {
      for (let col = 0; col < size; col += 1) {
        let sum = 0;
        let weight = 0;
        for (let k = -1; k <= 1; k += 1) {
          const r = Math.min(size - 1, Math.max(0, row + k));
          const w = kernel[k + 1];
          sum += source[r * size + col] * w;
          weight += w;
        }
        target[row * size + col] = sum / weight;
      }
    }
    const swap = source;
    source = target;
    target = swap;
  }
  return source instanceof Float32Array ? source : Float32Array.from(source);
}

function bilinear(values, size, x, z, minX, minZ, cellSize) {
  const fx = Math.min(size - 1, Math.max(0, (x - minX) / cellSize - 0.5));
  const fz = Math.min(size - 1, Math.max(0, (z - minZ) / cellSize - 0.5));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(size - 1, x0 + 1);
  const z1 = Math.min(size - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const v00 = values[z0 * size + x0];
  const v10 = values[z0 * size + x1];
  const v01 = values[z1 * size + x0];
  const v11 = values[z1 * size + x1];
  return v00 * (1 - tx) * (1 - tz) + v10 * tx * (1 - tz) + v01 * (1 - tx) * tz + v11 * tx * tz;
}

/**
 * 计算 AO 场。
 *
 * @param {object} input
 * @param {readonly {x:number,z:number,width:number,depth:number,height:number,rotation:number,flags:number}[]} input.records
 * @param {(x:number, z:number) => number} input.heightAt 场景坐标（x=东，z=南）高程
 * @param {readonly {ring:number[]}[]} [input.parks] 公园多边形（ENU 米，x=东 y=北）
 * @param {number} [input.sideMeters]
 * @param {number} [input.gridSize]
 */
export function bakeAmbientOcclusion({
  records,
  heightAt,
  parks = [],
  sideMeters = 4000,
  gridSize = AO_GRID_SIZE,
  radiusCells = AO_RADIUS_CELLS,
  directions = AO_DIRECTIONS,
}) {
  const startedAt = performance.now();
  const minX = -sideMeters / 2;
  const minZ = -sideMeters / 2;
  const cellSize = sideMeters / gridSize;
  const size = gridSize;

  /* --- 1. 地形 + 建筑 + 公园 → 遮蔽高度场 --- */

  const ground = new Float32Array(size * size);
  const canopy = new Float32Array(size * size);
  for (let row = 0; row < size; row += 1) {
    const z = minZ + (row + 0.5) * cellSize;
    for (let col = 0; col < size; col += 1) {
      const x = minX + (col + 0.5) * cellSize;
      const h = heightAt(x, z);
      const index = row * size + col;
      ground[index] = h;
      canopy[index] = h;
    }
  }

  const rasterStart = performance.now();
  let buildingCells = 0;
  for (const record of records) {
    if ((record.flags & 8) !== 0) continue; // 地下结构不参与
    const halfW = Math.max(0.5, record.width / 2);
    const halfD = Math.max(0.5, record.depth / 2);
    const radius = Math.hypot(halfW, halfD);
    const base = heightAt(record.x, record.z) - DSM_OFFSET_M;
    const top = base + Math.max(1, record.height);
    const minCol = Math.max(0, Math.floor((record.x - radius - minX) / cellSize));
    const maxCol = Math.min(size - 1, Math.ceil((record.x + radius - minX) / cellSize));
    const minRow = Math.max(0, Math.floor((record.z - radius - minZ) / cellSize));
    const maxRow = Math.min(size - 1, Math.ceil((record.z + radius - minZ) / cellSize));
    for (let row = minRow; row <= maxRow; row += 1) {
      const z = minZ + (row + 0.5) * cellSize;
      for (let col = minCol; col <= maxCol; col += 1) {
        const x = minX + (col + 0.5) * cellSize;
        if (!pointInRotatedRect(x, z, record)) continue;
        const index = row * size + col;
        if (top > canopy[index]) {
          canopy[index] = top;
          buildingCells += 1;
        }
      }
    }
  }

  let parkCells = 0;
  for (const park of parks) {
    const ring = park.ring;
    if (!Array.isArray(ring) || ring.length < 6) continue;
    let minEast = Number.POSITIVE_INFINITY;
    let maxEast = Number.NEGATIVE_INFINITY;
    let minNorth = Number.POSITIVE_INFINITY;
    let maxNorth = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < ring.length; i += 2) {
      minEast = Math.min(minEast, ring[i]);
      maxEast = Math.max(maxEast, ring[i]);
      minNorth = Math.min(minNorth, ring[i + 1]);
      maxNorth = Math.max(maxNorth, ring[i + 1]);
    }
    const minCol = Math.max(0, Math.floor((minEast - minX) / cellSize));
    const maxCol = Math.min(size - 1, Math.ceil((maxEast - minX) / cellSize));
    const minRow = Math.max(0, Math.floor((-maxNorth - minZ) / cellSize));
    const maxRow = Math.min(size - 1, Math.ceil((-minNorth - minZ) / cellSize));
    for (let row = minRow; row <= maxRow; row += 1) {
      const z = minZ + (row + 0.5) * cellSize;
      for (let col = minCol; col <= maxCol; col += 1) {
        const x = minX + (col + 0.5) * cellSize;
        if (!pointInRing(x, z, ring)) continue;
        const index = row * size + col;
        const h = ground[index] + PARK_CANOPY_M * parkNoise(x, z);
        if (h > canopy[index]) {
          canopy[index] = h;
          parkCells += 1;
        }
      }
    }
  }
  const rasterMs = performance.now() - rasterStart;

  /* --- 2. 地平线扫描：每格 8 个方位取最大仰角 --- */

  const scanStart = performance.now();
  const visibility = new Float32Array(size * size);
  const dirX = new Float32Array(directions);
  const dirZ = new Float32Array(directions);
  for (let d = 0; d < directions; d += 1) {
    const angle = (Math.PI * 2 * d) / directions;
    dirX[d] = Math.cos(angle);
    dirZ[d] = Math.sin(angle);
  }

  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      const index = row * size + col;
      const eye = ground[index] + 2;
      let sum = 0;
      for (let d = 0; d < directions; d += 1) {
        let maxTan = 0;
        for (let step = 1; step <= radiusCells; step += 1) {
          const sampleCol = Math.round(col + dirX[d] * step);
          const sampleRow = Math.round(row + dirZ[d] * step);
          if (sampleCol < 0 || sampleCol >= size || sampleRow < 0 || sampleRow >= size) break;
          const sample = canopy[sampleRow * size + sampleCol];
          const tan = (sample - eye) / (step * cellSize);
          if (tan > maxTan) maxTan = tan;
        }
        // 天空可见度 = 1 - sin(仰角)：地平线越高，可见天空越少
        sum += 1 - maxTan / Math.sqrt(1 + maxTan * maxTan);
      }
      const value = AO_FLOOR + (1 - AO_FLOOR) * (sum / directions);
      visibility[index] = Math.min(1, Math.max(0, value));
    }
  }
  const scanMs = performance.now() - scanStart;

  // 两遍 [1,2,1] 模糊：15.6m 格点 → 建筑周围形成约 30–45m 的柔和过渡
  const blurred = blurGrid(visibility, size, 2);
  const groundAO = new Uint8Array(size * size);
  for (let i = 0; i < groundAO.length; i += 1) {
    groundAO[i] = Math.round(Math.min(1, Math.max(0, blurred[i])) * 255);
  }

  /* --- 3. 每栋一个立面 AO：取外扩一圈的天空可见度均值 --- */

  const buildingStart = performance.now();
  const buildingAO = new Uint8Array(records.length);
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if ((record.flags & 8) !== 0) {
      buildingAO[i] = 255;
      continue;
    }
    const radius = Math.max(record.width, record.depth) * 0.75 + 12;
    let sum = 0;
    let count = 0;
    for (let d = 0; d < 8; d += 1) {
      const angle = (Math.PI * 2 * d) / 8;
      const x = record.x + Math.cos(angle) * radius;
      const z = record.z + Math.sin(angle) * radius;
      sum += bilinear(blurred, size, x, z, minX, minZ, cellSize);
      count += 1;
    }
    const average = count > 0 ? sum / count : 1;
    // 0.55（密集街区）→ 1（开阔地）；与 shader 的垂直渐变叠加
    const value = Math.min(1, Math.max(0.55, 0.55 + 0.45 * average));
    buildingAO[i] = Math.round(value * 255);
  }
  const buildingMs = performance.now() - buildingStart;

  return {
    gridSize: size,
    minX,
    minZ,
    cellSize,
    buildingCount: records.length,
    buildingAO,
    groundAO,
    stats: {
      totalMs: Math.round((performance.now() - startedAt) * 10) / 10,
      rasterMs: Math.round(rasterMs * 10) / 10,
      scanMs: Math.round(scanMs * 10) / 10,
      buildingMs: Math.round(buildingMs * 10) / 10,
      buildingCells,
      parkCells,
    },
  };
}

/** 编码 AOB1：32B 头 + N×u8 立面 AO + gridSize²×u8 地面可见度 */
export function encodeAOAsset(field) {
  const header = Buffer.alloc(AO_HEADER_BYTES);
  header.writeUInt32LE(AO_MAGIC, 0);
  header.writeUInt16LE(AO_VERSION, 4);
  header.writeUInt16LE(field.gridSize, 6);
  header.writeFloatLE(field.minX, 8);
  header.writeFloatLE(field.minZ, 12);
  header.writeFloatLE(field.cellSize, 16);
  header.writeUInt32LE(field.buildingCount, 20);
  header.writeUInt32LE(AO_HEADER_BYTES, 24);
  header.writeUInt32LE(AO_HEADER_BYTES + field.buildingCount, 28);
  return Buffer.concat([header, Buffer.from(field.buildingAO), Buffer.from(field.groundAO)]);
}

/* ------------------------------------------------------------------ *
 * 从 public/assets 读取（standalone 重建）
 * ------------------------------------------------------------------ */

function parseBuildings(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = buffer.byteLength / 32;
  const records = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * 32;
    records[i] = {
      x: view.getFloat32(base + 0, LITTLE_ENDIAN),
      z: view.getFloat32(base + 4, LITTLE_ENDIAN),
      width: view.getFloat32(base + 8, LITTLE_ENDIAN),
      depth: view.getFloat32(base + 12, LITTLE_ENDIAN),
      height: view.getFloat32(base + 16, LITTLE_ENDIAN),
      rotation: view.getFloat32(base + 20, LITTLE_ENDIAN),
      flags: view.getUint16(base + 26, LITTLE_ENDIAN),
    };
  }
  return records;
}

/** 把 64 块近档 DEM 拼成 129×129 连续高程网格，再双线性采样 */
function createTerrainSampler(cityDir, manifest) {
  const tiles = manifest.terrain.tiles.filter((tile) => tile.level === 'near');
  const gridSize = tiles[0].gridSize;
  const nodes = 8 * (gridSize - 1) + 1;
  const spacing = tiles[0].spacing;
  const heights = new Float32Array(nodes * nodes);
  let minOriginEast = Number.POSITIVE_INFINITY;
  let maxOriginNorth = Number.NEGATIVE_INFINITY;
  for (const tile of tiles) {
    const buffer = readFileSync(join(cityDir, tile.file));
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const rowBase = tile.row * (gridSize - 1);
    const colBase = tile.col * (gridSize - 1);
    for (let row = 0; row < gridSize; row += 1) {
      for (let col = 0; col < gridSize; col += 1) {
        const raw = view.getUint16(32 + (row * gridSize + col) * 2, LITTLE_ENDIAN);
        heights[(rowBase + row) * nodes + colBase + col] = raw / 10;
      }
    }
    minOriginEast = Math.min(minOriginEast, tile.originEast);
    maxOriginNorth = Math.max(maxOriginNorth, tile.originNorth);
  }

  return (x, z) => {
    const north = -z;
    const fx = Math.min(nodes - 1, Math.max(0, (x - minOriginEast) / spacing));
    const fy = Math.min(nodes - 1, Math.max(0, (maxOriginNorth - north) / spacing));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(nodes - 1, x0 + 1);
    const y1 = Math.min(nodes - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const h00 = heights[y0 * nodes + x0];
    const h10 = heights[y0 * nodes + x1];
    const h01 = heights[y1 * nodes + x0];
    const h11 = heights[y1 * nodes + x1];
    return h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
  };
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** 写 ao.bin 并把 manifest 里的旧条目替换掉（totals 重新按 assets 求和） */
export function writeCityAO(cityDir, { dryRun = false } = {}) {
  const manifestPath = join(cityDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const records = parseBuildings(readFileSync(join(cityDir, 'buildings.bin')));
  const heightAt = createTerrainSampler(cityDir, manifest);
  const parksPath = join(cityDir, 'parks.json');
  const parks = existsSync(parksPath) ? JSON.parse(readFileSync(parksPath, 'utf8')).items : [];

  const field = bakeAmbientOcclusion({
    records,
    heightAt,
    parks,
    sideMeters: manifest.dataset.sideMeters,
  });
  const buffer = encodeAOAsset(field);

  const oldBytes = manifest.assets
    .filter((asset) => asset.kind === 'ao')
    .reduce((sum, asset) => sum + asset.bytes, 0);
  manifest.assets = manifest.assets.filter((asset) => asset.kind !== 'ao');
  manifest.assets.push({
    path: 'ao.bin',
    bytes: buffer.length,
    sha256: sha256(buffer),
    kind: 'ao',
    count: field.buildingCount,
    gridSize: field.gridSize,
  });
  manifest.totals.files = manifest.assets.length;
  manifest.totals.bytes = manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0);

  if (!dryRun) {
    writeFileSync(join(cityDir, 'ao.bin'), buffer);
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  }

  return {
    city: manifest.city?.id ?? cityDir,
    bytes: buffer.length,
    previousBytes: oldBytes,
    deltaBytes: buffer.length - oldBytes,
    totalBytes: manifest.totals.bytes,
    manifestBytes: dryRun ? null : statSync(manifestPath).size,
    stats: field.stats,
  };
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  let city = 'all';
  let dir = 'public/assets';
  let dryRun = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--city') city = args[++i];
    else if (args[i] === '--dir') dir = args[++i];
    else if (args[i] === '--dry-run') dryRun = true;
  }
  const root = fileURLToPath(new URL('..', import.meta.url));
  const baseDir = dir.startsWith('/') ? dir : join(root, dir);
  const cities = city === 'all' ? ['zhuzhou', 'changsha'] : [city];
  const results = [];
  for (const id of cities) {
    const cityDir = join(baseDir, id);
    if (!existsSync(join(cityDir, 'manifest.json'))) {
      console.error(`跳过 ${id}：找不到 ${join(cityDir, 'manifest.json')}`);
      continue;
    }
    const result = writeCityAO(cityDir, { dryRun });
    results.push(result);
    console.log(
      `[ao:${id}] ${result.bytes}B（增量 +${result.deltaBytes}B）· 烘焙 ${result.stats.totalMs}ms` +
        `（栅格 ${result.stats.rasterMs} / 扫描 ${result.stats.scanMs} / 立面 ${result.stats.buildingMs}）` +
        ` · 总资产 ${result.totalBytes}B${dryRun ? '（dry-run）' : ''}`,
    );
  }
  if (results.length === 0) process.exit(1);
  console.log(JSON.stringify({ version: AO_VERSION, cities: results }, null, 2));
}
