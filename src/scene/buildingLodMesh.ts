import type { OsmBuildingRange } from './footprints';

/**
 * 建筑 LOD 的 500m 瓦片索引块（纯数组逻辑，可直接单测）。
 *
 * 近 / 远两套合并几何都按瓦片排序生成，因此同一瓦片的顶点区间、索引区间连续。
 * 切档时只把「参与绘制的瓦片」的索引块顺序拷进一个动态索引缓冲，
 * 用 drawRange 控制绘制量：不参与绘制的瓦片不产生三角形、也不占 draw call。
 * 这样既不会按瓦片拆出一堆 mesh（draw call 爆炸），也不会让被隐藏的几何
 * 继续占满三角形计数。
 */

export interface BuildingRangeWithSlot extends OsmBuildingRange {
  /** 500m 瓦片槽位（row * 8 + col） */
  slot: number;
}

export interface LodTileBlock {
  slot: number;
  /** 顶点区间（同瓦片连续，用于逐顶点 alpha 批量写入） */
  vertexStart: number;
  vertexCount: number;
  indexStart: number;
  indexCount: number;
  /** 指向全量索引数组的视图（同瓦片连续时零拷贝） */
  indices: Uint32Array;
  /** 与 indices 对齐的三角形 → buildingId 映射（拾取用） */
  triangleBuildingIds: Uint32Array;
}

function concatSlices(
  source: Uint32Array,
  ranges: readonly { start: number; count: number }[],
): Uint32Array {
  let total = 0;
  for (const range of ranges) total += range.count;
  const out = new Uint32Array(total);
  let cursor = 0;
  for (const range of ranges) {
    out.set(source.subarray(range.start, range.start + range.count), cursor);
    cursor += range.count;
  }
  return out;
}

/**
 * 把逐栋区间按瓦片聚合成索引块。`entries` 必须先按 slot 升序排列
 * （`sortBuildingRecordIds` 保证了这一点）。
 */
export function buildTileBlocks(
  entries: readonly BuildingRangeWithSlot[],
  allIndices: Uint32Array,
  triangleBuildingIds: Uint32Array,
  slotCount = 64,
): (LodTileBlock | null)[] {
  const blocks = new Array<LodTileBlock | null>(slotCount).fill(null);
  let cursor = 0;
  while (cursor < entries.length) {
    const slot = entries[cursor].slot;
    let end = cursor;
    while (end < entries.length && entries[end].slot === slot) end += 1;
    const group = entries.slice(cursor, end);
    cursor = end;

    const vertexStart = Math.min(...group.map((entry) => entry.vertexStart));
    const vertexEnd = Math.max(
      ...group.map((entry) => entry.vertexStart + entry.vertexCount),
    );
    const indexStart = Math.min(...group.map((entry) => entry.indexStart));
    const indexEnd = Math.max(...group.map((entry) => entry.indexStart + entry.indexCount));

    // 同瓦片连续时用 subarray 零拷贝；数据异常导致不连续时退化成拼接
    const contiguousVertices = group.every(
      (entry, index) =>
        index === 0 || entry.vertexStart === group[index - 1].vertexStart + group[index - 1].vertexCount,
    );
    const contiguousIndices = group.every(
      (entry, index) =>
        index === 0 || entry.indexStart === group[index - 1].indexStart + group[index - 1].indexCount,
    );

    blocks[slot] = {
      slot,
      vertexStart,
      vertexCount: vertexEnd - vertexStart,
      indexStart,
      indexCount: indexEnd - indexStart,
      indices: contiguousIndices
        ? allIndices.subarray(indexStart, indexEnd)
        : concatSlices(
            allIndices,
            group.map((entry) => ({ start: entry.indexStart, count: entry.indexCount })),
          ),
      triangleBuildingIds: contiguousIndices
        ? triangleBuildingIds.subarray(indexStart / 3, indexEnd / 3)
        : concatSlices(
            triangleBuildingIds,
            group.map((entry) => ({
              start: entry.indexStart / 3,
              count: entry.indexCount / 3,
            })),
          ),
    };
    // 顶点区间不连续时 alpha 会写到别的瓦片，直接暴露为错误（构建顺序必须按瓦片排好）
    if (!contiguousVertices) {
      throw new Error(`瓦片 ${slot} 的顶点区间不连续，建筑几何没有按瓦片排序`);
    }
  }
  return blocks;
}

export interface PackResult {
  /** 实际写入的索引字节 */
  bytes: number;
  triangles: number;
  /** 实际写入的瓦片数 */
  tiles: number;
}

/**
 * 把活跃瓦片的索引块压紧到动态索引缓冲，并同步三角形 → buildingId 映射。
 * 返回实际写入字节数（用于每帧 ≤1.5MB 预算核对）。
 */
export function packTileBlocks(
  blocks: readonly (LodTileBlock | null)[],
  activeSlots: readonly number[],
  targetIndices: Uint32Array,
  targetTriangleIds: Uint32Array,
): PackResult {
  let cursor = 0;
  let tiles = 0;
  for (const slot of activeSlots) {
    const block = blocks[slot];
    if (!block || block.indexCount === 0) continue;
    if (cursor + block.indices.length > targetIndices.length) break;
    targetIndices.set(block.indices, cursor);
    targetTriangleIds.set(block.triangleBuildingIds, cursor / 3);
    cursor += block.indices.length;
    tiles += 1;
  }
  return { bytes: cursor * 4, triangles: cursor / 3, tiles };
}
