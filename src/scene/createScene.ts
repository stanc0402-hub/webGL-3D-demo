import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BUILDING_FLAGS, type BuildingRecord } from '../assets/schema';
import { resolveDpr, type QualityProfile } from '../quality/quality';

/** 网格与阴影覆盖半径 500m（直径 1000m） */
export const WORLD_RADIUS_METERS = 500;
export const GRID_DIVISIONS = 100;

const MATERIAL_COLORS = [0x8fa3b8, 0xa8b4c1, 0x7d8fa3, 0x9aa8b5] as const;

export interface SceneBundle {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** 用解析后的建筑记录重建实例化网格 */
  setBuildings(records: readonly BuildingRecord[]): void;
  applyQuality(profile: QualityProfile): void;
  resize(): void;
  render(): void;
  dispose(): void;
  /** 当前实际渲染的实例数 */
  getRenderedBuildingCount(): number;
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
  // 单张阴影贴图 + PCFSoft
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0d1117);

  const camera = new THREE.PerspectiveCamera(
    55,
    (canvas.clientWidth || 1) / (canvas.clientHeight || 1),
    0.5,
    6000,
  );
  camera.position.set(300, 240, 360);
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, 0, 0);
  controls.minDistance = 25;
  controls.maxDistance = 1400;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.screenSpacePanning = false;

  // 半球光负责整体环境色，单方向光负责投影
  const hemi = new THREE.HemisphereLight(0xbcd4ff, 0x2f3339, 0.9);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff1d6, 2.6);
  sun.position.set(280, 420, -160);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -WORLD_RADIUS_METERS;
  sun.shadow.camera.right = WORLD_RADIUS_METERS;
  sun.shadow.camera.top = WORLD_RADIUS_METERS;
  sun.shadow.camera.bottom = -WORLD_RADIUS_METERS;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 1600;
  // 手改了正交视锥参数，必须显式更新投影矩阵，否则仍用默认 ±5 的范围
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.8;
  sun.shadow.radius = 4;
  sun.target.position.set(0, 0, 0);
  scene.add(sun);
  scene.add(sun.target);

  // 500m 半径的网格地面占位
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(WORLD_RADIUS_METERS * 2 + 20, WORLD_RADIUS_METERS * 2 + 20),
    new THREE.MeshStandardMaterial({ color: 0x3b434e, roughness: 1, metalness: 0 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.GridHelper(
    WORLD_RADIUS_METERS * 2,
    GRID_DIVISIONS,
    new THREE.Color(0x7c8899),
    new THREE.Color(0x3b434d),
  );
  grid.position.y = 0;
  const gridMaterial = grid.material as THREE.LineBasicMaterial;
  gridMaterial.transparent = true;
  gridMaterial.opacity = 0.72;
  gridMaterial.depthWrite = false;
  scene.add(grid);

  // 建筑：单 InstancedMesh，一次 draw call
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  boxGeometry.translate(0, 0.5, 0); // 原点移到底面，便于按高度缩放到地面
  const buildingMaterial = new THREE.MeshStandardMaterial({
    roughness: 0.78,
    metalness: 0.05,
    vertexColors: false,
  });

  let buildingMesh: THREE.InstancedMesh | null = null;
  let buildingTotal = 0;
  let currentProfile: QualityProfile | null = null;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  function applyInstanceLimit(profile: QualityProfile): void {
    if (!buildingMesh) return;
    buildingMesh.count = Math.min(buildingTotal, profile.maxBuildings);
  }

  function setBuildings(records: readonly BuildingRecord[]): void {
    if (buildingMesh) {
      scene.remove(buildingMesh);
      buildingMesh.dispose();
      buildingMesh = null;
    }

    // 地下结构不参与地面渲染（flags 位标记的落地示例）
    const visible = records.filter((r) => (r.flags & BUILDING_FLAGS.UNDERGROUND) === 0);
    buildingTotal = visible.length;
    if (buildingTotal === 0) return;

    const mesh = new THREE.InstancedMesh(boxGeometry, buildingMaterial, buildingTotal);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    visible.forEach((record, index) => {
      dummy.position.set(record.x, 0, record.z);
      dummy.rotation.set(0, record.rotation, 0);
      dummy.scale.set(record.width, record.height, record.depth);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);

      color.setHex(MATERIAL_COLORS[record.materialId % MATERIAL_COLORS.length]);
      mesh.setColorAt(index, color);
    });

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    buildingMesh = mesh;
    scene.add(mesh);
    if (currentProfile) applyInstanceLimit(currentProfile);
  }

  function applyQuality(profile: QualityProfile): void {
    currentProfile = profile;
    renderer.setPixelRatio(resolveDpr(profile.tier, globalThis.devicePixelRatio));

    sun.castShadow = profile.shadowEnabled;
    if (sun.shadow.mapSize.x !== profile.shadowMapSize) {
      sun.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
      // 尺寸变化后必须丢弃旧的 shadow map，否则不会重建
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      renderer.shadowMap.needsUpdate = true;
    }
    sun.shadow.radius = profile.shadowRadius;

    applyInstanceLimit(profile);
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
    boxGeometry.dispose();
    buildingMaterial.dispose();
    ground.geometry.dispose();
    (ground.material as THREE.Material).dispose();
    grid.geometry.dispose();
    gridMaterial.dispose();
    if (buildingMesh) {
      buildingMesh.dispose();
      buildingMesh = null;
    }
    renderer.dispose();
  }

  return {
    renderer,
    scene,
    camera,
    controls,
    sun,
    hemi,
    setBuildings,
    applyQuality,
    resize,
    render,
    dispose,
    getRenderedBuildingCount: () => buildingMesh?.count ?? 0,
  };
}
