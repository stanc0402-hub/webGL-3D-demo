import { describe, expect, it } from 'vitest';
import { DEM_SCALE, type DemLevel } from './schema';
import { TerrainField, type TerrainTile } from './terrain';

const TILE_SIZE = 500;
const GRID = 17; // 远档
const SPACING = 31.25;

/** 线性高程函数：h = 100 + east*0.01 + north*0.02（保持为正，避免 uint16 量化溢出），便于断言插值 */
const expectedHeight = (east: number, north: number) => 100 + east * 0.01 + north * 0.02;

function makeTiles(level: DemLevel = 'far', nodes = GRID, spacing = SPACING): TerrainTile[] {
  const tiles: TerrainTile[] = [];
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 2; col += 1) {
      const originEast = -TILE_SIZE + col * TILE_SIZE;
      const originNorth = TILE_SIZE - row * TILE_SIZE;
      const heights = new Uint16Array(nodes * nodes);

      for (let r = 0; r < nodes; r += 1) {
        for (let c = 0; c < nodes; c += 1) {
          const east = originEast + c * spacing;
          const north = originNorth - r * spacing;
          heights[r * nodes + c] = Math.round(expectedHeight(east, north) * DEM_SCALE);
        }
      }

      tiles.push({
        id: `t_${row}_${col}`,
        level,
        row,
        col,
        gridSize: nodes,
        spacing,
        originEast,
        originNorth,
        heights,
        minHeight: 0,
        maxHeight: 0,
        byteLength: 32 + heights.length * 2,
      });
    }
  }
  return tiles;
}

describe('TerrainField 拼块与采样', () => {
  it('4 块 17×17 拼成 33×33 连续网格，边界不重复不丢点', () => {
    const field = new TerrainField(makeTiles());
    expect(field.tilesPerSide).toBe(2);
    expect(field.nodesPerSide).toBe(33);
    expect(field.spacing).toBe(SPACING);
    expect(field.originEast).toBe(-TILE_SIZE);
    expect(field.originNorth).toBe(TILE_SIZE);
    expect(field.heights.length).toBe(33 * 33);
  });

  it('相邻瓦片共享边采样一致（拼块后无裂缝）', () => {
    const field = new TerrainField(makeTiles());
    const nodes = field.nodesPerSide;
    const seam = 16; // 第 0/1 块之间的共享行、列

    for (let i = 0; i < nodes; i += 1) {
      // 横向接缝：第 16 列，值应等于解析高程
      const eastAtSeam = field.originEast + seam * SPACING;
      const northAtRow = field.originNorth - i * SPACING;
      expect(field.heights[i * nodes + seam]).toBeCloseTo(
        Math.round(expectedHeight(eastAtSeam, northAtRow) * DEM_SCALE) / DEM_SCALE,
        3,
      );

      // 纵向接缝：第 16 行
      const eastAtCol = field.originEast + i * SPACING;
      const northAtSeam = field.originNorth - seam * SPACING;
      expect(field.heights[seam * nodes + i]).toBeCloseTo(
        Math.round(expectedHeight(eastAtCol, northAtSeam) * DEM_SCALE) / DEM_SCALE,
        3,
      );
    }

    // 共享节点只应有一份，且与两侧瓦片单独取值一致
    const lastColOfFirstTile = field.tiles[0].heights[5 * GRID + GRID - 1] / DEM_SCALE;
    const firstColOfSecondTile = field.tiles[1].heights[5 * GRID] / DEM_SCALE;
    expect(lastColOfFirstTile).toBe(firstColOfSecondTile);
    expect(field.heights[5 * nodes + seam]).toBeCloseTo(firstColOfSecondTile, 3);
  });

  it('heightAt 双线性插值命中节点与中点，越界夹到边缘', () => {
    const field = new TerrainField(makeTiles());
    // 高程量化到 0.1m，允许 0.06m 误差
    const near = (actual: number, expected: number) => {
      expect(Math.abs(actual - expected)).toBeLessThan(0.06);
    };

    const node = { east: -TILE_SIZE + 5 * SPACING, north: TILE_SIZE - 3 * SPACING };
    near(field.heightAt(node.east, node.north), expectedHeight(node.east, node.north));

    const midEast = -TILE_SIZE + 5.5 * SPACING;
    const midNorth = TILE_SIZE - 3 * SPACING;
    near(field.heightAt(midEast, midNorth), expectedHeight(midEast, midNorth));

    near(field.heightAt(-99999, 99999), expectedHeight(-TILE_SIZE, TILE_SIZE));
  });

  it('三角网格顶点数与索引数符合 (n-1)²×2 三角形', () => {
    const field = new TerrainField(makeTiles());
    const { positions, indices } = field.buildGeometryData();
    expect(positions.length).toBe(33 * 33 * 3);
    expect(indices.length).toBe(32 * 32 * 6);
    // z 轴朝南：北边缘 z 为负
    expect(positions[2]).toBeLessThan(0);
  });

  it('混合不同 level 的瓦片会报错', () => {
    const tiles = makeTiles();
    tiles[0] = { ...tiles[0], level: 'near' };
    expect(() => new TerrainField(tiles)).toThrow(/level/);
  });
});
