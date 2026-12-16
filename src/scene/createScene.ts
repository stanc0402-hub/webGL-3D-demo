import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BUILDING_FLAGS,
  type BuildingChunk,
  type BuildingRecord,
  type ParkFeature,
  type RoadFeature,
  type WaterLayer,
} from '../assets/schema';
import type { TerrainField } from '../assets/terrain';
import { resolveDpr, type QualityProfile } from '../quality/quality';

/** 阴影覆盖半径 500m（单张阴影贴图） */
export const WORLD_RADIUS_METERS = 500;

/** 场景里地形网格的参考高度，用于相机与阴影目标 */
const SCENE_BASE_HEIGHT = 55;

/** materialId → 建筑配色 */
const MATERIAL_COLORS = [0xc3cedb, 0x9dafc1, 0x8694a5, 0xb0bccb] as const;
const PARK_COLOR = 0x2f5c3c;
const WATER_COLOR = 0x1f4d66;
const WATER_LINE_COLOR = 0x2f80a8;
const ROAD_COLOR = 0x79828f;

export interface SceneBundle {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** 换地形（按 quality tier 的近/远档重建） */
  setTerrain(field: TerrainField): void;
  setBuildings(chunk: BuildingChunk): void;
  setParks(items: readonly ParkFeature[]): void;
  setRoads(items: readonly RoadFeature[]): void;
  setWater(water: WaterLayer): void;
  applyQuality(profile: QualityProfile): void;
  /** 场景坐标（x=东，z=南）处的地形高程 */
  heightAt(x: number, z: number): number;
  resize(): void;
  render(): void;
  dispose(): void;
  getRenderedBuildingCount(): number;
}

function toPoints(flat: number[]): THREE.Vector2[] {
  const points: THREE.Vector2[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    points.push(new THREE.Vector2(flat[i], flat[i + 1]));
  }
  if (points.length > 1 && points[0].distanceTo(points[points.length - 1]) < 1e-6) {
    points.pop();
  }
  return points;
}

export function createScene(canvas: HTMLCanvasElement): SceneBundle {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false,
  });
  renderer.setSize(canvas.clientWidth || 1, canvas.clientHeight || 1, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d1117);

  const camera = new THREE.PerspectiveCamera(
    55,
    (canvas.clientWidth || 1) / (canvas.clientHeight || 1),
    1,
    9000,
  );
  camera.position.set(620, SCENE_BASE_HEIGHT + 460, 760);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, SCENE_BASE_HEIGHT, 0);
  controls.minDistance = 60;
  controls.maxDistance = 3200;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.screenSpacePanning = false;

  // 半球光负责环境色，单方向光负责投影
  const hemi = new THREE.HemisphereLight(0xbcd4ff, 0x2f3339, 0.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff1d6, 2.6);
  sun.position.set(320, SCENE_BASE_HEIGHT + 520, -180);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -WORLD_RADIUS_METERS;
  sun.shadow.camera.right = WORLD_RADIUS_METERS;
  sun.shadow.camera.top = WORLD_RADIUS_METERS;
  sun.shadow.camera.bottom = -WORLD_RADIUS_METERS;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 1800;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.8;
  sun.shadow.radius = 4;
  sun.target.position.set(0, SCENE_BASE_HEIGHT, 0);
  scene.add(sun);
  scene.add(sun.target);

  /* --------------------------- 地形 --------------------------- */

  let terrainField: TerrainField | null = null;
  let terrainMesh: THREE.Mesh | null = null;
  const terrainMaterial = new THREE.MeshStandardMaterial({
    color: 0x39473d,
    roughness: 1,
    metalness: 0,
  });

  /* --------------------------- 图层 --------------------------- */

  const parkMaterial = new THREE.MeshStandardMaterial({
    color: PARK_COLOR,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const waterMaterial = new THREE.MeshStandardMaterial({
    color: WATER_COLOR,
    roughness: 0.35,
    metalness: 0.1,
    side: THREE.DoubleSide,
  });
  const roadMaterial = new THREE.LineBasicMaterial({ color: ROAD_COLOR });
  const waterLineMaterial = new THREE.LineBasicMaterial({ color: WATER_LINE_COLOR });

  let parkMesh: THREE.Mesh | null = null;
  let waterMesh: THREE.Mesh | null = null;
  let roadLines: THREE.LineSegments | null = null;
  let waterLines: THREE.LineSegments | null = null;

  let parksData: readonly ParkFeature[] = [];
  let roadsData: readonly RoadFeature[] = [];
  let waterData: WaterLayer | null = null;

  function heightAt(x: number, z: number): number {
    return terrainField ? terrainField.heightAt(x, -z) : 0;
  }

  function buildPolygonMesh(
    rings: readonly number[][],
    yOffset: number,
    material: THREE.Material,
  ): THREE.Mesh {
    const positions: number[] = [];
    const indices: number[] = [];

    for (const ring of rings) {
      const points = toPoints(ring);
      if (points.length < 3) continue;

      const faces = THREE.ShapeUtils.triangulateShape(points, []);
      const base = positions.length / 3;
      for (const point of points) {
        positions.push(point.x, heightAt(point.x, point.y) + yOffset, -point.y);
      }
      for (const face of faces) {
        indices.push(base + face[0], base + face[1], base + face[2]);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const mesh = new THREE.Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  function buildLineSegments(paths: readonly number[][], yOffset: number, material: THREE.Material): THREE.LineSegments {
    const positions: number[] = [];

    for (const path of paths) {
      const points = toPoints(path);
      for (let i = 0; i + 1 < points.length; i += 1) {
        const a = points[i];
        const b = points[i + 1];
        positions.push(a.x, heightAt(a.x, a.y) + yOffset, -a.y);
        positions.push(b.x, heightAt(b.x, b.y) + yOffset, -b.y);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(geometry, material);
    lines.matrixAutoUpdate = false;
    return lines;
  }

  function disposeObject(object: THREE.Mesh | THREE.LineSegments | null): void {
    if (!object) return;
    scene.remove(object);
    object.geometry.dispose();
  }

  /** 地形变化（含档位切换）后重铺所有依赖高程的图层 */
  function rebuildParks(): void {
    disposeObject(parkMesh);
    parkMesh = null;
    if (parksData.length === 0) return;
    parkMesh = buildPolygonMesh(parksData.map((park) => park.ring), 0.35, parkMaterial);
    scene.add(parkMesh);
  }

  function rebuildWater(): void {
    disposeObject(waterMesh);
    disposeObject(waterLines);
    waterMesh = null;
    waterLines = null;
    if (!waterData) return;

    const waterRings = waterData.areas
      .map((area) => area.ring)
      .filter((ring): ring is number[] => Array.isArray(ring));
    if (waterRings.length > 0) {
      waterMesh = buildPolygonMesh(waterRings, 0.45, waterMaterial);
      scene.add(waterMesh);
    }

    const waterPaths = waterData.lines
      .map((line) => line.path)
      .filter((path): path is number[] => Array.isArray(path));
    if (waterPaths.length > 0) {
      waterLines = buildLineSegments(waterPaths, 0.6, waterLineMaterial);
      scene.add(waterLines);
    }
  }

  function rebuildRoads(): void {
    disposeObject(roadLines);
    roadLines = null;
    if (roadsData.length === 0) return;
    roadLines = buildLineSegments(roadsData.map((road) => road.path), 0.7, roadMaterial);
    scene.add(roadLines);
  }

  function rebuildAllLayers(): void {
    rebuildParks();
    rebuildWater();
    rebuildRoads();
  }

  function setTerrain(field: TerrainField): void {
    terrainField = field;

    if (terrainMesh) {
      scene.remove(terrainMesh);
      terrainMesh.geometry.dispose();
      terrainMesh = null;
    }

    const { positions, indices } = field.buildGeometryData();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    terrainMesh = new THREE.Mesh(geometry, terrainMaterial);
    terrainMesh.receiveShadow = true;
    terrainMesh.matrixAutoUpdate = false;
    scene.add(terrainMesh);

    rebuildAllLayers();
  }

  /* --------------------------- 建筑 --------------------------- */

  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  boxGeometry.translate(0, 0.5, 0); // 原点移到底面

  const buildingMaterials = MATERIAL_COLORS.map(
    (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.78, metalness: 0.05 }),
  );

  let buildingGroups: { mesh: THREE.InstancedMesh; total: number }[] = [];
  let currentProfile: QualityProfile | null = null;

  function disposeBuildings(): void {
    for (const group of buildingGroups) {
      scene.remove(group.mesh);
      group.mesh.dispose();
    }
    buildingGroups = [];
  }

  function setBuildings(chunk: BuildingChunk): void {
    disposeBuildings();

    const grouped: BuildingRecord[][] = [];
    for (const record of chunk.records) {
      if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) continue;
      const index = Math.min(record.materialId, buildingMaterials.length - 1);
      (grouped[index] ??= []).push(record);
    }

    const dummy = new THREE.Object3D();
    grouped.forEach((records, materialIndex) => {
      if (!records || records.length === 0) return;
      const mesh = new THREE.InstancedMesh(
        boxGeometry,
        buildingMaterials[materialIndex],
        records.length,
      );
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      records.forEach((record, index) => {
        // 建筑落在真实地形上，略微下沉 1m 以免坡地悬空
        dummy.position.set(record.x, heightAt(record.x, record.z) - 1, record.z);
        dummy.rotation.set(0, record.rotation, 0);
        dummy.scale.set(record.width, record.height + 1, record.depth);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
      });

      mesh.instanceMatrix.needsUpdate = true;
      scene.add(mesh);
      buildingGroups.push({ mesh, total: records.length });
    });

    applyInstanceLimit();
  }

  function applyInstanceLimit(): void {
    if (!currentProfile) return;
    const total = buildingGroups.reduce((sum, group) => sum + group.total, 0);
    if (total === 0) return;

    const factor = Math.min(1, currentProfile.maxBuildings / total);
    for (const group of buildingGroups) {
      group.mesh.count = Math.max(0, Math.round(group.total * factor));
    }
  }

  function applyQuality(profile: QualityProfile): void {
    currentProfile = profile;
    renderer.setPixelRatio(resolveDpr(profile.tier, globalThis.devicePixelRatio));

    sun.castShadow = profile.shadowEnabled;
    if (sun.shadow.mapSize.x !== profile.shadowMapSize) {
      sun.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      renderer.shadowMap.needsUpdate = true;
    }
    sun.shadow.radius = profile.shadowRadius;

    applyInstanceLimit();
    resize();
  }

  function resize(): void {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    const pixelRatio = renderer.getPixelRatio();

    const targetWidth = Math.floor(width * pixelRatio);
    const targetHeight = Math.floor(height * pixelRatio);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      renderer.setSize(width, height, false);
    }

    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function render(): void {
    controls.update();
    renderer.render(scene, camera);
  }

  function dispose(): void {
    controls.dispose();
    disposeBuildings();
    disposeObject(terrainMesh);
    disposeObject(parkMesh);
    disposeObject(waterMesh);
    disposeObject(roadLines);
    disposeObject(waterLines);
    boxGeometry.dispose();
    for (const material of buildingMaterials) material.dispose();
    terrainMaterial.dispose();
    parkMaterial.dispose();
    waterMaterial.dispose();
    roadMaterial.dispose();
    waterLineMaterial.dispose();
    renderer.dispose();
  }

  return {
    renderer,
    scene,
    camera,
    controls,
    sun,
    hemi,
    setTerrain,
    setBuildings,
    setParks(items) {
      parksData = items;
      rebuildParks();
    },
    setRoads(items) {
      roadsData = items;
      rebuildRoads();
    },
    setWater(water) {
      waterData = water;
      rebuildWater();
    },
    applyQuality,
    heightAt,
    resize,
    render,
    dispose,
    getRenderedBuildingCount: () =>
      buildingGroups.reduce((sum, group) => sum + group.mesh.count, 0),
  };
}
