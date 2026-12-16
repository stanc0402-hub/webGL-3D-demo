import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEM_SCALE, type DemLevel } from '../assets/schema';
import { TerrainField, type TerrainTile } from '../assets/terrain';
import { createTerrainLodMesh } from './terrainLodMesh';

const TILE_SIZE = 500;
const NEAR_GRID = 33;
const NEAR_SPACING = 15.625;
const FAR_GRID = 17;
const FAR_SPACING = 31.25;

const expectedHeight = (east: number, north: number) => 100 + east * 0.01 + north * 0.02;

function makeField(level: DemLevel, nodes: number, spacing: number): TerrainField {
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
        id: `t_${level}_${row}_${col}`,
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
  return new TerrainField(tiles);
}

function buildMesh() {
  const material = new THREE.MeshBasicMaterial();
  const mesh = createTerrainLodMesh(
    makeField('near', NEAR_GRID, NEAR_SPACING),
    makeField('far', FAR_GRID, FAR_SPACING),
    material,
  );
  const near = mesh.group.getObjectByName('terrain-near') as THREE.Mesh;
  const far = mesh.group.getObjectByName('terrain-far') as THREE.Mesh;
  return { mesh, near, far, material };
}

describe('地形 LOD 切档不重建几何', () => {
  it('近 / 远两套几何在创建时就都建好，切档只改索引与可见性', () => {
    const { mesh, near, far, material } = buildMesh();

    const nearGeometry = near.geometry;
    const farGeometry = far.geometry;
    const nearPosition = nearGeometry.getAttribute('position');
    const nearPositionArray = nearPosition.array;
    const farPosition = farGeometry.getAttribute('position');
    const nearIndex = nearGeometry.getIndex();
    const farIndex = farGeometry.getIndex();

    // 两套几何顶点都在：近档 4 块 × 33²、远档 4 块 × 17²
    expect(nearPosition.count).toBe(4 * NEAR_GRID * NEAR_GRID);
    expect(farPosition.count).toBe(4 * FAR_GRID * FAR_GRID);

    // 近档调度一轮
    mesh.update(new THREE.Vector3(0, 120, 0));

    // low 档：强制远档
    mesh.forceLevel('far');
    const forced = mesh.update(new THREE.Vector3(0, 120, 0));
    expect(forced.activeNear).toBe(0);
    expect(forced.activeFar).toBe(4);
    expect(near.visible).toBe(false);
    expect(far.visible).toBe(true);

    // 切档没有任何几何重建：对象、属性、底层数组引用全部不变
    expect(near.geometry).toBe(nearGeometry);
    expect(far.geometry).toBe(farGeometry);
    expect(nearGeometry.getAttribute('position')).toBe(nearPosition);
    expect(nearPosition.array).toBe(nearPositionArray);
    expect(farGeometry.getAttribute('position')).toBe(farPosition);
    expect(nearGeometry.getIndex()).toBe(nearIndex);
    expect(farGeometry.getIndex()).toBe(farIndex);

    // 切回 high：仍然复用同一批几何，只是重新写索引
    mesh.forceLevel(null);
    const restored = mesh.update(new THREE.Vector3(0, 120, 0));
    expect(restored.activeNear + restored.activeFar).toBe(4);
    expect(near.geometry).toBe(nearGeometry);
    expect(far.geometry).toBe(farGeometry);
    expect(nearGeometry.getIndex()).toBe(nearIndex);

    mesh.dispose();
    material.dispose();
  });

  it('强制远档后近档 drawRange 归零，远档覆盖全部瓦片', () => {
    const { mesh, near, far, material } = buildMesh();

    mesh.forceLevel('far');
    mesh.update(new THREE.Vector3(600, 120, 600));

    expect(near.geometry.drawRange.count).toBe(0);
    expect(far.geometry.drawRange.count).toBeGreaterThan(0);
    // 远档 4 块 × (17-1)² × 6 索引
    expect(far.geometry.drawRange.count).toBe(4 * 16 * 16 * 6);

    mesh.dispose();
    material.dispose();
  });
});
