#!/usr/bin/env node
/**
 * M0 真实数据构建脚本：共享目录原始数据 → public/assets 运行时资产。
 *
 * 用法：
 *   node scripts/build-assets.mjs --src <数据目录> --out public/assets
 *   或 npm run assets:build -- --src /path/to/m0-4km
 *
 * 幂等性：输出字节完全由输入决定（无时间戳、无随机数、键顺序固定），
 * 同样的输入重复执行会得到相同的 sha256。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { bakeAmbientOcclusion, encodeAOAsset } from './bake-ao.mjs';

/* ------------------------------------------------------------------ *
 * 常量与 schema（与 src/assets/schema.ts 保持一致）
 * ------------------------------------------------------------------ */

export const DATASET = {
  origin: { lon: 113.1284767, lat: 27.8213698, height: 0 },
  sideMeters: 4000,
  tileSizeMeters: 500,
  tilesPerSide: 8,
  masterNodes: 257,
  nearNodes: 33,
  farNodes: 17,
  demScale: 10, // uint16 = round(米 * 10)，即 0.1m 精度
  budgetBytes: 2 * 1024 * 1024,
};

export const BUILDING_RECORD_BYTES = 32;
export const DEM_HEADER_BYTES = 32;
export const DEM_MAGIC = 0x44454d32; // 'DEM2'
export const DEM_VERSION = 2;

/** footprints.bin（与 src/assets/schema.ts 保持一致） */
export const FOOTPRINT_MAGIC = 0x46505431; // 'FPT1'
export const FOOTPRINT_VERSION = 1;
export const FOOTPRINT_HEADER_BYTES = 32;
export const FOOTPRINT_RECORD_BYTES = 16;

export const BUILDING_FLAGS = {
  CAST_SHADOW: 1 << 0,
  RECEIVE_SHADOW: 1 << 1,
  LANDMARK: 1 << 2,
  UNDERGROUND: 1 << 3,
  SOURCE_OSM: 1 << 4,
};

/* ------------------------------------------------------------------ *
 * WGS84 / UTM / ENU
 * ------------------------------------------------------------------ */

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2);
const DEG = Math.PI / 180;

export function geodeticToEcef(lon, lat, height = 0) {
  const phi = lat * DEG;
  const lam = lon * DEG;
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinPhi * sinPhi);
  return {
    x: (n + height) * cosPhi * Math.cos(lam),
    y: (n + height) * cosPhi * Math.sin(lam),
    z: (n * (1 - WGS84_E2) + height) * sinPhi,
  };
}

/** 以数据集中心为原点的 ENU，返回 {east, north} */
export function createEnuProjector(origin = DATASET.origin) {
  const o = geodeticToEcef(origin.lon, origin.lat, origin.height ?? 0);
  const lat = origin.lat * DEG;
  const lon = origin.lon * DEG;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  return (lonDeg, latDeg, height = 0) => {
    const p = geodeticToEcef(lonDeg, latDeg, height);
    const dx = p.x - o.x;
    const dy = p.y - o.y;
    const dz = p.z - o.z;
    return {
      east: -sinLon * dx + cosLon * dy,
      north: -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz,
    };
  };
}

/** UTM 49N → 经纬度（Snyder 反算公式），用于把 DEM 主网格对齐到 ENU */
export function utmToLonLat(easting, northing, zone = 49, northernHemisphere = true) {
  const k0 = 0.9996;
  const x = easting - 500000;
  const y = northernHemisphere ? northing : northing - 10000000;
  const lon0 = ((zone - 1) * 6 - 180 + 3) * DEG;

  const e1 = (1 - Math.sqrt(1 - WGS84_E2)) / (1 + Math.sqrt(1 - WGS84_E2));
  const m = y / k0;
  const mu =
    m /
    (WGS84_A *
      (1 - WGS84_E2 / 4 - (3 * WGS84_E2 ** 2) / 64 - (5 * WGS84_E2 ** 3) / 256));

  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);

  const sinP = Math.sin(phi1);
  const cosP = Math.cos(phi1);
  const tanP = Math.tan(phi1);

  const c1 = WGS84_EP2 * cosP * cosP;
  const t1 = tanP * tanP;
  const n1 = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinP * sinP);
  const r1 = (WGS84_A * (1 - WGS84_E2)) / (1 - WGS84_E2 * sinP * sinP) ** 1.5;
  const d = x / (n1 * k0);

  const lat =
    phi1 -
    ((n1 * tanP) / r1) *
      (d ** 2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * WGS84_EP2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * WGS84_EP2 - 3 * c1 * c1) * d ** 6) /
          720);

  const lon =
    lon0 +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * WGS84_EP2 + 24 * t1 * t1) * d ** 5) / 120) /
      cosP;

  return { lon: lon / DEG, lat: lat / DEG };
}

/* ------------------------------------------------------------------ *
 * GeoTIFF（单波段 float32 / int16，未压缩或 deflate）
 * ------------------------------------------------------------------ */

const TIFF_TYPE_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

export function parseGeoTiff(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const littleEndian = buffer[0] === 0x49 && buffer[1] === 0x49;
  if (!littleEndian && !(buffer[0] === 0x4d && buffer[1] === 0x4d)) {
    throw new Error('GeoTIFF: 无法识别的字节序标记');
  }
  const ifdOffset = view.getUint32(4, littleEndian);
  const entryCount = view.getUint16(ifdOffset, littleEndian);
  const tags = new Map();

  for (let i = 0; i < entryCount; i += 1) {
    const base = ifdOffset + 2 + i * 12;
    const tag = view.getUint16(base, littleEndian);
    const type = view.getUint16(base + 2, littleEndian);
    const count = view.getUint32(base + 4, littleEndian);
    const size = (TIFF_TYPE_BYTES[type] ?? 1) * count;
    const valueOffset = size <= 4 ? base + 8 : view.getUint32(base + 8, littleEndian);

    let values;
    if (type === 2) {
      let text = '';
      for (let k = 0; k < count; k += 1) text += String.fromCharCode(buffer[valueOffset + k]);
      values = text.split('\u0000')[0];
    } else if (type === 3) {
      values = new Array(count);
      for (let k = 0; k < count; k += 1) {
        values[k] = view.getUint16(valueOffset + k * 2, littleEndian);
      }
    } else if (type === 4) {
      values = new Array(count);
      for (let k = 0; k < count; k += 1) {
        values[k] = view.getUint32(valueOffset + k * 4, littleEndian);
      }
    } else if (type === 12) {
      values = new Array(count);
      for (let k = 0; k < count; k += 1) {
        values[k] = view.getFloat64(valueOffset + k * 8, littleEndian);
      }
    } else {
      values = [];
      for (let k = 0; k < count; k += 1) values.push(buffer[valueOffset + k]);
    }
    tags.set(tag, { type, count, values });
  }

  const tagValue = (tag) => tags.get(tag)?.values;
  const width = tagValue(256)?.[0];
  const height = tagValue(257)?.[0];
  const bits = tagValue(258)?.[0] ?? 8;
  const compression = tagValue(259)?.[0] ?? 1;
  const sampleFormat = tagValue(339)?.[0] ?? 1;
  const predictor = tagValue(317)?.[0] ?? 1;
  const stripOffsets = tagValue(273);
  const stripCounts = tagValue(279);
  const rowsPerStrip = tagValue(278)?.[0] ?? height;

  if (!width || !height) throw new Error('GeoTIFF: 缺少宽高标签');
  if (!stripOffsets || !stripCounts) throw new Error('GeoTIFF: 缺少条带信息');
  if (predictor !== 1) throw new Error(`GeoTIFF: 暂不支持 Predictor=${predictor}`);
  if (compression !== 1 && compression !== 8) {
    throw new Error(`GeoTIFF: 暂不支持 Compression=${compression}`);
  }
  if (!(bits === 32 && sampleFormat === 3) && !(bits === 16 && sampleFormat === 2)) {
    throw new Error(`GeoTIFF: 暂不支持 BitsPerSample=${bits} SampleFormat=${sampleFormat}`);
  }

  const chunks = stripOffsets.map((offset, index) => {
    const slice = Buffer.from(buffer.subarray(offset, offset + stripCounts[index]));
    return compression === 8 ? inflateSync(slice) : slice;
  });

  const values = new Float32Array(width * height);
  const rowValues = (row) => {
    const chunkIndex = Math.floor(row / rowsPerStrip);
    const rowInChunk = row - chunkIndex * rowsPerStrip;
    const chunk = chunks[chunkIndex];
    const offset = rowInChunk * width * (bits / 8);
    const out = new Array(width);
    for (let col = 0; col < width; col += 1) {
      out[col] =
        bits === 32
          ? chunk.readFloatLE(offset + col * 4)
          : chunk.readInt16LE(offset + col * 2);
    }
    return out;
  };

  const noDataText = tags.get(42113)?.values;
  const noData = typeof noDataText === 'string' ? Number(noDataText) : null;

  for (let row = 0; row < height; row += 1) {
    const rowData = rowValues(row);
    for (let col = 0; col < width; col += 1) {
      const value = rowData[col];
      values[row * width + col] = noData !== null && value === noData ? Number.NaN : value;
    }
  }

  const scale = tagValue(33550);
  const tiepoint = tagValue(33922);
  if (!scale || !tiepoint) throw new Error('GeoTIFF: 缺少 ModelPixelScale / ModelTiepoint');

  return {
    width,
    height,
    bytesPerSample: bits / 8,
    spacingX: scale[0],
    spacingY: scale[1],
    originX: tiepoint[3],
    originY: tiepoint[4],
    values,
  };
}

/* ------------------------------------------------------------------ *
 * OUT 简化（Douglas-Peucker）+ 取整
 * ------------------------------------------------------------------ */

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

export function simplifyPath(points, tolerance = 1.5) {
  if (points.length <= 2) return points.map(([x, y]) => [round1(x), round1(y)]);

  const perpendicular = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop();
    let maxDistance = 0;
    let index = -1;
    for (let i = start + 1; i < end; i += 1) {
      const distance = perpendicular(points[i], points[start], points[end]);
      if (distance > maxDistance) {
        maxDistance = distance;
        index = i;
      }
    }
    if (maxDistance > tolerance && index !== -1) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }

  const result = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) result.push([round1(points[i][0]), round1(points[i][1])]);
  }
  return result;
}

function flatten(points) {
  const out = new Array(points.length * 2);
  points.forEach(([x, y], index) => {
    out[index * 2] = x;
    out[index * 2 + 1] = y;
  });
  return out;
}

/** Liang–Barsky 线段裁剪到 ±half 的正方形内 */
function clipSegment(a, b, half) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [a[0] + half, half - a[0], a[1] + half, half - a[1]];

  for (let i = 0; i < 4; i += 1) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/** 把折线裁到数据框内，可能切出多段（框外的河流/道路不再悬浮在地形外） */
export function clipPathToBox(points, half = DATASET.sideMeters / 2) {
  const result = [];
  let current = [];

  for (let i = 0; i + 1 < points.length; i += 1) {
    const segment = clipSegment(points[i], points[i + 1], half);
    if (!segment) {
      if (current.length > 1) result.push(current);
      current = [];
      continue;
    }

    if (current.length === 0) {
      current.push(segment[0]);
    } else {
      const last = current[current.length - 1];
      if (Math.hypot(last[0] - segment[0][0], last[1] - segment[0][1]) > 1e-6) {
        if (current.length > 1) result.push(current);
        current = [];
      }
    }
    current.push(segment[1]);
  }

  if (current.length > 1) result.push(current);
  return result;
}

/* ------------------------------------------------------------------ *
 * 几何工具
 * ------------------------------------------------------------------ */

function ringCentroid(ring) {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  area *= 0.5;
  if (Math.abs(area) < 1e-9) {
    const xs = ring.map((p) => p[0]);
    const ys = ring.map((p) => p[1]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  }
  return [cx / (6 * area), cy / (6 * area)];
}

/* ------------------------------------------------------------------ *
 * DEM
 * ------------------------------------------------------------------ */

/** 从 257×257 主网格切出 8×8 瓦片，共享边节点完全一致 */
export function tileMasterGrid(values, masterNodes = DATASET.masterNodes) {
  const tilesPerSide = DATASET.tilesPerSide;
  const tileSize = DATASET.tileSizeMeters;
  const nearSpan = DATASET.nearNodes - 1; // 32 个间隔
  const half = (masterNodes - 1) * (tileSize / nearSpan) / 2; // 2000

  const build = (level, nodes, step) => {
    const tiles = [];
    for (let row = 0; row < tilesPerSide; row += 1) {
      for (let col = 0; col < tilesPerSide; col += 1) {
        const heights = new Uint16Array(nodes * nodes);
        for (let r = 0; r < nodes; r += 1) {
          for (let c = 0; c < nodes; c += 1) {
            const masterRow = row * nearSpan + r * step;
            const masterCol = col * nearSpan + c * step;
            const value = values[masterRow * masterNodes + masterCol];
            if (!Number.isFinite(value)) {
              throw new Error(`DEM 空洞：r=${masterRow} c=${masterCol}`);
            }
            heights[r * nodes + c] = Math.round(value * DATASET.demScale);
          }
        }
        tiles.push({
          id: `terrain_r${row}_c${col}_${level}`,
          level,
          row,
          col,
          gridSize: nodes,
          spacing: (tileSize / nearSpan) * step,
          originEast: -half + col * tileSize,
          originNorth: half - row * tileSize,
          heights,
        });
      }
    }
    return tiles;
  };

  return {
    near: build('near', DATASET.nearNodes, 1),
    far: build('far', DATASET.farNodes, 2),
  };
}

export function encodeDemTile(tile) {
  const buffer = Buffer.alloc(DEM_HEADER_BYTES + tile.heights.length * 2);
  buffer.writeUInt32LE(DEM_MAGIC, 0);
  buffer.writeUInt16LE(DEM_VERSION, 4);
  buffer.writeUInt16LE(tile.gridSize, 6);
  buffer.writeFloatLE(tile.originEast, 8);
  buffer.writeFloatLE(tile.originNorth, 12);
  buffer.writeFloatLE(tile.spacing, 16);
  buffer.writeUInt16LE(tile.level === 'near' ? 0 : 1, 20);
  buffer.writeUInt16LE(0, 22);
  buffer.writeUInt32LE(tile.heights.length, 24);
  buffer.writeUInt32LE(0, 28);
  for (let i = 0; i < tile.heights.length; i += 1) {
    buffer.writeUInt16LE(tile.heights[i], DEM_HEADER_BYTES + i * 2);
  }
  return buffer;
}

/* ------------------------------------------------------------------ *
 * 建筑
 * ------------------------------------------------------------------ */

export const MATERIAL_BY_ZONE = { core: 0, residential: 1, industrial: 2 };

export function materialIdFor(zone) {
  return MATERIAL_BY_ZONE[zone] ?? 3;
}

export function encodeBuildings(records) {
  const buffer = Buffer.alloc(records.length * BUILDING_RECORD_BYTES);
  records.forEach((record, index) => {
    const base = index * BUILDING_RECORD_BYTES;
    buffer.writeFloatLE(record.x, base + 0);
    buffer.writeFloatLE(record.z, base + 4);
    buffer.writeFloatLE(record.width, base + 8);
    buffer.writeFloatLE(record.depth, base + 12);
    buffer.writeFloatLE(record.height, base + 16);
    buffer.writeFloatLE(record.rotation, base + 20);
    buffer.writeUInt16LE(record.materialId, base + 24);
    buffer.writeUInt16LE(record.flags, base + 26);
    buffer.writeUInt32LE(0, base + 28);
  });
  return buffer;
}

/** 局部顶点环归一化：去掉闭合重复点、按逆时针（x/z 俯视）定向、起点取最小坐标 */
export function normalizeFootprintRing(points) {
  const ring = [];
  for (const [x, z] of points) {
    const prev = ring[ring.length - 1];
    if (!prev || Math.abs(prev[0] - x) > 1e-6 || Math.abs(prev[1] - z) > 1e-6) {
      ring.push([round3(x), round3(z)]);
    }
  }
  if (ring.length > 1) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) ring.pop();
  }
  if (ring.length < 3) throw new Error('footprint 顶点不足 3 个');

  // 场景平面 x=东、z=南：面积 < 0（俯视顺时针）时屋顶法线朝 +Y
  let area2 = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    area2 += x0 * z1 - x1 * z0;
  }
  if (area2 > 0) ring.reverse();

  // 起点固定为字典序最小点，保证同一栋楼多次构建字节一致
  let start = 0;
  for (let i = 1; i < ring.length; i += 1) {
    if (ring[i][0] < ring[start][0] || (ring[i][0] === ring[start][0] && ring[i][1] < ring[start][1])) {
      start = i;
    }
  }
  return ring.slice(start).concat(ring.slice(0, start));
}

/** footprints.bin：32B 头 + N×16B 记录 + M×8B 局部 ENU 顶点 */
export function encodeFootprints(records) {
  const vertexTotal = records.reduce((sum, record) => sum + record.vertices.length / 2, 0);
  const vertexOffset = FOOTPRINT_HEADER_BYTES + records.length * FOOTPRINT_RECORD_BYTES;
  const buffer = Buffer.alloc(vertexOffset + vertexTotal * 8);

  buffer.writeUInt32LE(FOOTPRINT_MAGIC, 0);
  buffer.writeUInt16LE(FOOTPRINT_VERSION, 4);
  buffer.writeUInt16LE(records.length, 6);
  buffer.writeUInt32LE(vertexTotal, 8);
  buffer.writeUInt32LE(FOOTPRINT_HEADER_BYTES, 12);
  buffer.writeUInt32LE(vertexOffset, 16);

  let cursor = 0;
  records.forEach((record, index) => {
    const base = FOOTPRINT_HEADER_BYTES + index * FOOTPRINT_RECORD_BYTES;
    const vertexCount = record.vertices.length / 2;
    buffer.writeUInt32LE(record.buildingId, base + 0);
    buffer.writeUInt16LE(vertexCount, base + 4);
    buffer.writeUInt16LE(record.materialId, base + 6);
    buffer.writeFloatLE(record.height, base + 8);
    buffer.writeUInt16LE(record.flags, base + 12);
    buffer.writeUInt16LE(0, base + 14);
    for (let v = 0; v < vertexCount; v += 1) {
      const at = vertexOffset + (cursor + v) * 8;
      buffer.writeFloatLE(record.vertices[v * 2], at);
      buffer.writeFloatLE(record.vertices[v * 2 + 1], at + 4);
    }
    cursor += vertexCount;
  });

  return buffer;
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function buildAssets({
  srcDir,
  outDir,
  budgetBytes = DATASET.budgetBytes,
  city = null,
  poisFile = null,
  log = () => {},
}) {
  const origin = city?.center ?? DATASET.origin;
  const sideMeters = city?.edgeMeters ?? DATASET.sideMeters;
  const project = createEnuProjector(origin);
  const assets = [];
  const emit = (relativePath, buffer, meta = {}) => {
    const target = join(outDir, relativePath);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, buffer);
    assets.push({
      path: relativePath,
      bytes: buffer.length,
      sha256: sha256(buffer),
      ...meta,
    });
    return buffer.length;
  };

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  /* --- 建筑 --- */
  const buildingsGeo = readJson(join(srcDir, 'buildings/buildings_filled.geojson'));
  const entries = [];

  for (const feature of buildingsGeo.features) {
    const props = feature.properties;
    const ring = feature.geometry.coordinates[0].map(([lon, lat]) => {
      const { east, north } = project(lon, lat);
      return [east, north];
    });

    const isOsm = props.source === 'osm';
    let x;
    let z;
    let width;
    let depth;
    let rotation = 0;

    if (isOsm) {
      const xs = ring.map((p) => p[0]);
      const ys = ring.map((p) => p[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      x = (minX + maxX) / 2;
      z = -((minY + maxY) / 2);
      width = Math.max(1, maxX - minX);
      depth = Math.max(1, maxY - minY);
    } else {
      const [cx, cy] = ringCentroid(ring);
      x = cx;
      z = -cy;
      width = Math.max(1, props.width_m ?? 12);
      depth = Math.max(1, props.depth_m ?? 12);
      rotation = ((props.rotation_deg ?? 0) * Math.PI) / 180;
    }

    let flags = BUILDING_FLAGS.CAST_SHADOW | BUILDING_FLAGS.RECEIVE_SHADOW;
    if (isOsm) flags |= BUILDING_FLAGS.SOURCE_OSM;
    if (props.height >= 80) flags |= BUILDING_FLAGS.LANDMARK;

    // OSM 锚点：把真实多边形转成相对记录中心的局部场景坐标（x=东、z=南）
    const footprint = isOsm
      ? normalizeFootprintRing(ring.map(([east, north]) => [east - x, -north - z]))
      : null;

    entries.push({
      record: {
        x,
        z,
        width,
        depth,
        height: Math.max(1, props.height ?? 6),
        rotation,
        materialId: materialIdFor(props.zone),
        flags,
      },
      footprint,
    });
  }

  // 排序保证输出与 GeoJSON 顺序解耦（按坐标 + 尺寸），进一步强化确定性
  entries.sort(
    (a, b) =>
      a.record.x - b.record.x ||
      a.record.z - b.record.z ||
      a.record.height - b.record.height ||
      a.record.materialId - b.record.materialId,
  );
  const records = entries.map((entry) => entry.record);
  emit('buildings.bin', encodeBuildings(records), {
    kind: 'buildings',
    count: records.length,
    recordBytes: BUILDING_RECORD_BYTES,
  });

  const footprintRecords = [];
  entries.forEach((entry, index) => {
    if (!entry.footprint) return;
    footprintRecords.push({
      buildingId: index,
      vertices: new Float32Array(entry.footprint.flat()),
      height: entry.record.height,
      materialId: entry.record.materialId,
      flags: entry.record.flags,
    });
  });
  const footprintBuffer = encodeFootprints(footprintRecords);
  emit('footprints.bin', footprintBuffer, {
    kind: 'footprints',
    count: footprintRecords.length,
    recordBytes: FOOTPRINT_RECORD_BYTES,
  });
  log(
    `OSM footprint ${footprintRecords.length} 锚点 / ${footprintBuffer.length}B / ${footprintRecords.reduce(
      (sum, item) => sum + item.vertices.length / 2,
      0,
    )} 顶点`,
  );

  /* --- DEM --- */
  const tiffPath = join(srcDir, 'dem/dem_master_257node_grid_utm49n.tif');
  const tiff = parseGeoTiff(readFileSync(tiffPath));
  if (tiff.width !== DATASET.masterNodes || tiff.height !== DATASET.masterNodes) {
    throw new Error(`DEM 主网格尺寸 ${tiff.width}×${tiff.height}，期望 257×257`);
  }

  // UTM → ENU：每个节点用反算经纬度投到与建筑同一个 ENU 原点，避免格网北/真北混用
  const center = utmToLonLat(
    tiff.originX + (tiff.width - 1) * tiff.spacingX * 0.5,
    tiff.originY - (tiff.height - 1) * tiff.spacingY * 0.5,
  );
  const originEnu = project(center.lon, center.lat);

  const tiles = tileMasterGrid(tiff.values);
  const tileMeta = [];
  for (const level of ['near', 'far']) {
    for (const tile of tiles[level]) {
      const buffer = encodeDemTile(tile);
      const relative = `dem/${tile.id}.bin`;
      emit(relative, buffer, { kind: 'dem-tile', level: tile.level, row: tile.row, col: tile.col });
      tileMeta.push({
        id: tile.id,
        level: tile.level,
        row: tile.row,
        col: tile.col,
        gridSize: tile.gridSize,
        spacing: tile.spacing,
        originEast: round1(tile.originEast),
        originNorth: round1(tile.originNorth),
        file: relative,
      });
    }
  }

  /* --- 公园 / 道路 / 水系 --- */
  const toRing = (coordinates) =>
    flatten(simplifyPath(coordinates.map(([lon, lat]) => {
      const { east, north } = project(lon, lat);
      return [east, north];
    }), 1.5));

  const parksGeo = readJson(join(srcDir, 'buildings/parks.geojson'));
  const parks = {
    version: 1,
    units: 'm',
    frame: 'enu-x-east-y-north',
    items: parksGeo.features.map((feature) => ({
      name: feature.properties.name ?? null,
      type: feature.properties.leisure ?? feature.properties.landuse ?? 'park',
      source: feature.properties.source ?? 'osm',
      ring: toRing(feature.geometry.coordinates[0]),
    })),
  };
  emit('parks.json', Buffer.from(`${JSON.stringify(parks)}\n`), { kind: 'parks', count: parks.items.length });

  const roadsGeo = readJson(join(srcDir, 'osm/roads.geojson'));
  const roadItems = [];
  for (const feature of roadsGeo.features) {
    const projected = feature.geometry.coordinates.map(([lon, lat]) => {
      const { east, north } = project(lon, lat);
      return [east, north];
    });
    for (const segment of clipPathToBox(projected)) {
      roadItems.push({
        name: feature.properties.name ?? null,
        class: feature.properties.highway ?? 'unclassified',
        path: flatten(simplifyPath(segment, 1.5)),
      });
    }
  }
  const roads = { version: 1, units: 'm', frame: 'enu-x-east-y-north', items: roadItems };
  emit('roads.json', Buffer.from(`${JSON.stringify(roads)}\n`), { kind: 'roads', count: roads.items.length });

  const waterAreasGeo = readJson(join(srcDir, 'osm/water_areas.geojson'));
  const waterwaysGeo = readJson(join(srcDir, 'osm/waterways.geojson'));
  const waterLineItems = [];
  for (const feature of waterwaysGeo.features) {
    const projected = feature.geometry.coordinates.map(([lon, lat]) => {
      const { east, north } = project(lon, lat);
      return [east, north];
    });
    for (const segment of clipPathToBox(projected)) {
      waterLineItems.push({
        name: feature.properties.name ?? null,
        type: feature.properties.waterway ?? 'stream',
        path: flatten(simplifyPath(segment, 1.5)),
      });
    }
  }
  const water = {
    version: 1,
    units: 'm',
    frame: 'enu-x-east-y-north',
    areas: waterAreasGeo.features.map((feature) => ({
      name: feature.properties.name ?? null,
      type: feature.properties.water ?? feature.properties.natural ?? 'water',
      ring: toRing(feature.geometry.coordinates[0]),
    })),
    lines: waterLineItems,
  };
  emit('water.json', Buffer.from(`${JSON.stringify(water)}\n`), {
    kind: 'water',
    count: water.areas.length + water.lines.length,
  });

  /* --- 烘焙 AO（只用刚生成的建筑 / DEM / 公园，不新增外部数据） --- */
  // 主网格与 tileMasterGrid 同一套映射：257 节点均匀铺满 4km 方框
  const aoHalf =
    ((DATASET.masterNodes - 1) * (DATASET.tileSizeMeters / (DATASET.nearNodes - 1))) / 2;
  const aoSpacing = (aoHalf * 2) / (DATASET.masterNodes - 1);
  const aoHeightAt = (x, z) => {
    const fx = Math.min(DATASET.masterNodes - 1, Math.max(0, (x + aoHalf) / aoSpacing));
    const fy = Math.min(DATASET.masterNodes - 1, Math.max(0, (aoHalf + z) / aoSpacing));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(DATASET.masterNodes - 1, x0 + 1);
    const y1 = Math.min(DATASET.masterNodes - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const nodes = DATASET.masterNodes;
    const h00 = tiff.values[y0 * nodes + x0];
    const h10 = tiff.values[y0 * nodes + x1];
    const h01 = tiff.values[y1 * nodes + x0];
    const h11 = tiff.values[y1 * nodes + x1];
    return h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty;
  };
  const aoField = bakeAmbientOcclusion({
    records,
    heightAt: aoHeightAt,
    parks: parks.items,
    sideMeters,
  });
  const aoBuffer = encodeAOAsset(aoField);
  emit('ao.bin', aoBuffer, {
    kind: 'ao',
    count: aoField.buildingCount,
    gridSize: aoField.gridSize,
  });
  log(
    `烘焙 AO ${aoBuffer.length}B / ${aoField.stats.totalMs}ms（栅格 ${aoField.stats.rasterMs} / 扫描 ${aoField.stats.scanMs} / 立面 ${aoField.stats.buildingMs}）`,
  );

  // POI 文件：长沙使用 OSM 清单；株洲仍由运行时派生（poiFile = null）
  if (city?.poiFile) {
    if (!poisFile || !existsSync(poisFile)) {
      throw new Error(`城市 ${city.id} 的 POI 文件不存在：${poisFile}`);
    }
    const poiItems = readJson(poisFile);
    if (!Array.isArray(poiItems) || poiItems.length === 0) {
      throw new Error(`城市 ${city.id} 的 POI 文件为空或不是数组`);
    }
    emit('pois.json', Buffer.from(`${JSON.stringify(poiItems)}\n`), {
      kind: 'pois',
      count: poiItems.length,
    });
  }

  /* --- manifest --- */
  const heights = { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY };
  for (const value of tiff.values) {
    if (value < heights.min) heights.min = value;
    if (value > heights.max) heights.max = value;
  }

  const totalBytes = assets.reduce((sum, item) => sum + item.bytes, 0);
  const manifest = {
    version: 3,
    city: city
      ? {
          id: city.id,
          nameZh: city.nameZh,
          nameEn: city.nameEn,
          center: { lon: origin.lon, lat: origin.lat, height: origin.height ?? 0 },
          edgeMeters: sideMeters,
          tile: city.tile,
          density: city.density,
          rules: city.rules,
          poiFile: city.poiFile ? 'pois.json' : null,
          crs: city.crs,
          attribution: city.attribution,
        }
      : null,
    dataset: {
      label: city ? `${city.nameZh} 4km × 4km（UTM 49N / WGS84）` : 'M0 4km × 4km（UTM 49N / WGS84）',
      origin: { lon: origin.lon, lat: origin.lat, height: origin.height ?? 0 },
      sideMeters,
      enuOriginOffset: { east: round1(originEnu.east), north: round1(originEnu.north) },
      dem: {
        source: 'Copernicus DEM GLO-30（ESA/DLR，需署名）',
        masterNodes: tiff.width,
        masterSpacing: tiff.spacingX,
        scale: DATASET.demScale,
        tileSize: DATASET.tileSizeMeters,
        tilesPerSide: DATASET.tilesPerSide,
        nearNodes: DATASET.nearNodes,
        farNodes: DATASET.farNodes,
      },
      heightRange: {
        min: heights.min,
        max: heights.max,
      },
    },
    terrain: { tiles: tileMeta },
    assets,
    totals: {
      files: assets.length,
      bytes: totalBytes,
      budgetBytes,
    },
  };

  // 紧凑 JSON：manifest 里 128 个瓦片条目，缩进会平白多出几十 KB
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest)}\n`);
  writeFileSync(join(outDir, 'manifest.json'), manifestBuffer);

  if (totalBytes + manifestBuffer.length > budgetBytes) {
    throw new Error(
      `资产总量 ${(totalBytes + manifestBuffer.length)}B 超出预算 ${budgetBytes}B`,
    );
  }

  log(`建筑 ${records.length} 栋 / ${assets.find((a) => a.kind === 'buildings').bytes}B`);
  log(`DEM 瓦片 ${tileMeta.length} 块（near ${DATASET.nearNodes}² + far ${DATASET.farNodes}²）`);
  log(`公园 ${parks.items.length} / 道路 ${roads.items.length} / 水域 ${water.areas.length} + 河流 ${water.lines.length}`);
  log(`资产总计 ${(totalBytes / 1024).toFixed(1)} KB（预算 ${(budgetBytes / 1024).toFixed(0)} KB）`);

  return { manifest, assets, totalBytes: totalBytes + manifestBuffer.length };
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function parseArgs(argv) {
  const args = {
    city: 'all',
    dataRoot: process.env.M0_DATA_ROOT ?? (process.env.M0_DATA_DIR ? join(process.env.M0_DATA_DIR, '..') : ''),
    src: '',
    out: 'public/assets',
    budget: DATASET.budgetBytes,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--city') args.city = argv[++i];
    else if (argv[i] === '--data-root') args.dataRoot = argv[++i];
    else if (argv[i] === '--src') args.src = argv[++i];
    else if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--budget') args.budget = Number(argv[++i]);
  }
  return args;
}

/** 城市配置目录（cities/*.json，排除 *-pois.json） */
export function listCityConfigs(configDir) {
  return readdirSync(configDir)
    .filter((name) => name.endsWith('.json') && !name.endsWith('-pois.json'))
    .sort()
    .map((name) => readJson(join(configDir, name)));
}

/** 校验城市配置必备字段，构建脚本只读配置、不再硬编码株洲 */
export function validateCityConfig(config) {
  const required = [
    'id',
    'nameZh',
    'nameEn',
    'center',
    'edgeMeters',
    'tile',
    'density',
    'rules',
    'assetDir',
    'dataDir',
    'crs',
    'attribution',
  ];
  for (const key of required) {
    if (config[key] === undefined || config[key] === null) {
      throw new Error(`城市配置 ${config.id ?? '?'} 缺字段 ${key}`);
    }
  }
  if (!Number.isFinite(config.center.lon) || !Number.isFinite(config.center.lat)) {
    throw new Error(`城市 ${config.id} 的中心经纬度非法`);
  }
  if (!(config.edgeMeters > 0) || !(config.tile?.sizeMeters > 0)) {
    throw new Error(`城市 ${config.id} 的边长 / 瓦片尺寸非法`);
  }
  return config;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = fileURLToPath(new URL('..', import.meta.url));
  const configDir = join(rootDir, 'cities');
  const outRoot = args.out === 'public/assets' ? join(rootDir, 'public/assets') : args.out;

  const all = listCityConfigs(configDir).map(validateCityConfig);
  const selected = args.city === 'all' ? all : all.filter((config) => config.id === args.city);
  if (selected.length === 0) {
    console.error(`未知城市：${args.city}（可选：${all.map((item) => item.id).join(' | ')} | all）`);
    process.exit(1);
  }
  if (!args.src && !args.dataRoot) {
    console.error('缺少 --data-root <两城数据父目录>（或设置 M0_DATA_ROOT / M0_DATA_DIR）');
    process.exit(1);
  }

  // all：先清空 public/assets，避免旧扁平资产残留
  if (args.city === 'all') rmSync(outRoot, { recursive: true, force: true });

  for (const config of selected) {
    const srcDir = args.src || join(args.dataRoot, config.dataDir);
    if (!existsSync(srcDir)) {
      console.error(`数据目录不存在：${srcDir}`);
      process.exit(1);
    }
    const outDir = join(outRoot, config.assetDir);
    const poisFile = config.poiFile ? join(rootDir, config.poiFile) : null;
    const result = buildAssets({
      srcDir,
      outDir,
      budgetBytes: args.budget,
      city: config,
      poisFile,
      log: console.log,
    });
    console.log(`[${config.id}] 输出目录：${outDir}`);
    console.log(`[${config.id}] 总量：${result.totalBytes}B（含 manifest）`);
  }
}
