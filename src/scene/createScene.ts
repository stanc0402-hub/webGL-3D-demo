import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildingTint, styleIndexFor } from './buildingStyles';
import {
  BUILDING_FLAGS,
  type BuildingChunk,
  type BuildingRecord,
  type DemLevel,
  type ParkFeature,
  type RoadFeature,
  type WaterLayer,
} from '../assets/schema';
import type { TerrainField } from '../assets/terrain';
import { resolveDpr, type QualityProfile, type QualityTier } from '../quality/quality';
import { applyCameraConstraints } from './cameraBounds';
import { createDioramaBase, type DioramaBase } from './dioramaBase';
import { createFacadeMaterials } from './facadeMaterial';
import { BUILDING_STYLES, LIGHTING, PALETTE, WATER_LEVEL_M } from './palette';
import { snapShadowCenter } from './shadowSnap';
import { createTerrainMaterial, type TerrainMaterial } from './terrainMaterial';
import { createTerrainLodMesh, type TerrainLodMesh, type TerrainLodStats } from './terrainLodMesh';
import {
  createHeightTexture,
  createWaterMaterial,
  type HeightTexture,
  type WaterMaterial,
} from './water';

/** 阴影覆盖半径 500m（单张阴影贴图） */
export const WORLD_RADIUS_METERS = 500;

/** 场景里地形网格的参考高度，用于相机与阴影目标 */
const SCENE_BASE_HEIGHT = 55;

/** 方向光方向（目标 → 光源，已归一化），阴影相机与水面高光共用 */
const SUN_DIRECTION = new THREE.Vector3(320, 520, -180).normalize();

/** 方向光离阴影中心的距离，保持恒定避免阴影强度随视点变化 */
const SUN_DISTANCE = 780;

export interface CameraState {
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  /** 屏幕像素 / 米（目标平面），标签分层依据 */
  pixelsPerMeter: number;
  width: number;
  height: number;
  /** 本帧是否触发边界夹取 */
  clamped: boolean;
  /** 本帧是否被地形顶起 */
  raisedFromTerrain: boolean;
}

export interface ScreenPoint {
  x: number;
  y: number;
  visible: boolean;
}

export interface PrewarmResult {
  /** 静默渲染的帧数（每个档位 1 帧 + 恢复档位 1 帧） */
  frames: number;
  elapsedMs: number;
  tiers: QualityTier[];
}

export interface SceneBundle {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** 安装近/远两档地形（500m 瓦片 LOD 在内部按帧调度） */
  setTerrain(fields: Record<DemLevel, TerrainField>): void;
  /** 强制地形单档（low 档锁远档），null 恢复按距离调度 */
  forceTerrainLevel(level: DemLevel | null): void;
  getTerrainStats(): TerrainLodStats;
  setBuildings(chunk: BuildingChunk): void;
  setParks(items: readonly ParkFeature[]): void;
  setRoads(items: readonly RoadFeature[]): void;
  setWater(water: WaterLayer): void;
  applyQuality(profile: QualityProfile): void;
  /**
   * 冷启动预热：逐个档位 applyQuality → 编译着色器 → 静默渲染一帧，
   * 把首帧编译、阴影贴图分配、DPR 缓冲重建全部提前到采集之前。
   */
  prewarm(profiles: readonly QualityProfile[]): Promise<PrewarmResult>;
  /** 场景坐标（x=东，z=南）处的地形高程 */
  heightAt(x: number, z: number): number;
  /** 镜头平移聚焦到指定 ENU 坐标，缩放层级不变 */
  focusOn(east: number, north: number): void;
  cancelFocus(): void;
  /** 复位到初始机位 */
  resetView(): void;
  /** 直接设置视点（QA / 评审截图用）：目标 ENU 坐标 + 缩放距离 */
  setView(east: number, north: number, distance: number): void;
  getCameraState(): CameraState;
  /** 世界坐标投影到屏幕像素（标签层用） */
  projectToScreen(east: number, north: number, height?: number): ScreenPoint;
  resize(): void;
  render(): void;
  dispose(): void;
  getRenderedBuildingCount(): number;
  /**
   * 建筑 LOD 预留接口（本轮不实现，仅占位）。
   *
   * 不做建筑 LOD 的原因：当前只有 1800 栋、约 2.1 万三角形，已按 materialId 合批成
   * 4 个 InstancedMesh，每帧 4 个 draw call；按距离拆 LOD 的收益不足 0.2ms，
   * 远低于维护成本。触发条件（建筑上万栋 / 三角形 > 20 万）出现时，在这里按 chunk
   * 拆 InstancedMesh 或换 BatchedMesh，本接口保持不变。
   */
  setBuildingLod(level: DemLevel): void;
  getBuildingLod(): DemLevel;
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
    // 背景交给 CSS 渐变：canvas 透明，页面底色可见
    alpha: true,
  });
  renderer.setSize(canvas.clientWidth || 1, canvas.clientHeight || 1, false);
  renderer.setClearAlpha(0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 阴影按需重绘：只有阴影中心移动超过 1 texel 或场景几何变化时才更新
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = null;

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

  // 半球光负责环境色，单方向光负责投影（浅色场景：天空冷、地面暖）
  const hemi = new THREE.HemisphereLight(LIGHTING.hemiSky, LIGHTING.hemiGround, LIGHTING.hemiIntensity);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(LIGHTING.sunColor, LIGHTING.sunIntensity);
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
  let terrainLod: TerrainLodMesh | null = null;
  let terrainStats: TerrainLodStats = {
    nearTiles: 0,
    farTiles: 0,
    activeNear: 0,
    activeFar: 0,
    switched: 0,
    deferred: 0,
    bytes: 0,
    elapsedMs: 0,
    alphaTiles: 0,
  };
  // 地形材质（三档绿 + 坡度明暗 + LOD alpha）与圆角厚板都在 setTerrain 里按真实高程创建
  let terrainMaterial: TerrainMaterial | null = null;
  let diorama: DioramaBase | null = null;
  let poiRing: THREE.Mesh | null = null;

  /* --------------------------- 图层 --------------------------- */

  const parkMaterial = new THREE.MeshStandardMaterial({
    color: PALETTE.park,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  let waterMaterial: WaterMaterial | null = null;
  let heightTexture: HeightTexture | null = null;
  // 道路 / 桥 / 水岸线合并成一个带顶点色的线图层（3 → 1 个 draw call）
  const staticLineMaterial = new THREE.LineBasicMaterial({ vertexColors: true });

  let parkMesh: THREE.Mesh | null = null;
  let waterMesh: THREE.Mesh | null = null;
  let staticLines: THREE.LineSegments | null = null;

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

  /** 固定高程的水面多边形（不跟随地形，避免逐顶点起伏造成的穿模） */
  function buildFixedHeightMesh(
    rings: readonly number[][],
    y: number,
    material: THREE.Material,
  ): THREE.Mesh {
    const positions: number[] = [];
    const indices: number[] = [];

    for (const ring of rings) {
      const points = toPoints(ring);
      if (points.length < 3) continue;
      const faces = THREE.ShapeUtils.triangulateShape(points, []);
      const base = positions.length / 3;
      for (const point of points) positions.push(point.x, y, -point.y);
      for (const face of faces) indices.push(base + face[0], base + face[1], base + face[2]);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    return mesh;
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
    waterMesh = null;
    if (!waterData || !waterMaterial) return;

    const waterRings = waterData.areas
      .map((area) => area.ring)
      .filter((ring): ring is number[] => Array.isArray(ring));
    if (waterRings.length > 0) {
      waterMesh = buildFixedHeightMesh(waterRings, WATER_LEVEL_M, waterMaterial.material);
      scene.add(waterMesh);
    }
  }

  /** 道路 / 桥 / 水岸线合并成一个几何，顶点色区分（红只给拱桥） */
  function rebuildStaticLines(): void {
    disposeObject(staticLines);
    staticLines = null;

    const positions: number[] = [];
    const colors: number[] = [];
    const roadColor = new THREE.Color(PALETTE.road);
    const bridgeColor = new THREE.Color(PALETTE.roadBridge);
    const waterColor = new THREE.Color(PALETTE.waterLine);

    const push = (paths: readonly number[][], yOffset: number, color: THREE.Color): void => {
      for (const path of paths) {
        const points = toPoints(path);
        for (let i = 0; i + 1 < points.length; i += 1) {
          const a = points[i];
          const b = points[i + 1];
          positions.push(a.x, heightAt(a.x, a.y) + yOffset, -a.y);
          positions.push(b.x, heightAt(b.x, b.y) + yOffset, -b.y);
          colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
        }
      }
    };

    const isBridge = (road: RoadFeature): boolean => road.name?.includes('桥') ?? false;
    push(
      roadsData.filter((road) => !isBridge(road)).map((road) => road.path),
      0.7,
      roadColor,
    );
    push(
      roadsData.filter((road) => isBridge(road)).map((road) => road.path),
      0.75,
      bridgeColor,
    );
    if (waterData) {
      push(
        waterData.lines
          .map((line) => line.path)
          .filter((path): path is number[] => Array.isArray(path)),
        0.6,
        waterColor,
      );
    }

    if (positions.length === 0) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    staticLines = new THREE.LineSegments(geometry, staticLineMaterial);
    staticLines.matrixAutoUpdate = false;
    scene.add(staticLines);
  }

  function rebuildAllLayers(): void {
    rebuildParks();
    rebuildWater();
    rebuildStaticLines();
    markShadowDirty();
  }

  function setTerrain(fields: Record<DemLevel, TerrainField>): void {
    terrainField = fields.near;

    if (terrainLod) {
      scene.remove(terrainLod.group);
      terrainLod.dispose();
      terrainLod = null;
    }
    if (diorama) {
      scene.remove(diorama.group);
      diorama.dispose();
      diorama = null;
    }
    if (waterMaterial) {
      waterMaterial.material.dispose();
      waterMaterial = null;
    }
    if (heightTexture) {
      heightTexture.texture.dispose();
      heightTexture = null;
    }
    if (terrainMaterial) {
      terrainMaterial.material.dispose();
      terrainMaterial = null;
    }

    terrainMaterial = createTerrainMaterial(fields.near);
    terrainLod = createTerrainLodMesh(fields.near, fields.far, terrainMaterial.material);
    scene.add(terrainLod.group);
    terrainStats = terrainLod.getStats();

    // 水面高度图 + 固定水位材质
    heightTexture = createHeightTexture(fields.near);
    waterMaterial = createWaterMaterial(heightTexture, WATER_LEVEL_M, SUN_DIRECTION);

    // 圆角厚板：顶面复用地形材质，侧壁带地质层条纹
    diorama = createDioramaBase(heightAt, terrainMaterial.material);
    scene.add(diorama.group);

    if (!poiRing) {
      const ringGeometry = new THREE.RingGeometry(26, 32, 64);
      ringGeometry.rotateX(-Math.PI / 2);
      poiRing = new THREE.Mesh(
        ringGeometry,
        new THREE.MeshBasicMaterial({
          color: PALETTE.poi,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        }),
      );
      scene.add(poiRing);
    }
    poiRing.position.set(0, heightAt(0, 0) + 0.9, 0);

    // 新材质需要立刻套用当前档位（窗格开关 / 水面简化 / 阴影）
    if (currentProfile) applyQuality(currentProfile);

    rebuildAllLayers();
  }

  /* --------------------------- 建筑 --------------------------- */

  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  boxGeometry.translate(0, 0.5, 0); // 原点移到底面

  // 顶点色：底暗顶亮，low 档「顶点色 + 一层暗窗带」时保留体积感
  {
    const position = boxGeometry.getAttribute('position');
    const colors = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i += 1) {
      const shade = 0.92 + 0.1 * position.getY(i);
      colors[i * 3] = shade;
      colors[i * 3 + 1] = shade;
      colors[i * 3 + 2] = shade;
    }
    boxGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }

  // 6 个原型批次（板楼 / 塔楼 / 厂房 × 冷暖）+ 1 个地标材质，
  // 全部走同一套程序化窗格 shader；materialId 上限按 8 控制，地标不占 materialId。
  const facadeBatches = BUILDING_STYLES.map((style) => createFacadeMaterials({ style }));
  const landmarkBatch = createFacadeMaterials({
    style: BUILDING_STYLES[2],
    color: PALETTE.buildingLandmark,
    landmark: true,
  });
  const buildingMaterials = [...facadeBatches, landmarkBatch].map((batch) => batch.material);
  const facadeUniforms = [...facadeBatches, landmarkBatch].map((batch) => batch.uniforms);

  let buildingGroups: { mesh: THREE.InstancedMesh; total: number }[] = [];
  let currentProfile: QualityProfile | null = null;

  function disposeBuildings(): void {
    for (const group of buildingGroups) {
      scene.remove(group.mesh);
      group.mesh.geometry.dispose();
      group.mesh.dispose();
    }
    buildingGroups = [];
  }

  function setBuildings(chunk: BuildingChunk): void {
    disposeBuildings();

    // 地标：原点附近最高的一栋，单独用 landmark 材质（第 5 个批次）
    let landmarkIndex = -1;
    let landmarkScore = Number.NEGATIVE_INFINITY;
    chunk.records.forEach((record, index) => {
      if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) return;
      const distance = Math.hypot(record.x, record.z);
      if (distance > 260) return;
      const score = record.height - distance * 0.05;
      if (score > landmarkScore) {
        landmarkScore = score;
        landmarkIndex = index;
      }
    });

    const grouped: BuildingRecord[][] = [];
    chunk.records.forEach((record, index) => {
      if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) return;
      const materialIndex =
        index === landmarkIndex
          ? buildingMaterials.length - 1
          : styleIndexFor({
              x: record.x,
              z: record.z,
              width: record.width,
              depth: record.depth,
              height: record.height,
            });
      (grouped[materialIndex] ??= []).push(record);
    });

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    grouped.forEach((records, materialIndex) => {
      if (!records || records.length === 0) return;
      // 每个批次克隆一份几何，用来挂逐实例的基座高度（裙房从本栋地面起算）
      const geometry = boxGeometry.clone();
      const baseYs = new Float32Array(records.length);
      geometry.setAttribute('aBaseY', new THREE.InstancedBufferAttribute(baseYs, 1));
      const mesh = new THREE.InstancedMesh(geometry, buildingMaterials[materialIndex], records.length);
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      records.forEach((record, index) => {
        // 建筑落在真实地形上，略微下沉 1m 以免坡地悬空
        const baseY = heightAt(record.x, record.z) - 1;
        baseYs[index] = baseY;
        dummy.position.set(record.x, baseY, record.z);
        dummy.rotation.set(0, record.rotation, 0);
        dummy.scale.set(record.width, record.height + 1, record.depth);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        const [r, g, b] = buildingTint({
          x: record.x,
          z: record.z,
          width: record.width,
          depth: record.depth,
          height: record.height,
        });
        mesh.setColorAt(index, tint.setRGB(r, g, b));
      });

      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      (geometry.getAttribute('aBaseY') as THREE.InstancedBufferAttribute).needsUpdate = true;
      scene.add(mesh);
      buildingGroups.push({ mesh, total: records.length });
    });

    applyInstanceLimit();
    markShadowDirty();
  }

  function applyInstanceLimit(): void {
    if (!currentProfile) return;
    const total = buildingGroups.reduce((sum, group) => sum + group.total, 0);
    if (total === 0) return;

    const factor = Math.min(1, currentProfile.maxBuildings / total);
    let budget = currentProfile.maxBuildings;
    // 从后往前分配，保证地标批次（最后一组）永远至少留 1 栋，
    // 其余批次按比例取整后再受剩余预算约束，合计不会超过 maxBuildings
    for (let i = buildingGroups.length - 1; i >= 0; i -= 1) {
      const group = buildingGroups[i];
      const wanted = Math.min(group.total, Math.max(1, Math.round(group.total * factor)));
      const count = Math.max(0, Math.min(wanted, budget));
      group.mesh.count = count;
      budget -= count;
    }
  }

  /**
   * 阴影贴图按尺寸缓存：切档只换 render target 引用，不重新分配显存。
   * 三种尺寸在预热阶段各自渲染一帧建好，真机切档不会再出现 500ms 的分配尖峰。
   */
  const shadowMapCache = new Map<number, NonNullable<THREE.LightShadow['map']>>();

  function setShadowMapSize(size: number): void {
    const currentSize = sun.shadow.mapSize.x;
    if (currentSize !== size) {
      if (sun.shadow.map) shadowMapCache.set(currentSize, sun.shadow.map);
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map = shadowMapCache.get(size) ?? null;
    }
    renderer.shadowMap.needsUpdate = true;
  }

  function applyQuality(profile: QualityProfile): void {
    currentProfile = profile;
    renderer.setPixelRatio(resolveDpr(profile.tier, globalThis.devicePixelRatio));

    sun.castShadow = profile.shadowEnabled;
    setShadowMapSize(profile.shadowMapSize);
    sun.shadow.radius = profile.shadowRadius;

    // 窗格：high/mid 用程序化窗格，low 退化成顶点色 + 单层暗窗带（不重编译 shader）
    const windowsEnabled = profile.tier !== 'low';
    for (const uniforms of facadeUniforms) {
      uniforms.uWindowsEnabled.value = windowsEnabled ? 1 : 0;
    }
    if (waterMaterial) {
      waterMaterial.uniforms.uSimplify.value = profile.tier === 'low' ? 1 : 0;
    }

    applyInstanceLimit();
    // low 档直接锁远档地形；high/mid 走 500m 瓦片按距离调度
    terrainLod?.forceLevel(profile.tier === 'low' ? 'far' : null);
    resize();
    markShadowDirty();
  }

  /**
   * 冷启动预热：每个档位各走一遍 applyQuality → compileAsync → 静默渲染一帧。
   * 作用是让首帧编译尖峰、阴影贴图分配、DPR 缓冲重建都发生在采集之前：
   * 真机 run1 的首帧 966ms 就是这堆一次性开销挤在第一个采集帧里。
   */
  async function prewarm(profiles: readonly QualityProfile[]): Promise<PrewarmResult> {
    const startedAt = performance.now();
    const restore = currentProfile;

    for (const profile of profiles) {
      applyQuality(profile);
      // KHR_parallel_shader_compile 可用时 compileAsync 会等到链接完成再 resolve
      await renderer.compileAsync(scene, camera);
      render();
    }

    if (restore) applyQuality(restore);
    await renderer.compileAsync(scene, camera);
    render();

    return {
      frames: profiles.length + 1,
      elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
      tiers: profiles.map((profile) => profile.tier),
    };
  }

  /* ----------------------- 相机边界 / 聚焦 / 投影 ----------------------- */

  const viewport = { width: 1, height: 1 };
  const initialCameraPosition = camera.position.clone();
  const initialTarget = controls.target.clone();
  let focusPoint: THREE.Vector3 | null = null;
  const focusDelta = new THREE.Vector3();
  const projectionVector = new THREE.Vector3();
  let lastClamp = { clampedHorizontal: false, raisedFromTerrain: false };

  function focusOn(east: number, north: number): void {
    focusPoint = new THREE.Vector3(east, heightAt(east, -north), -north);
  }

  function cancelFocus(): void {
    focusPoint = null;
  }

  /** 目标点插值平移；相机同步平移，缩放距离保持不变 */
  function stepFocus(): void {
    if (!focusPoint) return;
    focusDelta.copy(focusPoint).sub(controls.target);
    if (focusDelta.length() < 0.6) {
      camera.position.add(focusDelta);
      controls.target.copy(focusPoint);
      focusPoint = null;
      return;
    }
    focusDelta.multiplyScalar(0.18);
    controls.target.add(focusDelta);
    camera.position.add(focusDelta);
  }

  function resetView(): void {
    focusPoint = null;
    camera.position.copy(initialCameraPosition);
    controls.target.copy(initialTarget);
    controls.update();
  }

  /** QA / 评审截图用：把目标点放到指定 ENU 坐标，并按给定距离沿初始视线摆放相机 */
  function setView(east: number, north: number, distance: number): void {
    focusPoint = null;
    const targetY = heightAt(east, -north);
    controls.target.set(east, targetY, -north);
    const direction = initialCameraPosition.clone().sub(initialTarget).normalize();
    camera.position.copy(controls.target).addScaledVector(direction, Math.max(60, distance));
    controls.update();
    applyCameraConstraints(camera.position, controls.target, heightAt);
  }

  function getCameraState(): CameraState {
    const distance = camera.position.distanceTo(controls.target);
    const fovRad = (camera.fov * Math.PI) / 180;
    const pixelsPerMeter =
      viewport.height / (2 * Math.max(1, distance) * Math.tan(fovRad / 2));

    return {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z,
      targetX: controls.target.x,
      targetY: controls.target.y,
      targetZ: controls.target.z,
      distance,
      pixelsPerMeter,
      width: viewport.width,
      height: viewport.height,
      clamped: lastClamp.clampedHorizontal,
      raisedFromTerrain: lastClamp.raisedFromTerrain,
    };
  }

  /** 世界坐标 → 屏幕像素；height 缺省时取地形高程 + 45m（标签锚点略高于地面） */
  function projectToScreen(east: number, north: number, height?: number): ScreenPoint {
    const y = height ?? heightAt(east, -north) + 45;
    projectionVector.set(east, y, -north).project(camera);
    return {
      x: (projectionVector.x * 0.5 + 0.5) * viewport.width,
      y: (-projectionVector.y * 0.5 + 0.5) * viewport.height,
      visible: projectionVector.z > -1 && projectionVector.z < 1,
    };
  }

  /* ----------------------- 建筑 LOD 预留（本轮不做） ----------------------- */

  let buildingLod: DemLevel = 'near';

  function setBuildingLod(level: DemLevel): void {
    // 见 SceneBundle.setBuildingLod 的注释：1800 栋 / 2.1 万三角形，暂不拆 LOD
    buildingLod = level;
  }

  function resize(): void {
    const width = Math.max(1, canvas.clientWidth);
    const height = Math.max(1, canvas.clientHeight);
    viewport.width = width;
    viewport.height = height;
    const pixelRatio = renderer.getPixelRatio();

    const targetWidth = Math.floor(width * pixelRatio);
    const targetHeight = Math.floor(height * pixelRatio);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      renderer.setSize(width, height, false);
    }

    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  /* ----------------------- 阴影 texel snapping ----------------------- */

  const shadowCenter = new THREE.Vector3();
  const lastShadowCenter = new THREE.Vector3(
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  const sunOffset = SUN_DIRECTION.clone().multiplyScalar(SUN_DISTANCE);

  /** 几何 / 档位变化时手动标脏（阴影不再每帧重绘） */
  function markShadowDirty(): void {
    renderer.shadowMap.needsUpdate = true;
  }

  /**
   * 阴影相机跟随视点：把阴影中心吸附到光空间 texel 网格上，
   * 避免每帧亚 texel 漂移导致的阴影边缘蠕动（shimmer）。
   */
  function updateShadowCamera(): void {
    const texel = (2 * WORLD_RADIUS_METERS) / Math.max(1, sun.shadow.mapSize.x);
    const snapped = snapShadowCenter(controls.target, SUN_DIRECTION, texel);
    shadowCenter.set(snapped.x, snapped.y, snapped.z);
    sun.target.position.copy(shadowCenter);
    sun.position.copy(shadowCenter).add(sunOffset);
    sun.target.updateMatrixWorld();

    // 相机静止时阴影贴图整帧复用；移动超过 1 texel 才重绘
    if (lastShadowCenter.distanceTo(shadowCenter) >= texel) {
      lastShadowCenter.copy(shadowCenter);
      markShadowDirty();
    }
  }

  function render(): void {
    controls.update();
    stepFocus();
    lastClamp = applyCameraConstraints(camera.position, controls.target, heightAt);
    updateShadowCamera();
    if (terrainLod) terrainStats = terrainLod.update(camera.position);
    if (waterMaterial) waterMaterial.uniforms.uTime.value = performance.now() * 0.001;
    renderer.render(scene, camera);
  }

  function dispose(): void {
    controls.dispose();
    disposeBuildings();
    terrainLod?.dispose();
    terrainLod = null;
    diorama?.dispose();
    diorama = null;
    terrainMaterial?.material.dispose();
    terrainMaterial = null;
    waterMaterial?.material.dispose();
    waterMaterial = null;
    heightTexture?.texture.dispose();
    heightTexture = null;
    if (poiRing) {
      scene.remove(poiRing);
      poiRing.geometry.dispose();
      (poiRing.material as THREE.Material).dispose();
      poiRing = null;
    }
    disposeObject(parkMesh);
    disposeObject(waterMesh);
    disposeObject(staticLines);
    boxGeometry.dispose();
    for (const material of buildingMaterials) material.dispose();
    for (const map of shadowMapCache.values()) map.dispose();
    shadowMapCache.clear();
    parkMaterial.dispose();
    staticLineMaterial.dispose();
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
    forceTerrainLevel(level) {
      terrainLod?.forceLevel(level);
    },
    getTerrainStats: () => terrainStats,
    setBuildings,
    prewarm,
    setParks(items) {
      parksData = items;
      rebuildParks();
    },
    setRoads(items) {
      roadsData = items;
      rebuildStaticLines();
    },
    setWater(water) {
      waterData = water;
      rebuildWater();
      rebuildStaticLines();
    },
    applyQuality,
    heightAt,
    focusOn,
    cancelFocus,
    resetView,
    setView,
    getCameraState,
    projectToScreen,
    resize,
    render,
    dispose,
    getRenderedBuildingCount: () =>
      buildingGroups.reduce((sum, group) => sum + group.mesh.count, 0),
    setBuildingLod,
    getBuildingLod: () => buildingLod,
  };
}
