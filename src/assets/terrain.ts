import { DEM_SCALE, type DemLevel, type DemTile } from './schema';

/** 带行列号的 DEM 瓦片 */
export interface TerrainTile extends DemTile {
  id: string;
  row: number;
  col: number;
}

/**
 * 把 8×8 块 17×17（或 33×33）瓦片拼成一张连续高程网格。
 * 相邻瓦片共享边界节点，拼合时后写入的值会覆盖，但两者必须一致（构建脚本保证）。
 */
export class TerrainField {
  readonly level: DemLevel;
  readonly tilesPerSide: number;
  readonly nodesPerSide: number;
  readonly spacing: number;
  readonly originEast: number;
  readonly originNorth: number;
  readonly heights: Float32Array;
  readonly minHeight: number;
  readonly maxHeight: number;
  readonly tiles: readonly TerrainTile[];

  constructor(tiles: readonly TerrainTile[]) {
    if (tiles.length === 0) throw new Error('TerrainField: 没有瓦片');

    const tilesPerSide = Math.round(Math.sqrt(tiles.length));
    if (tilesPerSide * tilesPerSide !== tiles.length) {
      throw new Error(`TerrainField: 瓦片数 ${tiles.length} 不是完全平方数`);
    }

    const level = tiles[0].level;
    const gridSize = tiles[0].gridSize;
    const nodes = tilesPerSide * (gridSize - 1) + 1;
    const spacing = tiles[0].spacing;
    const originEast = Math.min(...tiles.map((tile) => tile.originEast));
    const originNorth = Math.max(...tiles.map((tile) => tile.originNorth));

    const heights = new Float32Array(nodes * nodes);
    let minHeight = Number.POSITIVE_INFINITY;
    let maxHeight = Number.NEGATIVE_INFINITY;

    for (const tile of tiles) {
      if (tile.level !== level) throw new Error('TerrainField: 混合了不同 level 的瓦片');
      if (tile.gridSize !== gridSize) throw new Error('TerrainField: 瓦片 gridSize 不一致');
      const rowBase = tile.row * (gridSize - 1);
      const colBase = tile.col * (gridSize - 1);

      for (let r = 0; r < gridSize; r += 1) {
        for (let c = 0; c < gridSize; c += 1) {
          const value = tile.heights[r * gridSize + c] / DEM_SCALE;
          heights[(rowBase + r) * nodes + colBase + c] = value;
          if (value < minHeight) minHeight = value;
          if (value > maxHeight) maxHeight = value;
        }
      }
    }

    this.level = level;
    this.tilesPerSide = tilesPerSide;
    this.nodesPerSide = nodes;
    this.spacing = spacing;
    this.originEast = originEast;
    this.originNorth = originNorth;
    this.heights = heights;
    this.minHeight = minHeight;
    this.maxHeight = maxHeight;
    this.tiles = tiles;
  }

  /** 双线性插值高程（米）；超出范围时夹到边缘 */
  heightAt(east: number, north: number): number {
    const maxIndex = this.nodesPerSide - 1;
    const fx = Math.min(maxIndex, Math.max(0, (east - this.originEast) / this.spacing));
    const fy = Math.min(maxIndex, Math.max(0, (this.originNorth - north) / this.spacing));

    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(maxIndex, x0 + 1);
    const y1 = Math.min(maxIndex, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;

    const h00 = this.heights[y0 * this.nodesPerSide + x0];
    const h10 = this.heights[y0 * this.nodesPerSide + x1];
    const h01 = this.heights[y1 * this.nodesPerSide + x0];
    const h11 = this.heights[y1 * this.nodesPerSide + x1];

    return (
      h00 * (1 - tx) * (1 - ty) + h10 * tx * (1 - ty) + h01 * (1 - tx) * ty + h11 * tx * ty
    );
  }

  /** 生成三角网格数据：x=东, y=高程, z=南 */
  buildGeometryData(): { positions: Float32Array; indices: Uint32Array } {
    const nodes = this.nodesPerSide;
    const positions = new Float32Array(nodes * nodes * 3);

    for (let row = 0; row < nodes; row += 1) {
      for (let col = 0; col < nodes; col += 1) {
        const index = row * nodes + col;
        positions[index * 3] = this.originEast + col * this.spacing;
        positions[index * 3 + 1] = this.heights[index];
        positions[index * 3 + 2] = -(this.originNorth - row * this.spacing);
      }
    }

    const cells = (nodes - 1) * (nodes - 1);
    const indices = new Uint32Array(cells * 6);
    let cursor = 0;
    for (let row = 0; row < nodes - 1; row += 1) {
      for (let col = 0; col < nodes - 1; col += 1) {
        const a = row * nodes + col;
        const b = a + 1;
        const c = a + nodes;
        const d = c + 1;
        indices[cursor] = a;
        indices[cursor + 1] = c;
        indices[cursor + 2] = b;
        indices[cursor + 3] = b;
        indices[cursor + 4] = c;
        indices[cursor + 5] = d;
        cursor += 6;
      }
    }

    return { positions, indices };
  }
}
