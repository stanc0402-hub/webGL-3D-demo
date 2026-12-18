#!/usr/bin/env node
/**
 * 株洲湘江水面派生脚本（可复现）。
 *
 * 背景：数据根 `m0-4km/osm/water_areas.geojson` 里只有神农湖、蓄水池、玉兰花溪，
 * 湘江仅有 `waterways.geojson` 中心线，没有闭合水面。这里按中心线双向缓冲出
 * 约 280–340m 江面，按 4km 沙盘边界裁切，写入 water.json，并同步 manifest 的水面
 * 文件大小 / sha256 / count / totals.bytes。
 *
 * 说明：这是派生几何，不是实测岸线；若未来数据根补了真实湘江闭合面，脚本检测到
 * `water.areas` 中已有名为“湘江”的面后会跳过派生。
 *
 * 用法：node scripts/derive-zhuzhou-river.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WATER_PATH = join(ROOT, 'public/assets/zhuzhou/water.json');
const MANIFEST_PATH = join(ROOT, 'public/assets/zhuzhou/manifest.json');
const RIVER_NAME = '湘江';
const DERIVED_SOURCE = 'derived-xiangjiang-centerline';
const HALF_EXTENT = 2000;
const WIDTH_MIN = 280;
const WIDTH_MAX = 340;
const EXTENSION = 500;
const MITER_LIMIT = 2.2;

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const round1 = (value) => Math.round(value * 10) / 10;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function pointsOf(path) {
  const points = [];
  for (let i = 0; i + 1 < path.length; i += 2) {
    points.push({ x: path[i], y: path[i + 1] });
  }
  return points;
}

function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i += 1) {
    sum += ring[i].x * ring[i + 1].y - ring[i + 1].x * ring[i].y;
  }
  return sum / 2;
}

function ringArea(ring) {
  return Math.abs(signedArea(ring));
}

function distance(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** 两端沿切线各延长 500m，保证缓冲端帽落在 4km 框外，裁切后边界处是完整江宽。 */
function extendEnds(points, extension) {
  if (points.length < 2) return points;
  const first = points[0];
  const second = points[1];
  const last = points[points.length - 1];
  const prev = points[points.length - 2];
  const d0 = { x: second.x - first.x, y: second.y - first.y };
  const d1 = { x: last.x - prev.x, y: last.y - prev.y };
  const l0 = Math.hypot(d0.x, d0.y) || 1;
  const l1 = Math.hypot(d1.x, d1.y) || 1;
  return [
    { x: first.x - (d0.x / l0) * extension, y: first.y - (d0.y / l0) * extension },
    ...points,
    { x: last.x + (d1.x / l1) * extension, y: last.y + (d1.y / l1) * extension },
  ];
}

function offsetPairs(points) {
  const lengths = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i += 1) {
    const length = distance(points[i], points[i + 1]);
    lengths.push(length);
    total += length;
  }

  const tAt = [0];
  let walked = 0;
  for (const length of lengths) {
    walked += length;
    tAt.push(walked / total);
  }

  const dirs = [];
  for (let i = 0; i + 1 < points.length; i += 1) {
    const length = lengths[i] || 1;
    dirs.push({
      x: (points[i + 1].x - points[i].x) / length,
      y: (points[i + 1].y - points[i].y) / length,
    });
  }

  const normal = (dir) => ({ x: -dir.y, y: dir.x });
  const widthAt = (t) => WIDTH_MIN + (WIDTH_MAX - WIDTH_MIN) * Math.sin(Math.PI * t);
  const left = [];
  const right = [];

  for (let i = 0; i < points.length; i += 1) {
    let n;
    if (i === 0) {
      n = normal(dirs[0]);
    } else if (i === points.length - 1) {
      n = normal(dirs[dirs.length - 1]);
    } else {
      const a = normal(dirs[i - 1]);
      const b = normal(dirs[i]);
      const sx = a.x + b.x;
      const sy = a.y + b.y;
      const length = Math.hypot(sx, sy) || 1;
      n = { x: sx / length, y: sy / length };
    }

    // 斜接限制，避免急弯处外扩过远
    let scale = 1;
    if (i > 0 && i < points.length - 1) {
      const a = normal(dirs[i - 1]);
      const dot = n.x * a.x + n.y * a.y;
      scale = Math.min(MITER_LIMIT, 1 / Math.max(0.45, dot));
    }

    const halfWidth = widthAt(tAt[i]) / 2;
    left.push({
      x: points[i].x + n.x * halfWidth * scale,
      y: points[i].y + n.y * halfWidth * scale,
    });
    right.push({
      x: points[i].x - n.x * halfWidth * scale,
      y: points[i].y - n.y * halfWidth * scale,
    });
  }

  return [...left, ...right.reverse()];
}

function clipRing(ring) {
  const edges = [
    {
      inside: (p) => p.x >= -HALF_EXTENT,
      intersect: (a, b) => intersectX(a, b, -HALF_EXTENT),
    },
    {
      inside: (p) => p.x <= HALF_EXTENT,
      intersect: (a, b) => intersectX(a, b, HALF_EXTENT),
    },
    {
      inside: (p) => p.y >= -HALF_EXTENT,
      intersect: (a, b) => intersectY(a, b, -HALF_EXTENT),
    },
    {
      inside: (p) => p.y <= HALF_EXTENT,
      intersect: (a, b) => intersectY(a, b, HALF_EXTENT),
    },
  ];

  let output = ring;
  for (const edge of edges) {
    const input = output;
    output = [];
    if (input.length === 0) break;
    let previous = input[input.length - 1];
    for (const point of input) {
      const pointInside = edge.inside(point);
      const previousInside = edge.inside(previous);
      if (pointInside) {
        if (!previousInside) output.push(edge.intersect(previous, point));
        output.push(point);
      } else if (previousInside) {
        output.push(edge.intersect(previous, point));
      }
      previous = point;
    }
  }
  return output;
}

function intersectX(a, b, x) {
  const t = (x - a.x) / (b.x - a.x || 1);
  return { x, y: a.y + (b.y - a.y) * t };
}

function intersectY(a, b, y) {
  const t = (y - a.y) / (b.y - a.y || 1);
  return { x: a.x + (b.x - a.x) * t, y };
}

function buildRiverRing(centerline) {
  const ring = clipRing(offsetPairs(extendEnds(centerline, EXTENSION)));
  if (ring.length < 3) throw new Error('湘江缓冲失败：裁切后顶点不足');

  // 去掉连续重复点，并闭合
  const cleaned = [];
  for (const point of ring) {
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) > 1e-6) cleaned.push(point);
  }
  if (cleaned.length < 3) throw new Error('湘江缓冲失败：有效顶点不足');

  if (signedArea(cleaned) < 0) cleaned.reverse();
  if (Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) > 1e-6) {
    cleaned.push({ ...cleaned[0] });
  }

  const out = [];
  for (const point of cleaned) {
    out.push(clamp(round1(point.x), -HALF_EXTENT, HALF_EXTENT));
    out.push(clamp(round1(point.y), -HALF_EXTENT, HALF_EXTENT));
  }
  return out;
}

function main() {
  const water = readJson(WATER_PATH);
  const manifest = readJson(MANIFEST_PATH);

  const before = water.areas.filter((area) => area.source !== DERIVED_SOURCE);
  const hasRealRiver = before.some((area) => area.name === RIVER_NAME);

  let note;
  if (hasRealRiver) {
    water.areas = before;
    note = '检测到真实湘江水面，跳过派生';
  } else {
    const line = water.lines.find((item) => item.name === RIVER_NAME && item.type === 'river');
    if (!line) throw new Error('water.json 中找不到名为“湘江”的 river 中心线');
    const centerline = pointsOf(line.path);
    if (centerline.length < 2) throw new Error('湘江中心线顶点不足');

    const ring = buildRiverRing(centerline);
    const derived = {
      name: null,
      type: 'river',
      source: DERIVED_SOURCE,
      ring,
    };
    water.areas = [derived, ...before];

    const area = ringArea(pointsOf(ring));
    note = `湘江水面派生：${ring.length / 2} 点，宽 ${WIDTH_MIN}–${WIDTH_MAX}m，面积 ${Math.round(area)}m²`;
  }

  const waterBuffer = Buffer.from(`${JSON.stringify(water)}\n`);
  const waterAsset = manifest.assets?.find((item) => item.kind === 'water');
  if (!waterAsset) throw new Error('manifest.assets 中找不到 water 条目');

  const oldBytes = waterAsset.bytes;
  waterAsset.bytes = waterBuffer.length;
  waterAsset.sha256 = createHash('sha256').update(waterBuffer).digest('hex');
  waterAsset.count = water.areas.length + water.lines.length;
  if (manifest.totals) manifest.totals.bytes += waterBuffer.length - oldBytes;

  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest)}\n`);
  writeFileSync(WATER_PATH, waterBuffer);
  writeFileSync(MANIFEST_PATH, manifestBuffer);

  console.log(`${note}`);
  console.log(`water.json ${waterBuffer.length}B / ${waterAsset.sha256}`);
  console.log(`manifest.json ${manifestBuffer.length}B / water count ${waterAsset.count}`);
}

main();
