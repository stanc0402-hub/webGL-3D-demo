import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AO_GRID_SIZE,
  AO_HEADER_BYTES,
  AO_MAGIC,
  AO_VERSION,
  bakeAmbientOcclusion,
  encodeAOAsset,
} from './bake-ao.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CITY_IDS = ['zhuzhou', 'changsha'];
const CITIES_DIR = join(ROOT, 'public/assets');

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** 平坦地形 50m，便于把 AO 差异全部归因到建筑 / 公园 */
const flatHeight = () => 50;

/** 场景坐标 → 地面 AO 网格下标（与运行时纹理行序一致：row 0 = 北） */
function gridIndex(x, z) {
  const col = Math.floor((x + 2000) / 15.625);
  const row = Math.floor((z + 2000) / 15.625);
  return row * AO_GRID_SIZE + col;
}

const tower = (x, z) => ({
  x,
  z,
  width: 20,
  depth: 20,
  height: 40,
  rotation: 0,
  flags: 0,
});

describe('烘焙 AO 算法', () => {
  it('同一输入重复烘焙字节完全一致（确定性）', () => {
    const input = {
      records: [tower(0, 0)],
      heightAt: flatHeight,
      parks: [{ ring: [-100, -100, 100, -100, 100, 100, -100, 100] }],
    };
    const first = encodeAOAsset(bakeAmbientOcclusion(input));
    const second = encodeAOAsset(bakeAmbientOcclusion(input));
    expect(first.equals(second)).toBe(true);
  });

  it('建筑旁的地面比开阔地更暗，立面系数也随密集度下降', () => {
    const field = bakeAmbientOcclusion({
      records: [tower(0, 0), tower(1200, 1200)],
      heightAt: flatHeight,
    });

    const near = field.groundAO[gridIndex(25, 0)];
    const open = field.groundAO[gridIndex(1500, 1500)];
    expect(open).toBeGreaterThan(240);
    expect(near).toBeLessThan(open - 20);
    // 楼栋外圈的立面 AO 越低越暗；孤楼仍应比密楼更亮
    expect(field.buildingAO[0]).toBeLessThan(field.buildingAO[1]);
  });

  it('公园树冠产生柔和遮蔽，园外迅速恢复', () => {
    const field = bakeAmbientOcclusion({
      records: [],
      heightAt: flatHeight,
      parks: [{ ring: [-100, -100, 100, -100, 100, 100, -100, 100] }],
    });

    const inside = field.groundAO[gridIndex(0, 0)];
    const outside = field.groundAO[gridIndex(600, 0)];
    expect(outside).toBeGreaterThan(240);
    expect(inside).toBeLessThan(outside - 10);
  });

  it('编码为 AOB1：32B 头 + 逐栋 u8 + 256² u8', () => {
    const field = bakeAmbientOcclusion({
      records: [tower(0, 0)],
      heightAt: flatHeight,
    });
    const buffer = encodeAOAsset(field);
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);

    expect(buffer.length).toBe(
      AO_HEADER_BYTES + field.buildingCount + AO_GRID_SIZE * AO_GRID_SIZE,
    );
    expect(view.getUint32(0, true)).toBe(AO_MAGIC);
    expect(view.getUint16(4, true)).toBe(AO_VERSION);
    expect(view.getUint16(6, true)).toBe(AO_GRID_SIZE);
    expect(view.getFloat32(8, true)).toBe(-2000);
    expect(view.getFloat32(12, true)).toBe(-2000);
    expect(view.getFloat32(16, true)).toBeCloseTo(15.625, 6);
    expect(view.getUint32(20, true)).toBe(field.buildingCount);
    expect(view.getUint32(24, true)).toBe(AO_HEADER_BYTES);
    expect(view.getUint32(28, true)).toBe(AO_HEADER_BYTES + field.buildingCount);
  });
});

describe('提交的 ao.bin 与 manifest 一致', () => {
  for (const city of CITY_IDS) {
    it(`${city}：体积 / sha256 / 立面条数与 manifest 对齐`, () => {
      const dir = join(CITIES_DIR, city);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      const meta = manifest.assets.find((asset) => asset.kind === 'ao');
      expect(meta).toBeDefined();
      expect(meta.path).toBe('ao.bin');
      expect(meta.gridSize).toBe(AO_GRID_SIZE);

      const buffer = readFileSync(join(dir, meta.path));
      expect(buffer.length).toBe(meta.bytes);
      expect(sha256(buffer)).toBe(meta.sha256);

      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      expect(view.getUint32(0, true)).toBe(AO_MAGIC);
      expect(view.getUint16(4, true)).toBe(AO_VERSION);
      expect(view.getUint16(6, true)).toBe(AO_GRID_SIZE);

      const buildings = manifest.assets.find((asset) => asset.kind === 'buildings');
      expect(view.getUint32(20, true)).toBe(buildings.count);
      expect(meta.count).toBe(buildings.count);
      expect(buffer.length).toBe(AO_HEADER_BYTES + buildings.count + AO_GRID_SIZE * AO_GRID_SIZE);
      // totals 必须含 ao.bin
      expect(manifest.totals.bytes).toBe(
        manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0),
      );
    });

    it(`${city}：地面 AO 有明确明暗差，不是一张纯色`, () => {
      const dir = join(CITIES_DIR, city);
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      const meta = manifest.assets.find((asset) => asset.kind === 'ao');
      const buffer = readFileSync(join(dir, 'ao.bin'));
      const ground = new Uint8Array(
        buffer.buffer,
        buffer.byteOffset + AO_HEADER_BYTES + meta.count,
        AO_GRID_SIZE * AO_GRID_SIZE,
      );
      let min = 255;
      let max = 0;
      for (const value of ground) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
      expect(max - min).toBeGreaterThan(20);
    });
  }
});
