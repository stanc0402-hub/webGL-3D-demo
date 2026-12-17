import { describe, expect, it } from 'vitest';
import type { OsmBuildingRange } from './footprints';
import { buildTileBlocks, packTileBlocks } from './buildingLodMesh';

function entry(
  buildingId: number,
  slot: number,
  vertexStart: number,
  vertexCount: number,
  indexStart: number,
  indexCount: number,
): OsmBuildingRange & { slot: number } {
  return { buildingId, slot, vertexStart, vertexCount, indexStart, indexCount };
}

describe('建筑 LOD 瓦片索引块', () => {
  it('同瓦片索引零拷贝聚合，逐栋区间保持连续', () => {
    const entries = [
      entry(0, 0, 0, 20, 0, 30),
      entry(1, 0, 20, 20, 30, 30),
      entry(2, 5, 40, 20, 60, 30),
    ];
    const indices = new Uint32Array(90).map((_, index) => index);
    const ids = new Uint32Array(30).map((_, index) => Math.floor(index / 10));

    const blocks = buildTileBlocks(entries, indices, ids, 64);
    expect(blocks[0]).toMatchObject({
      slot: 0,
      vertexStart: 0,
      vertexCount: 40,
      indexStart: 0,
      indexCount: 60,
    });
    expect(blocks[0]?.indices).toHaveLength(60);
    expect(blocks[0]?.triangleBuildingIds).toHaveLength(20);
    expect(blocks[5]).toMatchObject({ vertexStart: 40, indexStart: 60, indexCount: 30 });
    expect(blocks[1]).toBeNull();
  });

  it('压紧活跃瓦片：索引与三角形映射同步，字节数按 4B/索引统计', () => {
    const entries = [
      entry(0, 0, 0, 20, 0, 30),
      entry(1, 5, 20, 20, 30, 30),
    ];
    const indices = new Uint32Array(60).map((_, index) => index);
    const ids = new Uint32Array(20).map((_, index) => (index < 10 ? 0 : 1));
    const blocks = buildTileBlocks(entries, indices, ids, 64);

    const targetIndices = new Uint32Array(90);
    const targetIds = new Uint32Array(30);
    const packed = packTileBlocks(blocks, [5, 0], targetIndices, targetIds);
    expect(packed).toEqual({ bytes: 240, triangles: 20, tiles: 2 });
    expect(Array.from(targetIndices.slice(0, 6))).toEqual([30, 31, 32, 33, 34, 35]);
    expect(Array.from(targetIds.slice(0, 12))).toEqual([
      1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0,
    ]);
  });

  it('活跃瓦片少于总数时 drawRange 覆盖量随之下降', () => {
    const entries = [entry(0, 0, 0, 20, 0, 30), entry(1, 5, 20, 20, 30, 30)];
    const indices = new Uint32Array(60);
    const ids = new Uint32Array(20);
    const blocks = buildTileBlocks(entries, indices, ids, 64);
    const targetIndices = new Uint32Array(60);
    const targetIds = new Uint32Array(20);
    expect(packTileBlocks(blocks, [], targetIndices, targetIds)).toEqual({
      bytes: 0,
      triangles: 0,
      tiles: 0,
    });
    expect(packTileBlocks(blocks, [0], targetIndices, targetIds)).toEqual({
      bytes: 120,
      triangles: 10,
      tiles: 1,
    });
  });

  it('顶点区间不连续时直接报错（防止 alpha 写到别的瓦片）', () => {
    const entries = [entry(0, 0, 0, 20, 0, 30), entry(1, 0, 40, 20, 30, 30)];
    const blocks = () => buildTileBlocks(entries, new Uint32Array(60), new Uint32Array(20), 64);
    expect(blocks).toThrow(/顶点区间不连续/);
  });
});
