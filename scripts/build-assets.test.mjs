import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAssets, createEnuProjector, tileMasterGrid } from './build-assets.mjs';
import { LocalEnuFrame } from '../src/geo/enu.ts';

/** 共享目录里的 4km 真实数据；不存在时跳过依赖数据的用例（例如在没有数据的机器上跑单测） */
const SOURCE_DIR =
  process.env.M0_DATA_DIR ??
  '/trae/shared/agv2_b1f7a563d9a1f3a2d40480e3d362e380c4c9d951/m0-4km';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

describe('DEM 主网格切瓦片', () => {
  const values = new Float32Array(257 * 257);
  for (let row = 0; row < 257; row += 1) {
    for (let col = 0; col < 257; col += 1) {
      values[row * 257 + col] = 10 + col * 0.1 + row * 0.05;
    }
  }

  it('切出 8×8 共 64 块，近档 33²、远档 17²', () => {
    const { near, far } = tileMasterGrid(values);
    expect(near).toHaveLength(64);
    expect(far).toHaveLength(64);
    expect(new Set(near.map((tile) => tile.gridSize))).toEqual(new Set([33]));
    expect(new Set(far.map((tile) => tile.gridSize))).toEqual(new Set([17]));

    // 西北角瓦片原点在 (-2000, +2000)，第一步与主网格一致
    expect(near[0].originEast).toBe(-2000);
    expect(near[0].originNorth).toBe(2000);
    expect(near[0].spacing).toBe(15.625);
    expect(far[0].spacing).toBe(31.25);
    expect(near[0].heights[0]).toBe(Math.round(values[0] * 10));
  });

  it('相邻瓦片共享边完全一致，远档是近档隔点采样', () => {
    const { near, far } = tileMasterGrid(values);
    const tile00 = near[0];
    const tile01 = near[1]; // 同一行、右侧相邻

    for (let row = 0; row < 33; row += 1) {
      expect(tile00.heights[row * 33 + 32]).toBe(tile01.heights[row * 33]);
    }

    for (let row = 0; row < 17; row += 1) {
      for (let col = 0; col < 17; col += 1) {
        expect(far[0].heights[row * 17 + col]).toBe(tile00.heights[row * 2 * 33 + col * 2]);
      }
    }
  });
});

describe('脚本 ENU 与运行时 ENU 一致', () => {
  it('同一经纬度投影误差小于 1e-6 m', () => {
    const project = createEnuProjector();
    const frame = new LocalEnuFrame();

    const samples = [
      [113.1284767, 27.8213698],
      [113.107834, 27.803639],
      [113.149126, 27.839098],
      [113.2, 27.9],
    ];

    for (const [lon, lat] of samples) {
      const script = project(lon, lat);
      const runtime = frame.toEnu({ lon, lat });
      expect(Math.abs(script.east - runtime.east)).toBeLessThan(1e-6);
      expect(Math.abs(script.north - runtime.north)).toBeLessThan(1e-6);
    }
  });
});

describe.skipIf(!existsSync(SOURCE_DIR))('资产构建确定性（真实数据）', () => {
  it('同样输入构建两次，输出字节完全一致且与 manifest 校验值匹配', () => {
    const first = mkdtempSync(join(tmpdir(), 'm0-assets-a-'));
    const second = mkdtempSync(join(tmpdir(), 'm0-assets-b-'));

    try {
      const resultA = buildAssets({ srcDir: SOURCE_DIR, outDir: first });
      const resultB = buildAssets({ srcDir: SOURCE_DIR, outDir: second });

      expect(resultB.manifest).toEqual(resultA.manifest);
      expect(readFileSync(join(first, 'manifest.json')).equals(readFileSync(join(second, 'manifest.json')))).toBe(true);

      for (const asset of resultA.manifest.assets) {
        const buffer = readFileSync(join(first, asset.path));
        expect(buffer.length).toBe(asset.bytes);
        expect(sha256(buffer)).toBe(asset.sha256);
      }

      // 总包预算：2MB
      expect(resultA.manifest.totals.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
      // 建筑条数与 32B 定长记录一致
      const buildingMeta = resultA.manifest.assets.find((asset) => asset.kind === 'buildings');
      expect(buildingMeta.bytes).toBe(buildingMeta.count * 32);
      expect(buildingMeta.count).toBe(1800);
      // OSM 锚点 footprint 数量与源数据一致
      const footprintMeta = resultA.manifest.assets.find((asset) => asset.kind === 'footprints');
      expect(footprintMeta.count).toBe(100);
      expect(footprintMeta.bytes).toBeGreaterThan(0);
      // 64 块近档 + 64 块远档
      expect(resultA.manifest.terrain.tiles.filter((tile) => tile.level === 'near')).toHaveLength(64);
      expect(resultA.manifest.terrain.tiles.filter((tile) => tile.level === 'far')).toHaveLength(64);
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
    }
  }, 120_000);
});
