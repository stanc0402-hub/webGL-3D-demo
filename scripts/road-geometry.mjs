/**
 * 道路走廊几何（构建期 / 校验共用，纯函数、无 IO）。
 *
 * 约定：
 * - 平面坐标一律 ENU：x = 东，y = 北（与 roads.json / parks.json 一致）。
 * - 建筑 footprint 在资产里是场景坐标（z 朝南），调用方需先转成 ENU：
 *   east = x，north = -z。
 * - 道路走廊 = 以中心线为轴、按道路等级宽度向两侧各扩半宽的矩形
 *   （端点 square cap，符合「含交叉口与匝道」的保守口径）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROAD_WIDTHS = JSON.parse(
  readFileSync(fileURLToPath(new URL('../road-widths.json', import.meta.url)), 'utf8'),
);

export const ROAD_WIDTH_DEFAULT = ROAD_WIDTHS.default;

export function roadWidthForClass(roadClass) {
  if (!roadClass) return ROAD_WIDTH_DEFAULT;
  return ROAD_WIDTHS.widths[roadClass] ?? ROAD_WIDTH_DEFAULT;
}

export function roadHalfWidthForClass(roadClass) {
  return roadWidthForClass(roadClass) / 2;
}

const EPS = 1e-9;

/* ------------------------------------------------------------------ *
 * 基础几何
 * ------------------------------------------------------------------ */

export function polygonArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    area += x0 * y1 - x1 * y0;
  }
  return area / 2;
}

export function polygonAbsArea(points) {
  return Math.abs(polygonArea(points));
}

export function bboxOf(points) {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function pointInPolygon(point, polygon) {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a, b, p) {
  return (
    Math.min(a[0], b[0]) - EPS <= p[0] &&
    p[0] <= Math.max(a[0], b[0]) + EPS &&
    Math.min(a[1], b[1]) - EPS <= p[1] &&
    p[1] <= Math.max(a[1], b[1]) + EPS
  );
}

export function segmentsIntersect(a, b, c, d) {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (o1 * o2 < -EPS && o3 * o4 < -EPS) return true;
  if (Math.abs(o1) <= EPS && onSegment(a, b, c)) return true;
  if (Math.abs(o2) <= EPS && onSegment(a, b, d)) return true;
  if (Math.abs(o3) <= EPS && onSegment(c, d, a)) return true;
  if (Math.abs(o4) <= EPS && onSegment(c, d, b)) return true;
  return false;
}

/** 点到线段距离 */
export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq > 0 ? ((px - ax) * dx + (py - ay) * dy) / lengthSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 多边形是否简单（非相邻边互不相交，且无重复顶点） */
export function isSimplePolygon(polygon) {
  const n = polygon.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if ((j + 1) % n === i || (i + 1) % n === j) continue;
      if (segmentsIntersect(polygon[i], polygon[(i + 1) % n], polygon[j], polygon[(j + 1) % n])) {
        return false;
      }
    }
  }
  return true;
}

/**
 * 源数据里的 OSM footprint 常把多个外环（多部件关系）直接串成一个环，
 * 这种环自交，无法直接做半平面裁剪。这里取「面积最大的连续简单子环」作为主体：
 * - 简单环原样返回（repaired=false）；
 * - 自交环返回最大简单子环（repaired=true）；
 * - 找不到任何简单子环时退回凸包，保证后续几何一定有效。
 */
export function largestSimpleSubRing(polygon) {
  if (isSimplePolygon(polygon)) return { points: polygon, repaired: false };
  const n = polygon.length;
  let best = null;
  for (let start = 0; start < n; start += 1) {
    for (let length = 3; length <= n; length += 1) {
      const run = [];
      for (let k = 0; k < length; k += 1) run.push(polygon[(start + k) % n]);
      if (!isSimplePolygon(run)) break;
      const area = polygonAbsArea(run);
      if (!best || area > best.area) best = { points: run, area };
    }
  }
  if (best) return { points: best.points, repaired: true };
  return { points: convexHull(polygon), repaired: true };
}

/** Andrew monotone chain 凸包（兜底用，保证返回简单多边形） */
export function convexHull(polygon) {
  const points = [...polygon].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const point of points) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper = [];
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const point = points[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/* ------------------------------------------------------------------ *
 * 道路走廊（胶囊矩形）
 * ------------------------------------------------------------------ */

export function capsuleOfSegment(segment) {
  const { ax, ay, bx, by, halfWidth } = segment;
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return null;
  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;
  const u0 = ux * ax + uy * ay;
  const n0 = nx * ax + ny * ay;
  return {
    ux,
    uy,
    nx,
    ny,
    uMin: u0 - halfWidth,
    uMax: u0 + length + halfWidth,
    nMin: n0 - halfWidth,
    nMax: n0 + halfWidth,
    halfWidth,
  };
}

export function capsuleCorners(capsule) {
  const { ux, uy, nx, ny, uMin, uMax, nMin, nMax } = capsule;
  const at = (u, n) => [ux * u + nx * n, uy * u + ny * n];
  return [at(uMin, nMin), at(uMax, nMin), at(uMax, nMax), at(uMin, nMax)];
}

export function pointInCapsule(point, capsule) {
  const u = capsule.ux * point[0] + capsule.uy * point[1];
  const n = capsule.nx * point[0] + capsule.ny * point[1];
  return (
    u >= capsule.uMin - 1e-7 &&
    u <= capsule.uMax + 1e-7 &&
    n >= capsule.nMin - 1e-7 &&
    n <= capsule.nMax + 1e-7
  );
}

/** 多边形与道路走廊是否相交（边相交 / 互相包含都算） */
export function polygonIntersectsCapsule(polygon, segment) {
  const capsule = capsuleOfSegment(segment);
  if (!capsule) return false;
  const bbox = bboxOf(polygon);
  const corners = capsuleCorners(capsule);
  const cbox = bboxOf(corners);
  if (
    bbox.maxX < cbox.minX - 1e-7 ||
    bbox.minX > cbox.maxX + 1e-7 ||
    bbox.maxY < cbox.minY - 1e-7 ||
    bbox.minY > cbox.maxY + 1e-7
  ) {
    return false;
  }

  for (const point of polygon) {
    if (pointInCapsule(point, capsule)) return true;
  }
  for (const corner of corners) {
    if (pointInPolygon(corner, polygon)) return true;
  }
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    for (let k = 0; k < 4; k += 1) {
      if (segmentsIntersect(a, b, corners[k], corners[(k + 1) % 4])) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * 多边形减去走廊（保留走廊外的部分）
 * ------------------------------------------------------------------ */

function clipHalfPlane(polygon, nx, ny, c, sign) {
  const out = [];
  const value = (p) => sign * (nx * p[0] + ny * p[1] - c);
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const va = value(a);
    const vb = value(b);
    if (va >= -1e-9) out.push(a);
    if ((va > 1e-9 && vb < -1e-9) || (va < -1e-9 && vb > 1e-9)) {
      const t = va / (va - vb);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

function cleanRing(points, minEdge = 1e-6) {
  const out = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && Math.hypot(last[0] - point[0], last[1] - point[1]) <= minEdge) continue;
    out.push(point);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= minEdge) out.pop();
  }
  return out.length >= 3 ? out : [];
}

/**
 * 从多边形里挖掉一条道路走廊，返回走廊外的若干凸多边形。
 * 做法：用走廊的 4 条半平面依次切分；每一步保留「在某条边之外」的部分，
 * 「四条边都在内侧」的部分就是走廊本身，最后丢弃。
 */
export function subtractCapsule(polygon, segment) {
  const capsule = capsuleOfSegment(segment);
  if (!capsule) return [polygon];
  const { ux, uy, nx, ny, uMin, uMax, nMin, nMax } = capsule;
  const specs = [
    [ux, uy, uMin, 1],
    [ux, uy, uMax, -1],
    [nx, ny, nMin, 1],
    [nx, ny, nMax, -1],
  ];

  let inside = [polygon];
  const outside = [];
  for (const [px, py, pc, ps] of specs) {
    const next = [];
    for (const piece of inside) {
      const out = clipHalfPlane(piece, px, py, pc, -ps);
      const inn = clipHalfPlane(piece, px, py, pc, ps);
      const cleanOut = cleanRing(out);
      const cleanInn = cleanRing(inn);
      if (cleanOut.length && polygonAbsArea(cleanOut) > 1e-5) outside.push(cleanOut);
      if (cleanInn.length) next.push(cleanInn);
    }
    inside = next;
    if (inside.length === 0) break;
  }
  return outside;
}

/**
 * 依次挖掉一组走廊，返回剩余多边形（按面积过滤，避免碎片爆炸）。
 */
export function subtractCapsules(polygon, segments, minArea = 0.25) {
  let pieces = [polygon];
  for (const segment of segments) {
    const next = [];
    for (const piece of pieces) {
      const bbox = bboxOf(piece);
      const corners = capsuleCorners(capsuleOfSegment(segment));
      const cbox = bboxOf(corners);
      if (
        bbox.maxX < cbox.minX - 1e-7 ||
        bbox.minX > cbox.maxX + 1e-7 ||
        bbox.maxY < cbox.minY - 1e-7 ||
        bbox.minY > cbox.maxY + 1e-7
      ) {
        next.push(piece);
        continue;
      }
      next.push(...subtractCapsule(piece, segment));
    }
    pieces = next.filter((piece) => polygonAbsArea(piece) >= minArea);
    if (pieces.length === 0) break;
  }
  return pieces;
}

/**
 * 公园 / 建筑与道路走廊的总重叠面积：原面积 − 挖掉走廊后的剩余面积。
 */
export function overlapAreaWithRoads(polygon, segments) {
  const before = polygonAbsArea(polygon);
  const pieces = subtractCapsules(polygon, segments, 0.05);
  const after = pieces.reduce((sum, piece) => sum + polygonAbsArea(piece), 0);
  return Math.max(0, before - after);
}

/* ------------------------------------------------------------------ *
 * 道路空间索引
 * ------------------------------------------------------------------ */

const GRID_CELL = 100;

export function buildRoadIndex(roads) {
  const segments = [];
  for (const road of roads) {
    const halfWidth = roadHalfWidthForClass(road.class);
    for (let i = 0; i + 3 < road.path.length; i += 2) {
      const [ax, ay, bx, by] = [road.path[i], road.path[i + 1], road.path[i + 2], road.path[i + 3]];
      if (Math.hypot(bx - ax, by - ay) < 1e-6) continue;
      segments.push({ ax, ay, bx, by, halfWidth, roadClass: road.class, roadName: road.name ?? null });
    }
  }

  const grid = new Map();
  const cellKey = (cx, cy) => `${cx},${cy}`;
  segments.forEach((segment, index) => {
    const bbox = bboxOf([
      [segment.ax, segment.ay],
      [segment.bx, segment.by],
    ]);
    const minCx = Math.floor((bbox.minX - segment.halfWidth) / GRID_CELL);
    const maxCx = Math.floor((bbox.maxX + segment.halfWidth) / GRID_CELL);
    const minCy = Math.floor((bbox.minY - segment.halfWidth) / GRID_CELL);
    const maxCy = Math.floor((bbox.maxY + segment.halfWidth) / GRID_CELL);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const key = cellKey(cx, cy);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(index);
      }
    }
  });

  return { segments, grid, cellKey };
}

/** 查询与 bbox（已含半宽余量）可能相交的路段，结果按路段下标排序 */
export function queryRoadSegments(index, bbox, padding = 0) {
  const minCx = Math.floor((bbox.minX - padding) / GRID_CELL);
  const maxCx = Math.floor((bbox.maxX + padding) / GRID_CELL);
  const minCy = Math.floor((bbox.minY - padding) / GRID_CELL);
  const maxCy = Math.floor((bbox.maxY + padding) / GRID_CELL);
  const seen = new Set();
  for (let cx = minCx; cx <= maxCx; cx += 1) {
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const bucket = index.grid.get(index.cellKey(cx, cy));
      if (!bucket) continue;
      for (const segmentIndex of bucket) seen.add(segmentIndex);
    }
  }
  return [...seen].sort((a, b) => a - b).map((i) => index.segments[i]);
}

/* ------------------------------------------------------------------ *
 * 程序化建筑：在原矩形内求「避开走廊」的最大内接轴对齐矩形
 * ------------------------------------------------------------------ */

function sliceInterval(polygon, u) {
  const values = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a[0] === b[0]) {
      if (Math.abs(a[0] - u) < 1e-9) values.push(a[1], b[1]);
      continue;
    }
    if ((a[0] <= u && b[0] >= u) || (b[0] <= u && a[0] >= u)) {
      const t = (u - a[0]) / (b[0] - a[0]);
      values.push(a[1] + t * (b[1] - a[1]));
    }
  }
  if (values.length < 2) return null;
  return [Math.min(...values), Math.max(...values)];
}

function uniqueSorted(values, tolerance = 1e-6) {
  const sorted = [...values].sort((a, b) => a - b);
  const out = [];
  for (const value of sorted) {
    if (out.length === 0 || Math.abs(value - out[out.length - 1]) > tolerance) out.push(value);
  }
  return out;
}

/** ENU → 建筑局部坐标（dx 沿宽度方向，dz 沿进深方向） */
export function worldToLocal(point, record) {
  const cos = Math.cos(record.rotation);
  const sin = Math.sin(record.rotation);
  const dE = point[0] - record.x;
  const dN = point[1] + record.z;
  return [dE * cos + dN * sin, dE * sin - dN * cos];
}

/** 建筑局部坐标 → ENU */
export function localToWorld(point, record) {
  const cos = Math.cos(record.rotation);
  const sin = Math.sin(record.rotation);
  const [dx, dz] = point;
  return [record.x + dx * cos + dz * sin, -record.z + dx * sin - dz * cos];
}

/** 点是否落在多边形边界上（容差米） */
export function pointOnPolygonBoundary(point, polygon, tolerance = 1e-4) {
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (pointSegmentDistance(point[0], point[1], a[0], a[1], b[0], b[1]) <= tolerance) return true;
  }
  return false;
}

/**
 * 在凸多边形 piece 内求最大轴对齐矩形（建筑局部坐标系）。
 * 返回 { width, depth, centerLocal, area } 或 null。
 */
export function largestInscribedRectangle(piece, record) {
  const local = piece.map((point) => worldToLocal(point, record));
  const candidates = uniqueSorted(local.map((point) => point[0]));
  let best = null;

  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const u0 = candidates[i];
      const u1 = candidates[j];
      const s0 = sliceInterval(local, u0);
      const s1 = sliceInterval(local, u1);
      if (!s0 || !s1) continue;
      const v0 = Math.max(s0[0], s1[0]);
      const v1 = Math.min(s0[1], s1[1]);
      const width = u1 - u0;
      const depth = v1 - v0;
      if (width <= 0.2 || depth <= 0.2) continue;
      const area = width * depth;
      if (!best || area > best.area) {
        best = { width, depth, u0, u1, v0, v1, area };
      }
    }
  }
  if (!best) return null;

  // 四角都在 piece 内（或恰好落在裁剪边界上）才接受
  const corners = [
    [best.u0, best.v0],
    [best.u1, best.v0],
    [best.u1, best.v1],
    [best.u0, best.v1],
  ];
  for (const corner of corners) {
    if (!pointInPolygon(corner, local) && !pointOnPolygonBoundary(corner, local)) return null;
  }

  return {
    width: best.width,
    depth: best.depth,
    centerLocal: [(best.u0 + best.u1) / 2, (best.v0 + best.v1) / 2],
    area: best.area,
  };
}
