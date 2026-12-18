#!/usr/bin/env node
/**
 * 数据硬伤离线修复：建筑 footprint 压路、公园与道路走廊重叠。
 *
 * 源 GeoJSON / DEM 不在仓库里，因此这里不重新投影原始数据，只对已提交的
 * public/assets/<city>/ 做确定性的几何后处理，并把过程固化成脚本：
 *
 *   1. 读出 buildings.bin / footprints.bin / roads.json / parks.json；
 *   2. 建筑统一换算成 ENU 多边形（OSM 用真实 footprint 顶点，程序化用记录矩形）；
 *   3. 与「道路中心线 + 按等级宽度」的走廊求交（square cap，含交叉口与 _link 匝道）；
 *   4. 相交的按走廊裁剪：OSM 保留面积最大的多边形块，程序化在剩余区域求最大内接轴对齐矩形；
 *      完全被走廊覆盖 / 剩余过小的删除；
 *   5. 公园逐环挖掉道路走廊，保留走廊外 >=1m² 的多边形，写回 rings；
 *   6. 重编码 buildings.bin / footprints.bin / parks.json，重烘焙 ao.bin，刷新 manifest；
 *   7. 断言：修复后相交数为 0、公园重叠面积为 0、株洲栋数 >= 1750、地标与高楼簇峰值不变。
 *
 * 用法：
 *   node scripts/fix-road-overlaps.mjs                 # 修复 + 校验，写 docs/road-overlap-report.json
 *   node scripts/fix-road-overlaps.mjs --check-only    # 只校验已提交资产（CI / assets:verify）
 *
 * 复现（从修复前的提交重建）：
 *   git checkout 77d4d76 -- public/assets
 *   node scripts/fix-road-overlaps.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDING_FLAGS, encodeBuildings, encodeFootprints, normalizeFootprintRing } from './build-assets.mjs';
import { writeCityAO } from './bake-ao.mjs';
import {
  bboxOf,
  buildRoadIndex,
  largestInscribedRectangle,
  largestSimpleSubRing,
  isSimplePolygon,
  localToWorld,
  overlapAreaWithRoads,
  polygonAbsArea,
  polygonIntersectsCapsule,
  queryRoadSegments,
  subtractCapsules,
} from './road-geometry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let ASSET_ROOT = join(ROOT, 'public/assets');
const REPORT_PATH = join(ROOT, 'docs/road-overlap-report.json');
const CITIES = ['zhuzhou', 'changsha'];

/** 建筑裁剪时给走廊额外留的余量（米），保证写回后不会因取整重新压路 */
const BUILDING_MARGIN = 0.35;
/** 公园裁剪余量（米），配合 0.1m 取整仍能保持道路连续可见 */
const PARK_MARGIN = 0.5;
/** OSM 建筑裁剪后剩余面积下限（m²）；低于它视为已被走廊完全吃掉 */
const OSM_MIN_AREA = 4;
/** 程序化建筑收缩后的最小边长 / 面积 */
const PROC_MIN_SIDE = 1.2;
const PROC_MIN_AREA = 3;
/** 高楼 / 地标保护：不删除，允许收缩到更小尺寸 */
const TALL_PROTECT_HEIGHT = 42;
const TALL_MIN_SIDE = 0.8;
const TALL_MIN_AREA = 0.8;
/** 公园裁剪后允许保留的最小碎块面积（m²） */
const PARK_MIN_PIECE = 1;
/** 校验容差 */
const AREA_EPS = 0.05;
/** 株洲最低栋数（要求维持 1800 量级） */
const ZHUZHOU_MIN_BUILDINGS = 1750;

const BUILDING_BYTES = 32;
const FOOTPRINT_HEADER_BYTES = 32;
const FOOTPRINT_RECORD_BYTES = 16;

/* ------------------------------------------------------------------ *
 * 资产读写
 * ------------------------------------------------------------------ */

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function decodeBuildings(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = Math.floor(buffer.byteLength / BUILDING_BYTES);
  const records = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const base = i * BUILDING_BYTES;
    records[i] = {
      x: view.getFloat32(base + 0, true),
      z: view.getFloat32(base + 4, true),
      width: view.getFloat32(base + 8, true),
      depth: view.getFloat32(base + 12, true),
      height: view.getFloat32(base + 16, true),
      rotation: view.getFloat32(base + 20, true),
      materialId: view.getUint16(base + 24, true),
      flags: view.getUint16(base + 26, true),
    };
  }
  return records;
}

function decodeFootprints(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = view.getUint16(6, true);
  const vertexOffset = view.getUint32(16, true);
  const records = [];
  let cursor = 0;
  for (let i = 0; i < count; i += 1) {
    const base = FOOTPRINT_HEADER_BYTES + i * FOOTPRINT_RECORD_BYTES;
    const vertexCount = view.getUint16(base + 4, true);
    const vertices = new Float32Array(vertexCount * 2);
    for (let v = 0; v < vertexCount; v += 1) {
      const at = vertexOffset + (cursor + v) * 8;
      vertices[v * 2] = view.getFloat32(at, true);
      vertices[v * 2 + 1] = view.getFloat32(at + 4, true);
    }
    records.push({
      buildingId: view.getUint32(base + 0, true),
      materialId: view.getUint16(base + 6, true),
      height: view.getFloat32(base + 8, true),
      flags: view.getUint16(base + 12, true),
      vertices,
    });
    cursor += vertexCount;
  }
  return records;
}

function ringToPoints(flat) {
  const points = [];
  for (let i = 0; i + 1 < flat.length; i += 2) points.push([flat[i], flat[i + 1]]);
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) points.pop();
  }
  return points;
}

function round1(value) {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** 输出闭环扁平环（首点重复一次），与 build-assets 的 toRing 格式一致 */
function pointsToRing(points) {
  const flat = [];
  for (const [x, y] of points) {
    flat.push(round1(x), round1(y));
  }
  if (points.length > 0) flat.push(flat[0], flat[1]);
  return flat;
}

/* ------------------------------------------------------------------ *
 * 几何口径
 * ------------------------------------------------------------------ */

/** 建筑在 ENU 下的多边形：OSM 用真实 footprint，程序化用记录矩形 */
function buildingPolygon(record, footprint) {
  if (footprint) {
    const points = [];
    const { vertices } = footprint;
    for (let i = 0; i < vertices.length; i += 2) {
      points.push([record.x + vertices[i], -record.z - vertices[i + 1]]);
    }
    return points;
  }
  const halfW = record.width / 2;
  const halfD = record.depth / 2;
  return [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ].map(([dx, dz]) => localToWorld([dx, dz], record));
}

function inflate(segment, margin) {
  return { ...segment, halfWidth: segment.halfWidth + margin };
}

function intersectingSegments(index, polygon) {
  const bbox = bboxOf(polygon);
  return queryRoadSegments(index, bbox).filter((segment) =>
    polygonIntersectsCapsule(polygon, segment),
  );
}

/* ------------------------------------------------------------------ *
 * 建筑修复
 * ------------------------------------------------------------------ */

function comparePieces(a, b) {
  const areaA = polygonAbsArea(a);
  const areaB = polygonAbsArea(b);
  if (areaB !== areaA) return areaB - areaA;
  const boxA = bboxOf(a);
  const boxB = bboxOf(b);
  return boxA.minX - boxB.minX || boxA.minY - boxB.minY;
}

/**
 * 程序化建筑：在剩余区域里求最大内接轴对齐矩形（局部坐标系）。
 * 返回新的 width/depth/中心（ENU）或 null（应删除）。
 */
function shrinkProcedural(polygon, record, segments) {
  const pieces = subtractCapsules(polygon, segments.map((s) => inflate(s, BUILDING_MARGIN)), 0.5);
  // 地标 / 塔楼不删：允许收缩到很小的矩形，保住天际线与高楼簇峰值
  const protectedBuilding = record.height >= TALL_PROTECT_HEIGHT || (record.flags & BUILDING_FLAGS.LANDMARK) !== 0;
  const minSide = protectedBuilding ? TALL_MIN_SIDE : PROC_MIN_SIDE;
  const minArea = protectedBuilding ? TALL_MIN_AREA : PROC_MIN_AREA;
  let best = null;
  for (const piece of pieces.sort(comparePieces)) {
    const rect = largestInscribedRectangle(piece, record);
    if (!rect) continue;
    if (rect.width < minSide || rect.depth < minSide || rect.area < minArea) continue;
    if (!best || rect.area > best.rect.area) best = { rect, piece };
  }
  if (!best) return null;
  const center = localToWorld(best.rect.centerLocal, record);
  return {
    x: center[0],
    z: -center[1],
    width: best.rect.width,
    depth: best.rect.depth,
    rectArea: best.rect.area,
  };
}

/** 用 ENU 多边形重算 OSM 记录中心 / bbox 尺寸与局部顶点 */
function footprintFromPolygon(polygon, record, footprint) {
  const box = bboxOf(polygon);
  const x = (box.minX + box.maxX) / 2;
  const z = -((box.minY + box.maxY) / 2);
  const width = Math.max(1, box.maxX - box.minX);
  const depth = Math.max(1, box.maxY - box.minY);
  const local = normalizeFootprintRing(polygon.map(([east, north]) => [east - x, -north - z]));
  const vertices = new Float32Array(local.length * 2);
  local.forEach(([vx, vz], index) => {
    vertices[index * 2] = vx;
    vertices[index * 2 + 1] = vz;
  });
  return {
    record: { ...record, x, z, width, depth },
    footprint: { ...footprint, vertices, height: record.height },
  };
}

/**
 * OSM 建筑：裁剪后保留面积最大的多边形块，重算 bbox 中心与局部顶点。
 * 返回 { record, footprint } 或 null（应删除）。
 */
function shrinkOsm(polygon, record, footprint, segments) {
  const pieces = subtractCapsules(polygon, segments.map((s) => inflate(s, BUILDING_MARGIN)), 0.5);
  if (pieces.length === 0) return null;
  pieces.sort(comparePieces);
  for (const piece of pieces) {
    // 半平面裁剪凹多边形可能得到弱简单环（沿裁剪线自重叠），再取一次最大简单子环
    const simple = largestSimpleSubRing(piece);
    if (!isSimplePolygon(simple.points)) continue;
    if (polygonAbsArea(simple.points) < OSM_MIN_AREA) continue;
    return footprintFromPolygon(simple.points, record, footprint);
  }
  return null;
}

/**
 * 地标 / 塔楼兜底：整体平移到最近的路侧（保留尺寸与高度）。
 * 对每个相交路段分别计算「往 +法线 / −法线」所需的最小位移，取较小的一侧。
 */
function pushOutOfRoads(polygon, record, segments, margin = BUILDING_MARGIN) {
  let current = { ...record };
  let poly = polygon;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const hits = segments.filter((segment) => polygonIntersectsCapsule(poly, segment));
    if (hits.length === 0) return current;

    let best = null;
    for (const segment of hits) {
      const dx = segment.bx - segment.ax;
      const dy = segment.by - segment.ay;
      const length = Math.hypot(dx, dy);
      if (length < 1e-9) continue;
      const nx = -dy / length;
      const ny = dx / length;
      let minSd = Number.POSITIVE_INFINITY;
      let maxSd = Number.NEGATIVE_INFINITY;
      for (const point of poly) {
        const sd = nx * (point[0] - segment.ax) + ny * (point[1] - segment.ay);
        if (sd < minSd) minSd = sd;
        if (sd > maxSd) maxSd = sd;
      }
      const clean = segment.halfWidth + margin;
      const candidates = [
        { shift: clean - minSd, nx, ny },
        { shift: clean + maxSd, nx: -nx, ny: -ny },
      ]
        .filter((item) => item.shift > 0)
        .sort((a, b) => a.shift - b.shift);
      const candidate = candidates[0];
      if (!candidate) continue;
      if (!best || candidate.shift < best.shift) best = candidate;
    }
    if (!best) return null;
    current = {
      ...current,
      x: current.x + best.nx * best.shift,
      z: current.z - best.ny * best.shift,
    };
    // 整栋平移：记录中心与 footprint 顶点一起挪，保证两者始终对齐
    poly = poly.map(([east, north]) => [east + best.nx * best.shift, north - best.ny * best.shift]);
  }
  return segments.some((segment) => polygonIntersectsCapsule(poly, segment)) ? null : current;
}

/** 地标 / 塔楼兜底：在 60m 半径内按 16 个方向搜一个完全避让道路的落点 */
function searchFreePosition(polygon, record, roadsIndex, maxRadius = 60) {
  for (let radius = 2; radius <= maxRadius; radius += 2) {
    for (let step = 0; step < 16; step += 1) {
      const angle = (step / 16) * Math.PI * 2;
      const dx = Math.cos(angle) * radius;
      const dy = Math.sin(angle) * radius;
      const shifted = polygon.map(([east, north]) => [east + dx, north + dy]);
      if (intersectingSegments(roadsIndex, shifted).length === 0) {
        return { ...record, x: record.x + dx, z: record.z - dy };
      }
    }
  }
  return null;
}

/**
 * 单栋建筑的最终处置：裁剪 → 校验 → 必要时再裁剪 / 平移，最多 3 轮。
 * 返回 { record, footprint, shrunk, relocated } 或 null（删除）。
 */
function resolveBuilding({ record, footprint, isOsm, roadsIndex }) {
  let currentRecord = record;
  let currentFootprint = footprint;
  let polygon = buildingPolygon(currentRecord, currentFootprint);
  let shrunk = false;
  let relocated = false;
  const protectedBuilding =
    record.height >= TALL_PROTECT_HEIGHT || (record.flags & BUILDING_FLAGS.LANDMARK) !== 0;

  for (let attempt = 0; attempt < (protectedBuilding ? 6 : 4); attempt += 1) {
    const hits = intersectingSegments(roadsIndex, polygon);
    const simple = !isOsm || isSimplePolygon(polygon);
    if (hits.length === 0 && simple) {
      return { record: currentRecord, footprint: currentFootprint, shrunk, relocated };
    }

    if (isOsm && currentFootprint) {
      const fixed = shrinkOsm(polygon, currentRecord, currentFootprint, hits);
      if (fixed) {
        currentRecord = fixed.record;
        currentFootprint = fixed.footprint;
        shrunk = true;
      } else if (protectedBuilding && hits.length > 0) {
        // 地标 / 塔楼不删：整栋沿道路法线平移，footprint 顶点随记录一起移动
        const moved =
          pushOutOfRoads(polygon, currentRecord, hits) ??
          searchFreePosition(polygon, currentRecord, roadsIndex);
        if (!moved) return null;
        currentRecord = moved;
        relocated = true;
      } else {
        return null;
      }
    } else {
      const fixed = hits.length > 0 ? shrinkProcedural(polygon, currentRecord, hits) : null;
      if (fixed) {
        currentRecord = { ...currentRecord, ...fixed };
        shrunk = true;
      } else if (protectedBuilding && hits.length > 0) {
        const moved =
          pushOutOfRoads(polygon, currentRecord, hits) ??
          searchFreePosition(polygon, currentRecord, roadsIndex);
        if (!moved) return null;
        currentRecord = moved;
        relocated = true;
      } else {
        return null;
      }
    }
    polygon = buildingPolygon(currentRecord, currentFootprint);
  }
  return null;
}

function fixBuildings({ cityDir, roads, roadsIndex, stats }) {
  const records = decodeBuildings(readFileSync(join(cityDir, 'buildings.bin')));
  const footprints = decodeFootprints(readFileSync(join(cityDir, 'footprints.bin')));
  const footprintById = new Map(footprints.map((item) => [item.buildingId, item]));

  const keptRecords = [];
  const keptFootprints = [];

  records.forEach((record, index) => {
    const isOsm = (record.flags & BUILDING_FLAGS.SOURCE_OSM) !== 0;
    const footprint = footprintById.get(index) ?? null;
    let currentRecord = record;
    let currentFootprint = footprint;

    // 源数据多部件外环被串成单环 → 先修复成简单多边形，再做道路裁剪
    if (isOsm && footprint) {
      const sanitized = largestSimpleSubRing(buildingPolygon(record, footprint));
      if (sanitized.repaired) {
        const rebuilt = footprintFromPolygon(sanitized.points, record, footprint);
        currentRecord = rebuilt.record;
        currentFootprint = rebuilt.footprint;
        stats.buildings.repairedRings += 1;
      }
    }

    const resolved = resolveBuilding({
      record: currentRecord,
      footprint: currentFootprint,
      isOsm,
      roadsIndex,
    });
    if (!resolved) {
      stats.buildings.deleted.total += 1;
      if (isOsm) stats.buildings.deleted.osm += 1;
      else stats.buildings.deleted.procedural += 1;
      return;
    }
    if (resolved.shrunk) {
      stats.buildings.shrunk.total += 1;
      if (isOsm) stats.buildings.shrunk.osm += 1;
      else stats.buildings.shrunk.procedural += 1;
    }
    if (resolved.relocated) {
      stats.buildings.relocated.total += 1;
      if (record.height >= 80) stats.buildings.relocated.landmarks += 1;
    }
    keptRecords.push(resolved.record);
    keptFootprints.push(resolved.footprint ? { ...resolved.footprint } : null);
  });

  // 写盘前先在内存里自检一遍：编码 / 重映射若出问题会在这里暴露
  let inMemoryViolations = 0;
  keptRecords.forEach((record, newId) => {
    if (intersectingSegments(roadsIndex, buildingPolygon(record, keptFootprints[newId])).length > 0) {
      inMemoryViolations += 1;
    }
  });
  if (inMemoryViolations > 0) {
    throw new Error(`内存自检失败：${inMemoryViolations} 栋写盘前仍压路`);
  }

  // buildingId 重映射：footprints 记录与建筑一一对应
  const footprintRecords = [];
  keptFootprints.forEach((footprint, newId) => {
    if (!footprint) return;
    footprintRecords.push({ ...footprint, buildingId: newId });
  });

  writeFileSync(join(cityDir, 'buildings.bin'), encodeBuildings(keptRecords));
  writeFileSync(join(cityDir, 'footprints.bin'), encodeFootprints(footprintRecords));

  // 写盘后按运行时同样的解码方式复验（构建期断言：相交数必须为 0）
  const chkRecords = decodeBuildings(readFileSync(join(cityDir, 'buildings.bin')));
  const chkFootprints = decodeFootprints(readFileSync(join(cityDir, 'footprints.bin')));
  const chkMap = new Map(chkFootprints.map((item) => [item.buildingId, item]));
  let postViolations = 0;
  chkRecords.forEach((record, newId) => {
    if (intersectingSegments(roadsIndex, buildingPolygon(record, chkMap.get(newId) ?? null)).length > 0) {
      postViolations += 1;
    }
  });
  if (postViolations > 0) {
    throw new Error(`写盘复验失败：${postViolations} 栋仍压路`);
  }

  stats.buildings.after.total = keptRecords.length;
  stats.buildings.after.osm = keptRecords.filter(
    (record) => (record.flags & BUILDING_FLAGS.SOURCE_OSM) !== 0,
  ).length;
  stats.buildings.after.procedural = stats.buildings.after.total - stats.buildings.after.osm;
  stats.buildings.after.footprintCount = footprintRecords.length;

  return { records: keptRecords, footprints: footprintRecords };
}

/* ------------------------------------------------------------------ *
 * 公园修复
 * ------------------------------------------------------------------ */

function parkPieces(rings, index, margin) {
  const pieces = [];
  for (const ring of rings) {
    const polygon = ringToPoints(ring);
    if (polygon.length < 3) continue;
    const hits = intersectingSegments(index, polygon);
    if (hits.length === 0) {
      pieces.push(polygon);
      continue;
    }
    pieces.push(
      ...subtractCapsules(polygon, hits.map((s) => inflate(s, margin)), PARK_MIN_PIECE),
    );
  }
  return pieces;
}

function measureParkOverlap(rings, index) {
  let overlap = 0;
  let area = 0;
  for (const ring of rings) {
    const polygon = ringToPoints(ring);
    if (polygon.length < 3) continue;
    area += polygonAbsArea(polygon);
    const hits = intersectingSegments(index, polygon);
    if (hits.length === 0) continue;
    overlap += overlapAreaWithRoads(polygon, hits);
  }
  return { overlap, area };
}

function fixParks({ cityDir, roadsIndex, stats }) {
  const parks = readJson(join(cityDir, 'parks.json'));
  // runCity 已用 analyze 填过汇总值，这里按公园逐项重算，先清零避免重复累计
  stats.parks.before.parks = parks.items.length;
  stats.parks.before.overlapArea = 0;
  stats.parks.before.area = 0;
  stats.parks.before.overlappingParks = 0;
  stats.parks.before.items = [];

  const items = parks.items.map((park, index) => {
    const rings = park.rings ?? [park.ring];
    const before = measureParkOverlap(rings, roadsIndex);
    stats.parks.before.area += before.area;
    stats.parks.before.overlapArea += before.overlap;
    if (before.overlap > AREA_EPS) stats.parks.before.overlappingParks += 1;
    stats.parks.before.items.push({
      index,
      name: park.name,
      area: Number(before.area.toFixed(2)),
      overlapArea: Number(before.overlap.toFixed(2)),
      overlapPct: before.area > 0 ? Number(((before.overlap / before.area) * 100).toFixed(2)) : 0,
    });

    // 先取整再排序：保证二次运行时（输入已是取整坐标）顺序与字节完全一致
    const ringsOut = parkPieces(rings, roadsIndex, PARK_MARGIN)
      .map((piece) => pointsToRing(piece))
      .filter((ring) => ring.length >= 8);
    const ringArea = (ring) => polygonAbsArea(ringToPoints(ring));
    const ringBox = (ring) => bboxOf(ringToPoints(ring));
    ringsOut.sort((a, b) => {
      const areaDelta = ringArea(b) - ringArea(a);
      if (areaDelta !== 0) return areaDelta;
      const boxA = ringBox(a);
      const boxB = ringBox(b);
      return boxA.minX - boxB.minX || boxA.minY - boxB.minY;
    });
    const pieces = ringsOut;

    const next = { ...park, ring: pieces[0] };
    if (pieces.length > 1) next.rings = pieces;
    else delete next.rings;

    const after = measureParkOverlap(next.rings ?? [next.ring], roadsIndex);
    stats.parks.after.area += after.area;
    stats.parks.after.overlapArea += after.overlap;
    if (after.overlap > AREA_EPS) stats.parks.after.overlappingParks += 1;
    stats.parks.after.items.push({
      index,
      name: park.name,
      area: Number(after.area.toFixed(2)),
      overlapArea: Number(after.overlap.toFixed(2)),
      rings: pieces.length,
    });
    if (pieces.length > (park.rings ? park.rings.length : 1)) stats.parks.splitPieces += 1;
    return next;
  });

  stats.parks.after.parks = items.length;
  writeFileSync(join(cityDir, 'parks.json'), Buffer.from(`${JSON.stringify({ ...parks, items })}\n`));
  return items;
}

/* ------------------------------------------------------------------ *
 * 指标
 * ------------------------------------------------------------------ */

function clusterPeaks(records, sideMeters, limit = 15) {
  const cell = 500;
  const peaks = new Map();
  for (const record of records) {
    const east = record.x;
    const north = -record.z;
    const cx = Math.floor((east + sideMeters / 2) / cell);
    const cy = Math.floor((north + sideMeters / 2) / cell);
    const key = `${cx},${cy}`;
    const current = peaks.get(key);
    if (!current || record.height > current.height) {
      peaks.set(key, { key, height: record.height, buildings: (current?.buildings ?? 0) + 1 });
    } else {
      current.buildings += 1;
    }
  }
  return [...peaks.values()]
    .sort((a, b) => b.height - a.height || (a.key < b.key ? -1 : 1))
    .slice(0, limit);
}

function tallest(records) {
  let best = null;
  records.forEach((record, index) => {
    if (!best || record.height > best.height) {
      best = { index, height: record.height, east: record.x, north: -record.z, width: record.width, depth: record.depth };
    }
  });
  return best;
}

function analyze(cityDir) {
  const manifest = readJson(join(cityDir, 'manifest.json'));
  const roads = readJson(join(cityDir, 'roads.json')).items;
  const parks = readJson(join(cityDir, 'parks.json')).items;
  const roadsIndex = buildRoadIndex(roads);
  const records = decodeBuildings(readFileSync(join(cityDir, 'buildings.bin')));
  const footprints = decodeFootprints(readFileSync(join(cityDir, 'footprints.bin')));
  const footprintById = new Map(footprints.map((item) => [item.buildingId, item]));

  let intersecting = 0;
  let intersectingOsm = 0;
  let osm = 0;
  let malformedRings = 0;
  records.forEach((record, index) => {
    const isOsm = (record.flags & BUILDING_FLAGS.SOURCE_OSM) !== 0;
    if (isOsm) osm += 1;
    const polygon = buildingPolygon(record, footprintById.get(index) ?? null);
    if (isOsm && !isSimplePolygon(polygon)) malformedRings += 1;
    if (intersectingSegments(roadsIndex, polygon).length > 0) {
      intersecting += 1;
      if (isOsm) intersectingOsm += 1;
    }
  });

  let parkOverlap = 0;
  for (const park of parks) {
    const rings = park.rings ?? [park.ring];
    parkOverlap += measureParkOverlap(rings, roadsIndex).overlap;
  }

  return {
    manifest,
    roads,
    roadsIndex,
    parks,
    records,
    footprints,
    intersecting,
    intersectingOsm,
    intersectingProcedural: intersecting - intersectingOsm,
    osm,
    footprintCount: footprints.length,
    malformedRings,
    parkOverlap,
    clusterPeaks: clusterPeaks(records, manifest.dataset.sideMeters),
    tallest: tallest(records),
    landmarks: records.filter((record) => record.height >= 80).length,
  };
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

function emptyStats() {
  return {
    buildings: {
      before: { total: 0, osm: 0, procedural: 0, intersecting: 0, intersectingOsm: 0, intersectingProcedural: 0, footprintArea: 0 },
      deleted: { total: 0, osm: 0, procedural: 0 },
      shrunk: { total: 0, osm: 0, procedural: 0 },
      after: { total: 0, osm: 0, procedural: 0, footprintCount: 0 },
      repairedRings: 0,
      relocated: { total: 0, landmarks: 0 },
    },
    parks: {
      before: { parks: 0, overlappingParks: 0, overlapArea: 0, area: 0, items: [] },
      after: { parks: 0, overlappingParks: 0, overlapArea: 0, area: 0, items: [] },
      splitPieces: 0,
    },
  };
}

function assetEntry(manifest, kind) {
  return manifest.assets.find((asset) => asset.kind === kind);
}

function refreshAsset(manifest, kind, buffer, meta) {
  const entry = assetEntry(manifest, kind);
  if (!entry) throw new Error(`manifest 缺少 ${kind} 条目`);
  entry.bytes = buffer.length;
  entry.sha256 = sha256(buffer);
  Object.assign(entry, meta);
}

function runCity(cityId, { checkOnly }) {
  const cityDir = join(ASSET_ROOT, cityId);
  if (!existsSync(join(cityDir, 'manifest.json'))) {
    throw new Error(`找不到城市资产：${cityDir}`);
  }

  const before = analyze(cityDir);
  const stats = emptyStats();
  stats.buildings.before = {
    total: before.records.length,
    osm: before.osm,
    procedural: before.records.length - before.osm,
    intersecting: before.intersecting,
    intersectingOsm: before.intersectingOsm,
    intersectingProcedural: before.intersectingProcedural,
    footprintCount: before.footprintCount,
    malformedRings: before.malformedRings,
  };
  stats.parks.before.parks = before.parks.length;
  stats.parks.before.overlapArea = Number(before.parkOverlap.toFixed(2));
  stats.clusterPeaksBefore = before.clusterPeaks;
  stats.tallestBefore = before.tallest;
  stats.landmarksBefore = before.landmarks;

  if (checkOnly) {
    stats.buildings.after = { ...stats.buildings.before };
    stats.parks.after.parks = before.parks.length;
    stats.parks.after.overlapArea = stats.parks.before.overlapArea;
    stats.clusterPeaksAfter = before.clusterPeaks;
    stats.tallestAfter = before.tallest;
    stats.landmarksAfter = before.landmarks;
    return { cityId, checkOnly: true, stats, after: before };
  }

  const bytesBefore = {
    buildings: readFileSync(join(cityDir, 'buildings.bin')).length,
    footprints: readFileSync(join(cityDir, 'footprints.bin')).length,
    parks: readFileSync(join(cityDir, 'parks.json')).length,
    ao: existsSync(join(cityDir, 'ao.bin')) ? readFileSync(join(cityDir, 'ao.bin')).length : 0,
  };

  fixBuildings({ cityDir, roads: before.roads, roadsIndex: before.roadsIndex, stats });
  fixParks({ cityDir, roadsIndex: before.roadsIndex, stats });

  // manifest：刷新 buildings / footprints / parks 条目与城市栋数，然后重烘焙 AO
  const manifest = before.manifest;
  refreshAsset(manifest, 'buildings', readFileSync(join(cityDir, 'buildings.bin')), {
    count: stats.buildings.after.total,
  });
  refreshAsset(manifest, 'footprints', readFileSync(join(cityDir, 'footprints.bin')), {
    count: stats.buildings.after.footprintCount,
  });
  refreshAsset(manifest, 'parks', readFileSync(join(cityDir, 'parks.json')), {
    count: stats.parks.after.parks,
  });
  if (manifest.city?.density) manifest.city.density.buildings = stats.buildings.after.total;
  manifest.totals = {
    ...manifest.totals,
    files: manifest.assets.length,
    bytes: manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0),
  };
  writeFileSync(join(cityDir, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
  writeCityAO(cityDir);

  // 重新从磁盘读一遍，确保断言针对真正写出的字节
  const after = analyze(cityDir);
  stats.buildings.after = {
    ...stats.buildings.after,
    total: after.records.length,
    osm: after.osm,
    procedural: after.records.length - after.osm,
    intersecting: after.intersecting,
    intersectingOsm: after.intersectingOsm,
    intersectingProcedural: after.intersectingProcedural,
    footprintCount: after.footprintCount,
    malformedRings: after.malformedRings,
  };
  stats.parks.after.parks = after.parks.length;
  stats.parks.after.overlapArea = Number(after.parkOverlap.toFixed(2));
  stats.clusterPeaksAfter = after.clusterPeaks;
  stats.tallestAfter = after.tallest;
  stats.landmarksAfter = after.landmarks;
  stats.bytes = {
    before: bytesBefore,
    after: {
      buildings: readFileSync(join(cityDir, 'buildings.bin')).length,
      footprints: readFileSync(join(cityDir, 'footprints.bin')).length,
      parks: readFileSync(join(cityDir, 'parks.json')).length,
      ao: readFileSync(join(cityDir, 'ao.bin')).length,
    },
    total: after.manifest.totals.bytes,
    budget: after.manifest.totals.budgetBytes,
  };

  return { cityId, checkOnly: false, stats, after, before };
}

function assertCity(cityId, stats, after) {
  const failures = [];
  if (after.intersecting !== 0) {
    failures.push(`建筑-道路相交 ${after.intersecting} 栋（应为 0）`);
  }
  if (after.parkOverlap > AREA_EPS) {
    failures.push(`公园-道路重叠 ${after.parkOverlap.toFixed(2)}m²（应为 0）`);
  }
  if (after.footprintCount !== after.osm) {
    failures.push(`footprints ${after.footprintCount} 与 OSM 建筑 ${after.osm} 不一致`);
  }
  if (after.malformedRings !== 0) {
    failures.push(`仍有 ${after.malformedRings} 个自交 footprint 环`);
  }
  if (cityId === 'zhuzhou' && after.records.length < ZHUZHOU_MIN_BUILDINGS) {
    failures.push(`株洲建筑 ${after.records.length} 栋，低于下限 ${ZHUZHOU_MIN_BUILDINGS}`);
  }
  // 15 个高楼簇：按峰值高度多重集比较（地标平移可能跨 500m 瓦片，但峰值不能变）
  const beforePeaks = stats.clusterPeaksBefore.map((peak) => peak.height).sort((a, b) => b - a);
  const afterPeaks = stats.clusterPeaksAfter.map((peak) => peak.height).sort((a, b) => b - a);
  const peaksMatch =
    beforePeaks.length === afterPeaks.length &&
    beforePeaks.every((height, index) => height === afterPeaks[index]);
  if (!peaksMatch) {
    failures.push(`高楼簇峰值变化：${beforePeaks.join(',')} → ${afterPeaks.join(',')}`);
  }
  if (stats.landmarksAfter !== stats.landmarksBefore) {
    failures.push(`h≥80 地标 ${stats.landmarksBefore}→${stats.landmarksAfter}（不能删除）`);
  }
  if (!stats.tallestAfter || stats.tallestAfter.height !== stats.tallestBefore.height) {
    failures.push('最高塔尖高度发生变化');
  }
  const total = after.manifest.totals;
  if (total.bytes > total.budgetBytes) {
    failures.push(`资产 ${total.bytes}B 超出预算 ${total.budgetBytes}B`);
  }
  return failures;
}

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check-only');
  const rootIndex = args.indexOf('--root');
  if (rootIndex >= 0 && args[rootIndex + 1]) {
    ASSET_ROOT = args[rootIndex + 1].startsWith('/')
      ? args[rootIndex + 1]
      : join(ROOT, args[rootIndex + 1]);
  }

  const report = {
    generatedBy: 'scripts/fix-road-overlaps.mjs',
    rule: {
      frame: 'ENU（x=东，y=北）；建筑 x=东、z=南 → north=-z',
      corridor: '道路中心线按等级向两侧各扩半宽，端点 square cap（含交叉口与 _link 匝道）',
      buildingMargin: BUILDING_MARGIN,
      parkMargin: PARK_MARGIN,
      widthSource: 'road-widths.json（构建期与运行期共用）',
    },
    cities: {},
    failures: [],
  };

  for (const cityId of CITIES) {
    if (!existsSync(join(ASSET_ROOT, cityId, 'manifest.json'))) continue;
    const result = runCity(cityId, { checkOnly });
    const failures = assertCity(cityId, result.stats, result.after);
    report.cities[cityId] = { ...result.stats, failures };
    report.failures.push(...failures.map((message) => `${cityId}: ${message}`));

    const s = result.stats;
    console.log(
      `[${cityId}] 建筑 ${s.buildings.before.total}→${s.buildings.after.total} 栋 · ` +
        `相交 ${s.buildings.before.intersecting}→${s.buildings.after.intersecting} · ` +
        `删除 ${s.buildings.deleted.total}（OSM ${s.buildings.deleted.osm} / 程序化 ${s.buildings.deleted.procedural}）· ` +
        `收缩 ${s.buildings.shrunk.total}（OSM ${s.buildings.shrunk.osm} / 程序化 ${s.buildings.shrunk.procedural}）`,
    );
    console.log(
      `[${cityId}] 公园重叠 ${s.parks.before.overlapArea.toFixed(2)}→${s.parks.after.overlapArea.toFixed(2)}m² · ` +
        `多面公园 ${s.parks.splitPieces} 个 · 最高 ${s.tallestAfter?.height}m · h≥80 ${s.landmarksAfter} 栋`,
    );
    if (s.bytes) {
      console.log(
        `[${cityId}] 资产 ${s.bytes.total}B / 预算 ${s.bytes.budget}B（buildings ${s.bytes.before.buildings}→${s.bytes.after.buildings}B）`,
      );
    }
  }

  if (!checkOnly && rootIndex < 0) {
    mkdirSync(join(ROOT, 'docs'), { recursive: true });
    writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`统计已写入 docs/road-overlap-report.json`);
  }

  if (report.failures.length > 0) {
    for (const failure of report.failures) console.error(`断言失败：${failure}`);
    process.exit(1);
  }
  console.log(checkOnly ? '校验通过：建筑零压路、公园零重叠' : '修复完成：建筑零压路、公园零重叠');
}

main();
