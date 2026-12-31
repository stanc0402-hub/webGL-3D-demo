import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BakedAO } from '../assets/ao';
import { assignBuildingMaterials, buildingTint, styleIndexFor } from './buildingStyles';
import {
  BUILDING_FLAGS,
  type BuildingChunk,
  type BuildingRecord,
  type DemLevel,
  type FootprintChunk,
  type FootprintRecord,
  type ParkFeature,
  type RoadFeature,
  type WaterLayer,
} from '../assets/schema';
import type { TerrainField } from '../assets/terrain';
import { resolveDpr, type QualityProfile, type QualityTier } from '../quality/quality';
import {
  applyAOToUniforms,
  aoStrengthFor,
  createAOUniforms,
  FACADE_AO_GLSL,
  GROUND_AO_GLSL,
  type AOUniforms,
} from './bakedAO';
import { applyCameraConstraints, clampHorizontal } from './cameraBounds';
import {
  BUILDING_LOD,
  BuildingLod,
  buildingTileSlotAt,
  createBuildingLodTiles,
  sortBuildingRecordIds,
} from './buildingLod';
import { buildTileBlocks, packTileBlocks } from './buildingLodMesh';
import { clipSegmentToBox } from './clip';
import { CloudField } from './clouds';
import { createDioramaBase, type DioramaBase } from './dioramaBase';
import { createContactShadow, type ContactShadow } from './dioramaShadow';
import {
  DISPLAY_VIEW,
  DISPLAY_ZOOM,
  LANDMARK_FOCUS,
  displayBuildingNearRadius,
  displayCloudFade,
  displayDetail,
  displayDistanceLimits,
  displayLabelFade,
  displayPose,
  displayTargetLift,
  focusEase,
  focusProgress,
  landmarkFocusCamera,
  landmarkFocusLimits,
  lerpPose,
  type DisplayPoseInput,
  type PoseSample,
} from './displayCamera';
import { createFacadeMaterials } from './facadeMaterial';
import { FLY_DURATION_MS, flightError, flightProgress, flightSample, type FlightPlan } from './flight';
import {
  EMPTY_LANDMARK_STATS,
  buildLandmarkGeometry,
  landmarkAlphaForMode,
  landmarkDistance,
  landmarkFocusTargetY,
  landmarkIdAtVertex,
  type LandmarkDefinition,
  type LandmarkKind,
  type LandmarkStats,
} from './landmarks';
import {
  buildBuildingFarGeometry,
  buildOsmGeometry,
  DSM_URBAN_OFFSET_M,
  fitRectangle,
  type BuildingFarGeometry,
  type OsmGeometry,
} from './footprints';
import { BUILDING_STYLES, DIORAMA, DISPLAY, LIGHTING, PALETTE, WATER_LEVEL_M } from './palette';
import {
  brightenColor,
  buildPickTiles,
  queryPickCandidates,
  resolveInstanceId,
  screenToNdc,
  type PickTile,
} from './picking';
import { loadOrBuildRoadNameAtlas } from './roadNameAtlas';
import { RoadNameLayer, type RoadNameLayerStats } from './roadNameLayer';
import { buildRoadRibbonGeometry } from './roadRibbon';
import {
  DISPLAY_ROAD_BASE_WIDTH,
  DISPLAY_ROAD_CORE_WIDTH,
  EMPTY_ROAD_MARKING_STATS,
  buildRoadMarkingGeometry,
  markingFadeForDistance,
  markingMetricsForClass,
  markingPatternGlsl,
  type RoadMarkingStats,
} from './roadMarkings';
import { roadWidthForClass } from './roadWidth';
import { selectRoadNameLabels } from './roadNames';
import {
  applyShrubInstances,
  applyTreeInstances,
  buildParkDetail,
  type ParkDetailStats,
} from './parkDetail';
import { buildParkLayout, type ParkLayout } from './parkLayout';
import {
  ROOF_DETAIL,
  buildRoofEquipment,
  parapetSpecFor,
  type RoofEquipmentBuild,
  type RoofEquipmentInstance,
  type RoofEquipmentStats,
} from './roofDetail';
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
  /** 当前透视相机 FOV（展示模式 26°，标准模式 55°） */
  fov: number;
  /** 屏幕像素 / 米（目标平面），标签分层依据 */
  pixelsPerMeter: number;
  width: number;
  height: number;
  /** 本帧是否触发边界夹取 */
  clamped: boolean;
  /** 本帧是否被地形顶起 */
  raisedFromTerrain: boolean;
}

/** 地标聚焦阶段：idle → focusing → focused → returning → idle */
export type LandmarkFocusPhase = 'idle' | 'focusing' | 'focused' | 'returning';

/** 地标聚焦状态（HUD / 冒烟 / 胶囊按钮读取） */
export interface LandmarkFocusState {
  phase: LandmarkFocusPhase;
  /** 当前聚焦地标 id（idle 时为 null） */
  id: string | null;
  titleZh: string | null;
  /** 动画进度 0–1；focused 恒为 1，idle 为 0 */
  progress: number;
  /** 当前相机到目标的距离，米 */
  distance: number;
}

/** 3D 地标拾取结果 */
export interface LandmarkPick {
  id: string;
  titleZh: string;
  kind: LandmarkKind;
}

/** 展示模式道路标线实时统计（1 个合并网格 / 1 个 draw call） */
export interface DisplayMarkingStats extends RoadMarkingStats {
  /** 本帧网格是否可见（>1500m 或未进入展示模式时为 false） */
  visible: boolean;
  /** 距离淡出后的不透明度 0–1 */
  opacity: number;
  /** 本帧 draw call（隐藏时为 0） */
  drawCalls: number;
}

const EMPTY_DISPLAY_MARKING_STATS: DisplayMarkingStats = {
  ...EMPTY_ROAD_MARKING_STATS,
  visible: false,
  opacity: 0,
  drawCalls: 0,
};

/** 展示模式场景状态（HUD 隐藏时给脚本 / 冒烟读取） */
export interface DisplaySceneState {
  active: boolean;
  /** 云朵组数（仅展示模式） */
  clouds: number;
  /** 云层当前不透明度（近景淡出到 0） */
  cloudOpacity: number;
  contactShadow: boolean;
  fov: number;
  /** 默认机位到目标的距离（展示模式） */
  distance: number;
  minDistance: number;
  maxDistance: number;
  /** 近景细节相位：全景 0 → 1000m 内 1 */
  detail: number;
  /** 近景窗格是否启用（low 档始终关闭） */
  windows: boolean;
  /** 方向光阴影是否开启（近景按距离开启，全景仅接触阴影） */
  shadows: boolean;
  /** 展示模式道路带三角形数（描边 + 核心合并 1 个 draw call） */
  roadTriangles: number;
  /** 展示模式道路标线：每城 1 个合并网格，1500m 外淡出隐藏 */
  markings: DisplayMarkingStats;
  /** 地标聚焦状态（点击塔 / 桥后推近到 600m） */
  focus: LandmarkFocusState;
  /** 当前悬停的地标 id（仅展示模式） */
  hover: string | null;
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

/** 飞到 POI 的对外状态：目标 ENU 坐标与终点误差 */
export interface FlightState {
  active: boolean;
  targetEast: number | null;
  targetNorth: number | null;
  /** 上一次飞行结束后的三维偏差，米 */
  lastErrorM: number | null;
}

/** 贴地路名统计：合并网格 1 个 draw call + 图集体积 */
export interface RoadNameStats extends RoadNameLayerStats {
  atlasWidth: number;
  atlasHeight: number;
  atlasBytes: number;
  atlasBuildMs: number;
  atlasCached: boolean;
}

const EMPTY_ROAD_NAME_STATS: RoadNameStats = {
  total: 0,
  visible: 0,
  meshes: 0,
  drawCalls: 0,
  vertexCount: 0,
  triangleCount: 0,
  visibleIds: [],
  atlasWidth: 0,
  atlasHeight: 0,
  atlasBytes: 0,
  atlasBuildMs: 0,
  atlasCached: false,
};

const EMPTY_PARK_STATS: ParkDetailStats = {
  parks: 0,
  fragments: 0,
  trees: 0,
  treeSpecies: 0,
  speciesCounts: [0, 0, 0, 0, 0],
  treeDrawCalls: 0,
  shrubDrawCalls: 0,
  shrubs: 0,
  flatDrawCalls: 0,
  flatTriangles: 0,
  treeTriangles: 0,
  shrubTriangles: 0,
  triangles: 0,
  paths: 0,
  plazas: 0,
  patches: 0,
  revetments: 0,
  walkways: 0,
  walkwayMeters: 0,
  reeds: 0,
  platforms: 0,
  connectors: 0,
  railings: 0,
  railingMeters: 0,
  bridgeHeads: 0,
  signature: '',
  visible: false,
};

/** 烘焙 AO 统计（HUD / 冒烟 / 性能报告用） */
export interface AOStats {
  /** ?ao=0 关闭后为 false */
  enabled: boolean;
  /** 是否加载到 ao.bin */
  available: boolean;
  /** 当前生效强度（标准模式恒为 0） */
  strength: number;
  /** 立面 AO 条数（= buildings.bin 记录数） */
  buildings: number;
  /** 地面 AO 网格边长 */
  gridSize: number;
  /** ao.bin 字节数 */
  bytes: number;
  /** 已写入地形 / 公园 / 道路 / 建筑材质 */
  applied: boolean;
}

const EMPTY_AO_STATS: AOStats = {
  enabled: true,
  available: false,
  strength: 0,
  buildings: 0,
  gridSize: 0,
  bytes: 0,
  applied: false,
};

/** OSM footprint 贴合统计（HUD / 冒烟 / 性能报告用） */
export interface FootprintStats {
  /** OSM 锚点数（合并网格里的建筑数） */
  count: number;
  /** footprints.bin 里的源顶点数 */
  sourceVertices: number;
  /** 合并网格实际顶点数（每个面独立顶点，用于硬边法线） */
  meshVertices: number;
  triangles: number;
  /** footprints.bin 文件字节 */
  bytes: number;
  /** 合并网格固定 1 个 draw call */
  drawCalls: number;
  /** 采样到的最大局部高差，米 */
  maxReliefM: number;
  /** 高差最大的建筑，冒烟截图用它定位坡地 */
  slopeBuildingId: number | null;
  slopeEast: number;
  slopeNorth: number;
  slopeReliefM: number;
  /** 基座高于最低采样点的最大间隙（应 ≈ 0） */
  maxGapM: number;
  dsmOffsetM: number;
  /** 生成女儿墙的建筑数（含程序化盒体） */
  parapetBuildings: number;
  /** 女儿墙三角形数（并入近档合并几何，不新增 draw call） */
  parapetTriangles: number;
}

const EMPTY_FOOTPRINT_STATS: FootprintStats = {
  count: 0,
  sourceVertices: 0,
  meshVertices: 0,
  triangles: 0,
  bytes: 0,
  drawCalls: 0,
  maxReliefM: 0,
  slopeBuildingId: null,
  slopeEast: 0,
  slopeNorth: 0,
  slopeReliefM: 0,
  maxGapM: 0,
  dsmOffsetM: DSM_URBAN_OFFSET_M,
  parapetBuildings: 0,
  parapetTriangles: 0,
};

/** 屋顶细节（女儿墙 + 屋顶设备）实时统计（HUD / 冒烟 / 性能报告用） */
export interface RoofDetailStats extends RoofEquipmentStats {
  /** 女儿墙建筑数 / 三角形数（来自近档合并几何） */
  parapetBuildings: number;
  parapetTriangles: number;
  /** 本帧设备整组是否可见 */
  visible: boolean;
  /** 相机到目标的距离，米 */
  distance: number;
  /** 隐藏 / 显示阈值（1200m / 1080m 回差） */
  hideDistanceM: number;
  showDistanceM: number;
  /** 本帧设备 draw call（隐藏时为 0） */
  equipmentDrawCalls: number;
}

const EMPTY_ROOF_DETAIL_STATS: RoofDetailStats = {
  buildings: 0,
  eligibleBuildings: 0,
  greenRoofSkips: 0,
  items: 0,
  boxItems: 0,
  cylinderItems: 0,
  triangles: 0,
  batches: ROOF_DETAIL.equipmentBatches,
  signature: '',
  parapetBuildings: 0,
  parapetTriangles: 0,
  visible: false,
  distance: 0,
  hideDistanceM: ROOF_DETAIL.equipmentHideDistanceM,
  showDistanceM: ROOF_DETAIL.equipmentShowDistanceM,
  equipmentDrawCalls: 0,
};

/** 设备统计的初始值（切城 / 清理时复位） */
function emptyEquipmentStats(): RoofEquipmentStats {
  return {
    buildings: EMPTY_ROOF_DETAIL_STATS.buildings,
    eligibleBuildings: EMPTY_ROOF_DETAIL_STATS.eligibleBuildings,
    greenRoofSkips: EMPTY_ROOF_DETAIL_STATS.greenRoofSkips,
    items: EMPTY_ROOF_DETAIL_STATS.items,
    boxItems: EMPTY_ROOF_DETAIL_STATS.boxItems,
    cylinderItems: EMPTY_ROOF_DETAIL_STATS.cylinderItems,
    triangles: EMPTY_ROOF_DETAIL_STATS.triangles,
    batches: EMPTY_ROOF_DETAIL_STATS.batches,
    signature: EMPTY_ROOF_DETAIL_STATS.signature,
  };
}

/** 建筑 LOD 实时统计（HUD / 冒烟 / 性能报告用） */
export interface BuildingLodStats {
  enabled: boolean;
  /** near = 全部近档；far = 全部远档；mixed = 过渡；off = ?lod=0 */
  level: 'near' | 'far' | 'mixed' | 'off';
  nearTiles: number;
  farTiles: number;
  /** 本帧实际参与绘制的近 / 远瓦片数 */
  activeNear: number;
  activeFar: number;
  /** 近 / 远合并几何本帧的三角形数（实际提交量） */
  nearTriangles: number;
  farTriangles: number;
  /** 近 / 远合并网格的 draw call（各 1） */
  nearDrawCalls: number;
  farDrawCalls: number;
  /** 本帧可见的程序化 InstancedMesh 批次数（远档全隐藏时为 0） */
  instancedBatches: number;
  /** 本帧提交的瓦片切换数与因预算推迟数 */
  toggled: number;
  deferred: number;
  /** tick 估算的索引 / alpha 写入字节 */
  bytes: number;
  alphaBytes: number;
  /** 实际索引缓冲写入字节（应 ≤1.5MB） */
  rebuildBytes: number;
  /** LOD 更新耗时（毫秒） */
  elapsedMs: number;
  /** 最近一次切档帧的 LOD 更新耗时 / 整帧 render 耗时（毫秒） */
  lastSwitchMs: number | null;
  lastSwitchFrameMs: number | null;
}

const EMPTY_BUILDING_LOD_STATS: BuildingLodStats = {
  enabled: true,
  level: 'near',
  nearTiles: 64,
  farTiles: 0,
  activeNear: 0,
  activeFar: 0,
  nearTriangles: 0,
  farTriangles: 0,
  nearDrawCalls: 0,
  farDrawCalls: 0,
  instancedBatches: 0,
  toggled: 0,
  deferred: 0,
  bytes: 0,
  alphaBytes: 0,
  rebuildBytes: 0,
  elapsedMs: 0,
  lastSwitchMs: null,
  lastSwitchFrameMs: null,
};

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
  setBuildings(chunk: BuildingChunk, footprints?: FootprintChunk): void;
  /** 近档地标精模：同城合并为 1 个 mesh / 1 个 draw call，远档由占位体块接管 */
  setLandmarks(definitions: readonly LandmarkDefinition[]): void;
  /** 地标 LOD 与预算统计 */
  getLandmarkStats(): LandmarkStats;
  /** QA / 评审截图：显示或隐藏三维路名 */
  setRoadNamesVisible(visible: boolean): boolean;
  /** OSM 真实 footprint 合并网格的统计 */
  getFootprintStats(): FootprintStats;
  /** 屏幕坐标拾取建筑（先 500m 瓦片 AABB 粗筛，再 InstancedMesh raycast） */
  pickBuilding(clientX: number, clientY: number): number | null;
  /** 最近一次拾取耗时（粗筛 + raycast），毫秒 */
  getLastPickMs(): number | null;
  getBuildingRecord(buildingId: number): BuildingRecord | null;
  /** 地标建筑（createScene 内选出的那栋）的记录下标 */
  getLandmarkBuildingId(): number | null;
  /** 高亮指定建筑（instanceColor 提亮），null 清除 */
  setHighlight(buildingId: number | null): void;
  getHighlight(): number | null;
  setHighlightEnabled(enabled: boolean): void;
  isHighlightEnabled(): boolean;
  /** 600ms 缓动飞到 ENU 坐标，终点保持 ±1900m 边界约束 */
  flyTo(east: number, north: number, durationMs?: number): void;
  cancelFlight(): void;
  isFlying(): boolean;
  getFlightState(): FlightState;
  setParks(items: readonly ParkFeature[], cityId?: string): void;
  /** 公园景观细化统计（草坪分层 / 园路 / 广场 / 乔木 / 驳岸） */
  getParkStats(): ParkDetailStats;
  setRoads(items: readonly RoadFeature[]): void;
  /** 启动期烘焙贴地路名（2048 图集 + 1 个合并网格），与 DOM 标签完全解耦 */
  setRoadNames(
    roads: readonly RoadFeature[],
    excludeNames?: readonly string[],
  ): Promise<RoadNameStats>;
  getRoadNameStats(): RoadNameStats;
  /** 立即移除贴地路名层（切城时先清旧城市，再异步烘焙新城） */
  clearRoadNames(): void;
  /** 当前烘焙的路名清单（只读） */
  getRoadNameLabels(): { id: string; name: string; east: number; north: number; angle: number; weight: number }[];
  setWater(water: WaterLayer): void;
  applyQuality(profile: QualityProfile): void;
  /** 安装烘焙 AO 资产（null = 无 AO）；仅展示模式生效，标准模式强度恒为 0 */
  setBakedAO(ao: BakedAO | null): void;
  setAOEnabled(enabled: boolean): void;
  isAOEnabled(): boolean;
  getAOStats(): AOStats;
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
  /** 复位到初始机位（展示模式下复位到展示机位） */
  resetView(): void;
  /** 直接设置视点（QA / 评审截图用）：目标 ENU 坐标 + 缩放距离 + 可选目标高程 */
  setView(east: number, north: number, distance: number, targetHeight?: number): void;
  /** 进入 / 退出展示模式：切换机位、配色、光照、云与板下阴影，返回切换后的状态 */
  setDisplayMode(active: boolean): DisplaySceneState;
  /** 展示模式沿当前视线推拉到指定距离（QA / 录屏用），返回夹紧后的距离 */
  setDisplayDistance(distance: number): number;
  /** QA / 截图专用：展示模式下对准任意 ENU 坐标，可近到 130m */
  setDisplayView(east: number, north: number, distance: number): number;
  getDisplayState(): DisplaySceneState;
  /** 屏幕坐标拾取地标（复用现有 landmark mesh + faceIndex → 地标映射） */
  pickLandmark(clientX: number, clientY: number): LandmarkPick | null;
  /** 悬停地标：顶点色轻微提亮 / 还原，不新增 draw call 或材质 */
  setLandmarkHover(id: string | null): void;
  /** 聚焦地标：700ms 推到 600m 机位；返回是否开始动画 */
  focusLandmark(id: string): boolean;
  /** 退回进入聚焦前的全景机位与距离；返回是否开始动画 */
  returnFromLandmarkFocus(): boolean;
  cancelLandmarkFocus(): void;
  getLandmarkFocus(): LandmarkFocusState;
  /** 聚焦 / 返回动画是否进行中（动画期间不处理悬停） */
  isLandmarkFocusAnimating(): boolean;
  /** 地标在屏幕上的可点击点（取包围盒中心），供冒烟 / QA 定位 */
  getLandmarkScreenPoint(id: string): ScreenPoint | null;
  getCameraState(): CameraState;
  /** 世界坐标投影到屏幕像素（标签层用） */
  projectToScreen(east: number, north: number, height?: number): ScreenPoint;
  resize(): void;
  render(): void;
  dispose(): void;
  getRenderedBuildingCount(): number;
  /**
   * 建筑级远近两档 LOD（500m 瓦片 / 560m 滞回 / 150m alpha 过渡）。
   * `?lod=0` 通过 setBuildingLodEnabled(false) 关闭，作为近档对照。
   */
  setBuildingLodEnabled(enabled: boolean): void;
  isBuildingLodEnabled(): boolean;
  /** 建筑 LOD 实时统计（瓦片 / 三角形 / draw call / 切换耗时） */
  getBuildingLodStats(): BuildingLodStats;
  /** 屋顶细节实时统计（女儿墙三角形 / 设备件数 / 整组显隐） */
  getRoofDetailStats(): RoofDetailStats;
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

/** 道路名含「桥」的折线走拱桥色，其余是普通道路 */
function isBridgeRoad(road: RoadFeature): boolean {
  return road.name?.includes('桥') ?? false;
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
  if (import.meta.env.DEV) {
    // QA / 截图脚本（scripts/m9-shots.mjs）用它切换标线材质做前后对比；生产构建会被摇掉
    (window as unknown as { __M9_SCENE__?: unknown }).__M9_SCENE__ = { scene, renderer, camera };
  }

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

  /* --------------------------- 展示模式 --------------------------- */

  let displayActive = false;
  let displayDistance = 0;
  /** QA / 截图：允许临时把展示机位推到 500m 以内（仅脚本调用，不改变交互缩放区间） */
  let displayQaView = false;
  /** 近景细节相位（0 全景 → 1 近景），由相机距离驱动 */
  let displayDetailValue = 0;
  /** 展示模式默认机位 / 构图目标 / 地表目标，用于缩放时抬升目标点 */
  let displayBase: { distance: number; panoramaTargetY: number; surfaceY: number } | null = null;
  let displayShadowOn = false;
  let displayWindowsOn = true;
  let displayClouds: CloudField | null = null;
  let displayShadow: ContactShadow | null = null;
  let displayRoadMesh: THREE.Mesh | null = null;
  let displayRoadMaterial: THREE.MeshBasicMaterial | null = null;
  let displayRoadTriangles = 0;
  /** 道路标线：每城 1 个合并网格 + 1 个材质，随相机距离淡出 */
  let displayMarkingMesh: THREE.Mesh | null = null;
  let displayMarkingMaterial: THREE.MeshBasicMaterial | null = null;
  let displayMarkingStats: DisplayMarkingStats = EMPTY_DISPLAY_MARKING_STATS;
  /** 进入展示模式前的标准机位 / 控制参数，退出时逐项还原 */
  let displaySaved: {
    position: THREE.Vector3;
    target: THREE.Vector3;
    fov: number;
    near: number;
    far: number;
    minDistance: number;
    maxDistance: number;
    minPolarAngle: number;
    maxPolarAngle: number;
    enablePan: boolean;
  } | null = null;

  /* --------------------------- 烘焙 AO --------------------------- */

  /**
   * 离线烘焙 AO（ao.bin）：地面天空可见度纹理 + 逐栋立面系数。
   * 只在展示模式把 uAOStrength 设为 DISPLAY.aoStrength，标准模式恒为 0（乘 1 不变），
   * 不增加 draw call、不引入后处理。
   */
  let aoData: BakedAO | null = null;
  let aoEnabled = true;
  /** 公园多边形与展示道路带的地面 AO uniform（与地形共用同一套采样） */
  const parkAO = createAOUniforms(null);
  const displayRoadAO = createAOUniforms(null);
  /** 远档材质只有强度 uniform，没有地面纹理 */
  const farAO: Record<string, THREE.IUniform> = { uAOStrength: { value: 0 } };

  /* --------------------------- 图层 --------------------------- */

  const parkMaterial = new THREE.MeshStandardMaterial({
    // 公园细化后颜色全部写进顶点色（草坪 / 斑块 / 园路 / 铺装 / 驳岸），
    // 材质基色保持白色，展示模式切换时重建几何改顶点色即可，不增加 draw call。
    color: 0xffffff,
    vertexColors: true,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  // 公园顶面同样吃烘焙 AO：树荫 / 建筑背阴处的草地不会比周围亮一截
  parkMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, parkAO);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vParkAOWorld;',
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvParkAOWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vParkAOWorld;\n${GROUND_AO_GLSL}`)
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.rgb *= bakedGroundAO( vParkAOWorld.xz );',
      );
  };
  parkMaterial.customProgramCacheKey = () => 'park-ao-v1';
  // 3 种树共用一份顶点色材质；逐实例只改明度（instanceColor）
  const parkTreeMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.92,
    metalness: 0,
  });
  parkTreeMaterial.customProgramCacheKey = () => 'park-tree-v1';
  let waterMaterial: WaterMaterial | null = null;
  let heightTexture: HeightTexture | null = null;
  // 道路 / 桥 / 水岸线合并成一个带顶点色的线图层（3 → 1 个 draw call）
  const staticLineMaterial = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    // 桥名线在精模出现时按顶点 alpha 淡出，不写深度避免 alpha=0 仍遮挡地形
    depthWrite: false,
  });

  let parkMesh: THREE.Mesh | null = null;
  let waterMesh: THREE.Mesh | null = null;
  let staticLines: THREE.LineSegments | null = null;
  /** 同名桥的线段顶点区间：精模近档时把占位红线一起淡出 */
  let bridgeLineRanges = new Map<string, { start: number; count: number }[]>();
  const bridgeLineApplied = new Map<string, number>();

  /* --------------------------- 贴地路名 --------------------------- */

  let roadNameLayer: RoadNameLayer | null = null;
  let roadNameLabels: { id: string; name: string; east: number; north: number; angle: number; weight: number }[] = [];
  let roadNameAtlasInfo = {
    width: 0,
    height: 0,
    bytes: 0,
    buildMs: 0,
    cached: false,
  };

  /**
   * 启动期一次性烘焙：57 个唯一路名剔除桥名后 55 条 → 2048 图集 → 1 个合并网格。
   * 之后缩放 / 切档 / 开关 DOM 标签都只影响顶点 alpha，不重建几何。
   */
  function clearRoadNames(): void {
    if (roadNameLayer) {
      scene.remove(roadNameLayer.mesh);
      roadNameLayer.dispose();
      roadNameLayer = null;
    }
    roadNameLabels = [];
    roadNameAtlasInfo = { width: 0, height: 0, bytes: 0, buildMs: 0, cached: false };
  }

  async function setRoadNames(
    roads: readonly RoadFeature[],
    excludeNames: readonly string[] = [],
  ): Promise<RoadNameStats> {
    clearRoadNames();

    // 长沙带名道路远多于株洲：2048×768 图集放不下 200 条时，按优先级递减重选，
    // 保证「总量 ≤200」的同时图集不溢出；最终条数以 RoadNameStats.total 为准。
    const caps = [200, 160, 120, 90, 70, 50, 35];
    let labels = selectRoadNameLabels(roads, { excludeNames, cap: caps[0] });
    let atlas: Awaited<ReturnType<typeof loadOrBuildRoadNameAtlas>> | null = null;
    for (let index = 0; index < caps.length; index += 1) {
      labels = selectRoadNameLabels(roads, { excludeNames, cap: caps[index] });
      if (labels.length === 0) break;
      try {
        atlas = await loadOrBuildRoadNameAtlas(
          labels.map((label) => ({ id: label.id, text: label.name })),
        );
        break;
      } catch (error) {
        if (index === caps.length - 1) throw error;
        console.info(
          `[road-names] 图集放不下 ${labels.length} 条，按优先级降到 ${caps[index + 1]} 条重试`,
        );
      }
    }
    if (!atlas || labels.length === 0) return { ...EMPTY_ROAD_NAME_STATS };
    roadNameAtlasInfo = {
      width: atlas.width,
      height: atlas.height,
      bytes: atlas.bytes,
      buildMs: atlas.buildMs,
      cached: atlas.cached,
    };

    roadNameLayer = new RoadNameLayer({
      labels,
      atlas,
      heightAt,
      project: (east, north, height) => projectToScreen(east, north, height),
    });
    roadNameLabels = labels.map((label) => ({
      id: label.id,
      name: label.name,
      east: label.east,
      north: label.north,
      angle: label.angle,
      weight: label.weight,
    }));
    scene.add(roadNameLayer.mesh);
    return getRoadNameStats();
  }

  function getRoadNameStats(): RoadNameStats {
    const base = roadNameLayer?.getStats();
    if (!base) return { ...EMPTY_ROAD_NAME_STATS };
    return {
      ...base,
      atlasWidth: roadNameAtlasInfo.width,
      atlasHeight: roadNameAtlasInfo.height,
      atlasBytes: roadNameAtlasInfo.bytes,
      atlasBuildMs: roadNameAtlasInfo.buildMs,
      atlasCached: roadNameAtlasInfo.cached,
    };
  }

  let parksData: readonly ParkFeature[] = [];
  let roadsData: readonly RoadFeature[] = [];
  let waterData: WaterLayer | null = null;
  let parkCityId = '';
  /** 公园布局只在资产 / 地形变化时重建，固定种子保证重复构建一致 */
  let parkLayout: ParkLayout | null = null;
  let parkLayoutDirty = true;
  let parkTreeGroup: THREE.Group | null = null;
  let parkShrubMesh: THREE.InstancedMesh | null = null;
  let parkTreesVisible = false;
  let parkRebuildQueued = false;
  let parkStats: ParkDetailStats = { ...EMPTY_PARK_STATS };

  function heightAt(x: number, z: number): number {
    return terrainField ? terrainField.heightAt(x, -z) : 0;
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

  function disposeParkTrees(): void {
    if (!parkTreeGroup) return;
    scene.remove(parkTreeGroup);
    for (const child of parkTreeGroup.children) {
      if (child instanceof THREE.InstancedMesh) child.geometry.dispose();
    }
    parkTreeGroup.clear();
    parkTreeGroup = null;
    parkShrubMesh = null;
  }

  /** 公园布局所需的障碍物：建筑、道路、水面都来自当前城市资产 */
  function buildParkLayoutForCity(): ParkLayout {
    const buildings = buildingRecords.map((record) => ({
      east: record.x,
      north: -record.z,
      width: record.width,
      depth: record.depth,
      rotation: record.rotation,
    }));
    const roads = roadsData.map((road) => ({
      path: road.path,
      width: roadWidthForClass(road.class),
      roadClass: road.class,
      // 桥名用于桥头与滨江步道的衔接（M10）
      name: road.name ?? null,
    }));
    const water = (waterData?.areas ?? [])
      .filter((area) => Array.isArray(area.ring) && area.ring.length >= 6)
      .map((area) => ({ ring: area.ring as number[], name: area.name, type: area.type }));
    return buildParkLayout(
      parksData.map((park) => ({ name: park.name, ring: park.ring, rings: park.rings })),
      { cityId: parkCityId, buildings, roads, water, halfExtent: 2000 },
    );
  }

  /** 地形变化（含档位切换）后重铺所有依赖高程的图层 */
  function rebuildParks(): void {
    disposeObject(parkMesh);
    parkMesh = null;
    disposeParkTrees();
    if (parksData.length === 0) return;

    if (!parkLayout || parkLayoutDirty) {
      parkLayout = buildParkLayoutForCity();
      parkLayoutDirty = false;
    }
    const detail = buildParkDetail({
      layout: parkLayout,
      display: displayActive,
      heightAt: (east, north) => heightAt(east, -north),
    });
    parkMesh = new THREE.Mesh(detail.flatGeometry, parkMaterial);
    parkMesh.receiveShadow = true;
    parkMesh.matrixAutoUpdate = false;
    scene.add(parkMesh);

    const group = new THREE.Group();
    group.name = 'park-trees';
    detail.treeBuckets.forEach((bucket, index) => {
      if (bucket.length === 0) return;
      const mesh = new THREE.InstancedMesh(detail.treeGeometries[index], parkTreeMaterial, bucket.length);
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      // 树与灌木都不投影：阴影 pass 也会占用 draw call，预算只留给 5 个实例化批次
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      applyTreeInstances(mesh, bucket);
      group.add(mesh);
    });
    if (detail.shrubInstances.length > 0) {
      const shrubs = new THREE.InstancedMesh(
        detail.shrubGeometry,
        parkTreeMaterial,
        detail.shrubInstances.length,
      );
      shrubs.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      shrubs.castShadow = false;
      shrubs.receiveShadow = true;
      applyShrubInstances(shrubs, detail.shrubInstances);
      group.add(shrubs);
      parkShrubMesh = shrubs;
    }
    if (group.children.length > 0) {
      parkTreeGroup = group;
      scene.add(group);
    }
    parkTreesVisible = true;
    updateParkTreeVisibility(true);
    parkStats = { ...detail.stats, visible: parkTreesVisible };
    markShadowDirty();
  }

  /** 整组显隐：远距一次性隐藏，不遍历上千实例 */
  function updateParkTreeVisibility(force = false): void {
    if (!parkTreeGroup) return;
    const distance = camera.position.distanceTo(controls.target);
    // low 档把绿植收起得更早（1000m），保证低配总三角形预算；中 / 高与展示模式维持原阈值
    const tier = currentProfile?.tier ?? 'high';
    const limit = displayActive ? 5200 : tier === 'low' ? 1000 : 3000;
    const wanted = parkTreesVisible ? distance <= limit * 1.12 : distance <= limit;
    // low 档先收起灌木层（单批次），乔木仍保留；切档只改一次 mesh.visible
    const shrubsWanted = wanted && tier !== 'low';
    if (parkShrubMesh && parkShrubMesh.visible !== shrubsWanted) parkShrubMesh.visible = shrubsWanted;
    if (!force && wanted === parkTreesVisible) return;
    parkTreesVisible = wanted;
    parkTreeGroup.visible = wanted;
    if (parkStats.trees > 0) parkStats = { ...parkStats, visible: wanted };
    markShadowDirty();
  }

  function getParkStats(): ParkDetailStats {
    return { ...parkStats, visible: parkTreesVisible };
  }

  /** 资产分四步同步到达：合并到一次微任务里重建，避免启动期重复生成 */
  function queueParkRebuild(): void {
    parkLayoutDirty = true;
    if (parkRebuildQueued) return;
    parkRebuildQueued = true;
    queueMicrotask(() => {
      parkRebuildQueued = false;
      rebuildParks();
    });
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
    bridgeLineRanges = new Map();
    bridgeLineApplied.clear();

    const positions: number[] = [];
    const colors: number[] = [];
    const roadColor = new THREE.Color(displayActive ? DISPLAY.roadCore : PALETTE.road);
    const bridgeColor = new THREE.Color(displayActive ? DISPLAY.roadBridge : PALETTE.roadBridge);
    const waterColor = new THREE.Color(displayActive ? DISPLAY.waterLine : PALETTE.waterLine);

    const push = (
      paths: readonly number[][],
      yOffset: number,
      color: THREE.Color,
      minY = Number.NEGATIVE_INFINITY,
    ): number => {
      const start = colors.length / 4;
      for (const path of paths) {
        const points = toPoints(path);
        for (let i = 0; i + 1 < points.length; i += 1) {
          // 水系（湘江 / 咸嘉湖）会超出 4km 方框：线段先裁到地形范围，避免岸线飘出沙盘
          const clipped = clipSegmentToBox(
            points[i].x,
            points[i].y,
            points[i + 1].x,
            points[i + 1].y,
            DIORAMA.halfExtent,
          );
          if (!clipped) continue;
          // 桥名线在江面上要高于水面，否则远档红线会被水面深度遮挡
          positions.push(
            clipped.ax,
            Math.max(heightAt(clipped.ax, clipped.az) + yOffset, minY),
            -clipped.az,
          );
          positions.push(
            clipped.bx,
            Math.max(heightAt(clipped.bx, clipped.bz) + yOffset, minY),
            -clipped.bz,
          );
          colors.push(
            color.r,
            color.g,
            color.b,
            1,
            color.r,
            color.g,
            color.b,
            1,
          );
        }
      }
      return start;
    };

    // 展示模式的普通道路改由带宽几何绘制（暖橙 + 奶油描边），线段层只留桥与水岸线
    if (!displayActive) {
      push(
        roadsData.filter((road) => !isBridgeRoad(road)).map((road) => road.path),
        0.7,
        roadColor,
      );
    }
    // 桥名线按同名道路分别记录区间，精模近档显示时逐桥淡出，避免红线与桥面重复
    for (const road of roadsData) {
      if (!isBridgeRoad(road) || !road.name) continue;
      const start = push([road.path], 0.75, bridgeColor, WATER_LEVEL_M + 1.2);
      const count = colors.length / 4 - start;
      if (count <= 0) continue;
      const ranges = bridgeLineRanges.get(road.name) ?? [];
      ranges.push({ start, count });
      bridgeLineRanges.set(road.name, ranges);
    }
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
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    staticLines = new THREE.LineSegments(geometry, staticLineMaterial);
    staticLines.matrixAutoUpdate = false;
    scene.add(staticLines);
  }

  /**
   * 展示模式道路标线：车道线 / 双黄线 / 斑马线 / 停止线全部合并成 1 个网格。
   * 虚线不按几何拆段，顶点只写 (弧长, 模式)，片元按 4m/6m、0.45m/0.6m 裁切，
   * 因此两城都能稳定落在 30k 三角形预算内，也不新增纹理。
   */
  function rebuildDisplayMarkings(markingRoads: readonly RoadFeature[]): void {
    if (displayMarkingMesh) {
      scene.remove(displayMarkingMesh);
      displayMarkingMesh.geometry.dispose();
      displayMarkingMesh = null;
    }
    displayMarkingStats = EMPTY_DISPLAY_MARKING_STATS;
    if (!displayActive || markingRoads.length === 0) return;

    const white = new THREE.Color(DISPLAY.roadMarkingWhite);
    const yellow = new THREE.Color(DISPLAY.roadMarkingYellow);
    const data = buildRoadMarkingGeometry(markingRoads, {
      heightAt: (east, north) => heightAt(east, -north),
      metricsForClass: markingMetricsForClass,
      white: [white.r, white.g, white.b],
      yellow: [yellow.r, yellow.g, yellow.b],
    });
    if (data.triangles === 0) return;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.setAttribute('aMarking', new THREE.BufferAttribute(data.markings, 2));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geometry.computeBoundingSphere();

    if (!displayMarkingMaterial) {
      displayMarkingMaterial = new THREE.MeshBasicMaterial({
        vertexColors: true,
        // 顶点绕序已保证朝上：单面渲染让整城标线只占 1 个 draw call
        side: THREE.FrontSide,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
      });
      displayMarkingMaterial.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute vec2 aMarking;\nvarying vec2 vMarking;',
          )
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMarking = aMarking;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec2 vMarking;')
          .replace(
            '#include <clipping_planes_fragment>',
            `#include <clipping_planes_fragment>\n${markingPatternGlsl()}`,
          );
      };
      displayMarkingMaterial.customProgramCacheKey = () => 'display-road-marking-v1';
    }

    displayMarkingMesh = new THREE.Mesh(geometry, displayMarkingMaterial);
    displayMarkingMesh.name = 'display-road-markings';
    displayMarkingMesh.matrixAutoUpdate = false;
    // 道路带 renderOrder 1；标线在其上，仍然不写深度，建筑遮挡关系不变
    displayMarkingMesh.renderOrder = 2;
    scene.add(displayMarkingMesh);
    displayMarkingStats = {
      ...data.stats,
      visible: false,
      opacity: 0,
      drawCalls: 0,
    };
    updateMarkingFade(displayDistance);
  }

  /** 按相机距离更新标线不透明度；>1500m 整组隐藏，draw call 回到 0 */
  function updateMarkingFade(distance: number): void {
    if (!displayMarkingMesh) {
      displayMarkingStats = EMPTY_DISPLAY_MARKING_STATS;
      return;
    }
    const opacity = markingFadeForDistance(distance);
    const visible = opacity > 0.001;
    if (displayMarkingMaterial) displayMarkingMaterial.opacity = opacity;
    displayMarkingMesh.visible = visible;
    displayMarkingStats = {
      ...displayMarkingStats,
      visible,
      opacity,
      drawCalls: visible ? 1 : 0,
    };
  }

  /**
   * 展示模式道路带：奶油描边 + 暖橙核心合并在 1 个几何 / 1 个 draw call。
   * 标准模式不创建，退出时直接释放。
   */
  function rebuildDisplayRoads(): void {
    if (displayRoadMesh) {
      scene.remove(displayRoadMesh);
      displayRoadMesh.geometry.dispose();
      displayRoadMesh = null;
    }
    displayRoadTriangles = 0;
    if (!displayActive || roadsData.length === 0) {
      rebuildDisplayMarkings([]);
      return;
    }

    const casing = new THREE.Color(DISPLAY.roadCasing);
    const core = new THREE.Color(DISPLAY.roadCore);
    // 桥单独走线段层；其余道路按等级给宽度，构建期避让与渲染共用同一张表
    const ribbonRoads = roadsData.filter((road) => !isBridgeRoad(road));
    const data = buildRoadRibbonGeometry(
      ribbonRoads.map((road) => road.path),
      heightAt,
      [
        // 奶油描边做成空心轮廓：核心下方不再压着整条描边，坡地 / 路口不会被奶油色穿透
        { width: DISPLAY_ROAD_BASE_WIDTH, innerWidth: 14.2, yOffset: 1.5, color: [casing.r, casing.g, casing.b] },
        // 核心比内空宽 0.4m，盖住描边内缘；道路网格不写深度，核心最后绘制必定盖住描边
        { width: DISPLAY_ROAD_CORE_WIDTH, yOffset: 2.1, color: [core.r, core.g, core.b] },
      ],
      // 起伏路段自适应细分，贴合地形三角面；平路保持整段，控制三角形预算
      {
        maxSubdivisions: 3,
        heightToleranceMeters: 0.4,
        widths: ribbonRoads.map((road) => roadWidthForClass(road.class)),
      },
    );
    if (data.triangles > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
      geometry.computeBoundingSphere();

      if (!displayRoadMaterial) {
        displayRoadMaterial = new THREE.MeshBasicMaterial({
          vertexColors: true,
          // 道路带顶点绕序统一朝上：单面渲染省掉一次背面 pass，给标线腾出 +1 DC 预算
          side: THREE.FrontSide,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          // 与地形一样进透明队列（renderOrder 1 在地形 / 公园之后）：
          // 先画所有描边、再画所有核心，路口处核心稳定盖住描边；
          // 不写深度，建筑仍能正常遮挡道路（建筑先绘制并写入深度）
          transparent: true,
          depthWrite: false,
        });
        // 道路带同样吃地面 AO：楼脚 / 树荫下的路面轻微压暗，避免路比地面更亮
        displayRoadMaterial.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, displayRoadAO);
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vRoadAOWorld;')
            .replace(
              '#include <begin_vertex>',
              '#include <begin_vertex>\nvRoadAOWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>\nvarying vec3 vRoadAOWorld;\n${GROUND_AO_GLSL}`,
            )
            .replace(
              '#include <color_fragment>',
              '#include <color_fragment>\ndiffuseColor.rgb *= bakedGroundAO( vRoadAOWorld.xz );',
            );
        };
        displayRoadMaterial.customProgramCacheKey = () => 'display-road-ao-v1';
      }
      displayRoadMesh = new THREE.Mesh(geometry, displayRoadMaterial);
      displayRoadMesh.name = 'display-road-ribbons';
      displayRoadMesh.matrixAutoUpdate = false;
      displayRoadMesh.renderOrder = 1;
      scene.add(displayRoadMesh);
      displayRoadTriangles = data.triangles;
    }

    rebuildDisplayMarkings(ribbonRoads);
  }

  function rebuildAllLayers(): void {
    rebuildParks();
    rebuildWater();
    rebuildStaticLines();
    rebuildDisplayRoads();
    markShadowDirty();
  }

  /**
   * 所有吃地面 AO 的材质 uniform（地形 / 公园 / 展示道路带）。
   * 每次调用现取，切城重建材质后依然指向新的 IUniform。
   */
  function aoTargets(): AOUniforms[] {
    const targets = [parkAO, displayRoadAO];
    if (terrainMaterial) targets.push(terrainMaterial.ao);
    return targets;
  }

  /** 当前 AO 强度写回全部材质：标准模式 0，展示模式 DISPLAY.aoStrength */
  function updateAOStrength(): void {
    const strength = aoStrengthFor(displayActive, aoData, aoEnabled);
    for (const uniforms of aoTargets()) uniforms.uAOStrength.value = strength;
    for (const uniforms of facadeUniforms) uniforms.uAOStrength.value = strength;
    farAO.uAOStrength.value = strength;
  }

  function aoFor(buildingId: number): number {
    return aoData?.buildingAO[buildingId] ?? 1;
  }

  /** 合并几何按逐栋顶点区间回填 aAO（屋顶也填同一值，由 shader 的 wallness 屏蔽） */
  function fillMergedAO(
    array: Float32Array,
    entries: readonly { buildingId: number; vertexStart: number; vertexCount: number }[],
  ): void {
    for (const entry of entries) {
      array.fill(aoFor(entry.buildingId), entry.vertexStart, entry.vertexStart + entry.vertexCount);
    }
  }

  /** 已存在的几何（切城 / AO 晚于建筑到达）统一回填 aAO，不重建 draw call */
  function refreshBuildingAO(): void {
    for (const group of buildingGroups) {
      const attribute = group.mesh.geometry.getAttribute('aAO') as
        | THREE.InstancedBufferAttribute
        | undefined;
      if (!attribute) continue;
      const array = attribute.array as Float32Array;
      for (let i = 0; i < group.ids.length; i += 1) array[i] = aoFor(group.ids[i]);
      attribute.needsUpdate = true;
    }
    if (osmMesh && osmData) {
      const attribute = osmMesh.geometry.getAttribute('aAO') as THREE.BufferAttribute | undefined;
      if (attribute) {
        fillMergedAO(attribute.array as Float32Array, osmData.entries);
        attribute.needsUpdate = true;
      }
    }
    if (farMesh && farData) {
      const attribute = farMesh.geometry.getAttribute('aAO') as THREE.BufferAttribute | undefined;
      if (attribute) {
        fillMergedAO(attribute.array as Float32Array, farData.entries);
        attribute.needsUpdate = true;
      }
    }
  }

  /** 安装 / 切换烘焙 AO（切城时随资产一起换） */
  function setBakedAO(ao: BakedAO | null): void {
    aoData = ao;
    for (const uniforms of aoTargets()) applyAOToUniforms(uniforms, ao);
    refreshBuildingAO();
    updateAOStrength();
  }

  function setAOEnabled(enabled: boolean): void {
    aoEnabled = enabled;
    updateAOStrength();
  }

  function getAOStats(): AOStats {
    if (!aoData) return { ...EMPTY_AO_STATS, enabled: aoEnabled };
    return {
      enabled: aoEnabled,
      available: true,
      strength: aoStrengthFor(displayActive, aoData, aoEnabled),
      buildings: aoData.buildingAO.length,
      gridSize: aoData.gridSize,
      bytes: aoData.byteLength,
      applied: true,
    };
  }

  /** 展示模式配色：地形 / 公园 / 水系 / 灯光整体切到插画调色板 */
  function applyDisplayLook(): void {
    if (terrainMaterial) {
      const low = displayActive ? DISPLAY.terrainLow : PALETTE.terrainLow;
      const mid = displayActive ? DISPLAY.terrainMid : PALETTE.terrainMid;
      const high = displayActive ? DISPLAY.terrainHigh : PALETTE.terrainHigh;
      terrainMaterial.uniforms.uTerrainLow.value.set(low);
      terrainMaterial.uniforms.uTerrainMid.value.set(mid);
      terrainMaterial.uniforms.uTerrainHigh.value.set(high);
    }
    if (waterMaterial) {
      waterMaterial.uniforms.uDeepColor.value.set(
        displayActive ? DISPLAY.waterDeep : PALETTE.waterDeep,
      );
      waterMaterial.uniforms.uShallowColor.value.set(
        displayActive ? DISPLAY.water : PALETTE.water,
      );
      waterMaterial.uniforms.uFoamColor.value.set(displayActive ? DISPLAY.foam : PALETTE.foam);
    }
    // 公园颜色由重建几何时的顶点色决定（见 rebuildParks），材质基色保持白色
    parkMaterial.color.set(0xffffff);
    // 标准模式的红环是交互标记，不属于展示插画的一部分；推近后会变成巨大的红色圆环
    if (poiRing) poiRing.visible = !displayActive;

    // 展示模式：压低方向光、抬高环境光；方向光阴影只在推近后按距离接回
    sun.intensity = displayActive ? DISPLAY.sunIntensity : LIGHTING.sunIntensity;
    hemi.intensity = displayActive ? DISPLAY.hemiIntensity : LIGHTING.hemiIntensity;
    hemi.color.set(displayActive ? DISPLAY.hemiSky : LIGHTING.hemiSky);
    hemi.groundColor.set(displayActive ? DISPLAY.hemiGround : LIGHTING.hemiGround);
    applyDisplayShadowState();

    updateAOStrength();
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

    terrainMaterial = createTerrainMaterial(fields.near, aoData);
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
    applyDisplayLook();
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

  interface BuildingGroup {
    mesh: THREE.InstancedMesh;
    total: number;
    /** 实例下标 → buildings.bin 记录下标（按材质合批后顺序不同，必须反查） */
    ids: number[];
    /** 每实例原始色调，取消高亮时还原 */
    baseColors: Float32Array;
  }

  let buildingGroups: BuildingGroup[] = [];
  let buildingRecords: readonly BuildingRecord[] = [];
  let landmarkBuildingId: number | null = null;
  /** 记录下标 → 实例位置，高亮时 O(1) 定位 */
  const instanceLookup = new Map<number, { group: number; instance: number }>();
  let pickTiles: PickTile[] = [];
  let currentProfile: QualityProfile | null = null;
  let highlightEnabled = true;
  let highlightedBuildingId: number | null = null;

  /* ----------------------- OSM 近 / 远两档合并几何 ----------------------- */

  /** OSM 真实 footprint：近档合并成 1 个 Mesh / 1 个 draw call */
  let osmMesh: THREE.Mesh | null = null;
  let osmData: OsmGeometry | null = null;
  /** 近档逐顶点 alpha（aFade），按瓦片批量写入 */
  let osmFade: Float32Array | null = null;
  let osmFadeAttr: THREE.BufferAttribute | null = null;
  let osmIndexAttr: THREE.BufferAttribute | null = null;
  let osmIndexArray: Uint32Array | null = null;
  let osmDrawnIds: Uint32Array | null = null;
  let osmBlocks: ReturnType<typeof buildTileBlocks> = [];
  let osmTriangles = 0;

  /** 远档简化体块：程序化矩形 + OSM AABB，合并成 1 个 Mesh / 1 个 draw call */
  let farMesh: THREE.Mesh | null = null;
  let farData: BuildingFarGeometry | null = null;
  let farMaterial: THREE.MeshStandardMaterial | null = null;
  let farColorAttr: THREE.BufferAttribute | null = null;
  let farIndexAttr: THREE.BufferAttribute | null = null;
  let farIndexArray: Uint32Array | null = null;
  let farDrawnIds: Uint32Array | null = null;
  let farBlocks: ReturnType<typeof buildTileBlocks> = [];
  let farTriangles = 0;

  let buildingLod: BuildingLod | null = null;
  let buildingLodEnabled = true;
  let buildingLodStats: BuildingLodStats = { ...EMPTY_BUILDING_LOD_STATS };
  /** 每瓦片顶点区间与字节成本（用于 alpha 批量写入 / 每帧预算） */
  let osmTileVertices: ({ start: number; count: number } | null)[] = [];
  let farTileVertices: ({ start: number; count: number } | null)[] = [];
  let tileIndexBytes = new Float64Array(64);
  let tileAlphaBytes = new Float64Array(64);
  let lodSwitchedThisFrame = false;

  /* ----------------------- 屋顶设备（M8，2 个实例化批次） ----------------------- */

  let roofEquipmentGroup: THREE.Group | null = null;
  let roofEquipmentVisible = true;
  /** 距离回差状态（与画质档位无关，切回 high 时能立刻恢复） */
  let roofEquipmentDistanceVisible = true;
  let roofEquipmentDistance = 0;
  let roofEquipmentStats: RoofEquipmentStats = emptyEquipmentStats();
  /** 方体 / 圆柱两个批次共用的干净材质（不投影，避免阴影 pass 再加 2 DC） */
  let roofEquipmentMaterials: THREE.MeshStandardMaterial[] = [];

  /* ----------------------- 地标精模（近档） ----------------------- */

  interface LandmarkLayerState {
    mesh: THREE.Mesh;
    material: THREE.MeshStandardMaterial;
    definitions: readonly LandmarkDefinition[];
    ranges: Map<string, { start: number; count: number; indexStart: number; indexCount: number }>;
    /** 与 ranges 同序的数组副本，供 faceIndex → 地标反查 */
    rangeList: readonly {
      id: string;
      start: number;
      count: number;
      indexStart: number;
      indexCount: number;
    }[];
    /** 已写入的逐地标 alpha，避免每帧重复上传 */
    applied: Map<string, number>;
    /** 每个地标原始顶点色（rgb），悬停提亮后按它还原 */
    baseRgb: Map<string, Float32Array>;
    /** 每个地标的世界包围球，悬停 / 点击时先做粗筛 */
    bounds: Map<string, { x: number; y: number; z: number; radius: number }>;
    /** 合并几何三角形数（1 次 draw call） */
    triangles: number;
  }

  let landmarkLayer: LandmarkLayerState | null = null;
  let landmarkStats: LandmarkStats = { ...EMPTY_LANDMARK_STATS };
  /** 当前悬停地标（仅展示模式） */
  let hoveredLandmarkId: string | null = null;
  /** 地标聚焦运行时：from → to 的 700ms 机位插值 */
  interface LandmarkFocusRuntime {
    phase: 'focusing' | 'focused' | 'returning';
    id: string;
    titleZh: string;
    from: PoseSample;
    to: PoseSample;
    startedAt: number;
    durationMs: number;
    /** 进入聚焦前的全景机位与缩放区间，返回时原样恢复 */
    panorama: { pose: PoseSample; minDistance: number; maxDistance: number };
  }
  let landmarkFocus: LandmarkFocusRuntime | null = null;
  /** 悬停提亮倍数（线性空间，幅度克制，避免破坏展示配色） */
  const LANDMARK_HOVER_BOOST = 1.22;
  /** 近档时被精模替换的占位建筑记录下标（关档 / 远离时恢复） */
  const hiddenPlaceholders = new Set<number>();

  let osmCount = 0;
  let footprintStats: FootprintStats = { ...EMPTY_FOOTPRINT_STATS };

  function disposeOsm(): void {
    if (osmMesh) {
      scene.remove(osmMesh);
      osmMesh.geometry.dispose();
      osmMesh = null;
    }
    if (farMesh) {
      scene.remove(farMesh);
      farMesh.geometry.dispose();
      farMesh = null;
    }
    farMaterial?.dispose();
    farMaterial = null;
    osmData = null;
    farData = null;
    osmFade = null;
    osmFadeAttr = null;
    osmIndexAttr = null;
    osmIndexArray = null;
    osmDrawnIds = null;
    osmBlocks = [];
    farColorAttr = null;
    farIndexAttr = null;
    farIndexArray = null;
    farDrawnIds = null;
    farBlocks = [];
    buildingLod = null;
    osmTileVertices = [];
    farTileVertices = [];
    tileIndexBytes = new Float64Array(64);
    tileAlphaBytes = new Float64Array(64);
    osmTriangles = 0;
    farTriangles = 0;
    osmCount = 0;
    footprintStats = { ...EMPTY_FOOTPRINT_STATS };
    buildingLodStats = { ...EMPTY_BUILDING_LOD_STATS, enabled: buildingLodEnabled };
  }

  function disposeBuildings(): void {
    for (const group of buildingGroups) {
      scene.remove(group.mesh);
      group.mesh.geometry.dispose();
      group.mesh.dispose();
    }
    buildingGroups = [];
    instanceLookup.clear();
    pickTiles = [];
    highlightedBuildingId = null;
    hiddenPlaceholders.clear();
    disposeOsm();
    disposeRoofEquipment();
  }

  function disposeLandmarks(): void {
    if (landmarkLayer) {
      scene.remove(landmarkLayer.mesh);
      landmarkLayer.mesh.geometry.dispose();
      landmarkLayer.material.dispose();
      landmarkLayer = null;
    }
    hoveredLandmarkId = null;
    landmarkFocus = null;
    hiddenPlaceholders.clear();
    landmarkStats = { ...EMPTY_LANDMARK_STATS };
  }

  /**
   * 近档精模装入场景：同城全部地标合并 1 个几何 / 1 个 draw call。
   * 顶点色带 A 通道，逐地标 alpha 由 updateLandmarkLod 写入。
   */
  function setLandmarks(definitions: readonly LandmarkDefinition[]): void {
    // 切城 / 重建时先清掉聚焦与悬停，避免相机停在旧地标上
    if (landmarkFocus) cancelLandmarkFocus();
    setLandmarkHover(null);
    disposeLandmarks();
    if (definitions.length === 0) return;

    const built = buildLandmarkGeometry(definitions, heightAt);
    if (built.triangles === 0) {
      built.geometry.dispose();
      return;
    }

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.08,
      transparent: true,
      // alpha=1 时等价不透明；过渡带里仍写深度，避免与远档体块穿插
      depthWrite: true,
    });
    material.name = 'landmarks';

    const mesh = new THREE.Mesh(built.geometry, material);
    mesh.name = 'landmarks';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    scene.add(mesh);

    const colorAttribute = built.geometry.getAttribute('color') as THREE.BufferAttribute;
    const colorArray = colorAttribute.array as Float32Array;
    const positionAttribute = built.geometry.getAttribute('position') as THREE.BufferAttribute;

    const ranges = new Map<
      string,
      { start: number; count: number; indexStart: number; indexCount: number }
    >();
    const applied = new Map<string, number>();
    const baseRgb = new Map<string, Float32Array>();
    const bounds = new Map<string, { x: number; y: number; z: number; radius: number }>();

    for (const range of built.ranges) {
      ranges.set(range.id, {
        start: range.start,
        count: range.count,
        indexStart: range.indexStart,
        indexCount: range.indexCount,
      });
      applied.set(range.id, 0);

      // 原始顶点色副本：悬停提亮后可无损还原
      const base = new Float32Array(range.count * 3);
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < range.count; i += 1) {
        const vertex = range.start + i;
        base[i * 3] = colorArray[vertex * 4];
        base[i * 3 + 1] = colorArray[vertex * 4 + 1];
        base[i * 3 + 2] = colorArray[vertex * 4 + 2];
        const x = positionAttribute.getX(vertex);
        const y = positionAttribute.getY(vertex);
        const z = positionAttribute.getZ(vertex);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      baseRgb.set(range.id, base);
      bounds.set(range.id, {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        z: (minZ + maxZ) / 2,
        radius: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2,
      });
    }

    landmarkLayer = {
      mesh,
      material,
      definitions,
      ranges,
      rangeList: built.ranges,
      applied,
      baseRgb,
      bounds,
      triangles: built.triangles,
    };
    updateLandmarkLod();
    markShadowDirty();
  }

  /**
   * 占位体块隐藏 / 恢复：
   * - 程序化盒体走 InstancedMesh 的 aFade（shader 直接 discard）；
   * - OSM footprint 走近档 aFade + 远档顶点色 alpha。
   */
  function setPlaceholderHidden(buildingId: number, hidden: boolean): void {
    const record = buildingRecords[buildingId];
    if (!record) return;

    const location = instanceLookup.get(buildingId);
    if (location) {
      const group = buildingGroups[location.group];
      const attribute = group?.mesh.geometry.getAttribute('aFade') as
        | THREE.InstancedBufferAttribute
        | undefined;
      if (attribute) {
        (attribute.array as Float32Array)[location.instance] = hidden ? 0 : 1;
        attribute.needsUpdate = true;
      }
      return;
    }

    const slot = buildingTileSlotAt(record.x, record.z);
    if (osmFade && osmFadeAttr && osmData) {
      const range = osmData.vertexRanges.get(buildingId);
      if (range) {
        const base = hidden ? 0 : (buildingLod?.getAlpha(slot) ?? 1);
        osmFade.fill(base, range.start, range.start + range.count);
        osmFadeAttr.addUpdateRange(range.start, range.count);
        osmFadeAttr.needsUpdate = true;
      }
    }
    if (farData && farColorAttr) {
      const range = farData.vertexRanges.get(buildingId);
      if (range) {
        const base = hidden ? 0 : 1 - (buildingLod?.getAlpha(slot) ?? 1);
        for (let i = range.start; i < range.start + range.count; i += 1) {
          farData.colors[i * 4 + 3] = base;
        }
        farColorAttr.addUpdateRange(range.start * 4, range.count * 4);
        farColorAttr.needsUpdate = true;
      }
    }
  }

  /** 建筑 LOD 写 alpha 后，占用同一段顶点缓冲的占位隐藏需要重新压回 0 */
  function reapplyHiddenPlaceholders(): void {
    for (const buildingId of hiddenPlaceholders) setPlaceholderHidden(buildingId, true);
  }

  /**
   * 每帧推进地标 LOD：
   * - 距离按桥轴线段 / 点锚点计算；
   * - 展示模式常驻不透明（全景也能看见 / 悬停 / 拾取），标准模式仍按 410–560m 曲线淡入；
   * - alpha > 0.98 时隐藏占位体块（展示模式全景同样隐藏，避免精模与占位体块重复渲染）；
   * - 整城只有 1 个合并 mesh，draw call 至多 +1。
   */
  function updateLandmarkLod(): void {
    const layer = landmarkLayer;
    if (!layer) return;

    const attribute = layer.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const colors = attribute.array as Float32Array;
    const cameraEast = camera.position.x;
    const cameraNorth = -camera.position.z;
    const near = buildingLod?.nearDistance ?? BUILDING_LOD.nearDistanceMeters;
    const items: LandmarkStats['items'] = [];
    let visible = 0;
    let maxAlpha = 0;
    let changed = false;

    attribute.clearUpdateRanges();
    for (const definition of layer.definitions) {
      const range = layer.ranges.get(definition.id);
      if (!range) continue;
      const distance = landmarkDistance(definition, cameraEast, cameraNorth);
      const alpha = landmarkAlphaForMode(distance, near, buildingLodEnabled, displayActive);
      const previous = layer.applied.get(definition.id) ?? 0;
      if (Math.abs(previous - alpha) > 1e-6) {
        for (let i = range.start; i < range.start + range.count; i += 1) {
          colors[i * 4 + 3] = alpha;
        }
        attribute.addUpdateRange(range.start * 4, range.count * 4);
        layer.applied.set(definition.id, alpha);
        changed = true;
      }

      const isVisible = alpha > 0.001;
      if (isVisible) visible += 1;
      maxAlpha = Math.max(maxAlpha, alpha);
      items.push({ id: definition.id, kind: definition.kind, distance, alpha, visible: isVisible });

      // 桥：占位红线与精模互补淡出，近档不出现两套桥
      if (definition.kind === 'bridge' && staticLines) {
        const ranges = bridgeLineRanges.get(definition.titleZh);
        const lineAlpha = 1 - alpha;
        const previousLine = bridgeLineApplied.get(definition.id) ?? 1;
        if (ranges && Math.abs(previousLine - lineAlpha) > 1e-6) {
          const attribute = staticLines.geometry.getAttribute('color') as THREE.BufferAttribute;
          const colorArray = attribute.array as Float32Array;
          for (const range of ranges) {
            for (let i = range.start; i < range.start + range.count; i += 1) {
              colorArray[i * 4 + 3] = lineAlpha;
            }
            attribute.addUpdateRange(range.start * 4, range.count * 4);
          }
          attribute.needsUpdate = true;
          bridgeLineApplied.set(definition.id, lineAlpha);
        }
      }

      const placeholderId = definition.placeholderBuildingId;
      if (placeholderId !== null && placeholderId !== undefined) {
        const shouldHide = alpha > 0.98;
        if (shouldHide !== hiddenPlaceholders.has(placeholderId)) {
          if (shouldHide) hiddenPlaceholders.add(placeholderId);
          else hiddenPlaceholders.delete(placeholderId);
          setPlaceholderHidden(placeholderId, shouldHide);
        }
      }
    }

    if (changed) attribute.needsUpdate = true;
    // 建筑 LOD 若在本帧改写了同一瓦片的 alpha，占位隐藏需要重新写回 0
    if (hiddenPlaceholders.size > 0 && (buildingLodStats.alphaBytes > 0 || lodSwitchedThisFrame)) {
      reapplyHiddenPlaceholders();
    }

    layer.mesh.visible = visible > 0;
    const castShadow = maxAlpha > 0.5;
    if (layer.mesh.castShadow !== castShadow) {
      layer.mesh.castShadow = castShadow;
      markShadowDirty();
    }
    landmarkStats = {
      count: layer.definitions.length,
      visible,
      drawCalls: visible > 0 ? 1 : 0,
      triangles: layer.triangles,
      maxAlpha,
      hiddenPlaceholders: hiddenPlaceholders.size,
      items,
    };
  }

  /* ----------------------- 屋顶设备（M8） ----------------------- */

  function disposeRoofEquipment(): void {
    if (roofEquipmentGroup) {
      scene.remove(roofEquipmentGroup);
      for (const child of roofEquipmentGroup.children) {
        if (child instanceof THREE.InstancedMesh) child.geometry.dispose();
      }
      roofEquipmentGroup.clear();
      roofEquipmentGroup = null;
    }
    for (const material of roofEquipmentMaterials) material.dispose();
    roofEquipmentMaterials = [];
    roofEquipmentVisible = true;
    roofEquipmentDistanceVisible = true;
    roofEquipmentDistance = 0;
    roofEquipmentStats = emptyEquipmentStats();
  }

  /** 5 个面的单位方体（去掉埋进屋顶的底面），枢轴在底面中心 */
  function createEquipmentBoxGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const index = geometry.getIndex();
    if (index) {
      const source = index.array;
      // BoxGeometry 面序：+X / -X / +Y / -Y / +Z / -Z，每面 6 个索引；跳过 -Y
      const kept = new Uint16Array(source.length - 6);
      kept.set(source.subarray(0, 18), 0);
      kept.set(source.subarray(24), 18);
      geometry.setIndex(new THREE.BufferAttribute(kept, 1));
    }
    geometry.translate(0, 0.5, 0);
    return geometry;
  }

  /** 6 边圆柱单位模板：侧面 + 顶盖，不含底面（18 个三角形），枢轴在底面中心 */
  function createEquipmentCylinderGeometry(segments = 6): THREE.BufferGeometry {
    const source = new THREE.CylinderGeometry(0.5, 0.5, 1, segments, 1, false);
    const index = source.getIndex();
    const position = source.getAttribute('position');
    if (index && position) {
      const kept: number[] = [];
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i);
        const b = index.getX(i + 1);
        const c = index.getX(i + 2);
        const bottom =
          position.getY(a) < -0.499 && position.getY(b) < -0.499 && position.getY(c) < -0.499;
        if (!bottom) kept.push(a, b, c);
      }
      source.setIndex(kept);
    }
    source.translate(0, 0.5, 0);
    return source;
  }

  /** 装入屋顶设备：方体类（楼梯间 / 空调）与圆柱类（水箱）各 1 个 InstancedMesh */
  function setRoofEquipment(build: RoofEquipmentBuild): void {
    disposeRoofEquipment();
    roofEquipmentStats = { ...build.stats };
    if (build.boxes.length === 0 && build.cylinders.length === 0) return;

    const group = new THREE.Group();
    group.name = 'roof-equipment';
    const boxMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.12,
    });
    boxMaterial.name = 'roof-equipment-box';
    const cylinderMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.68,
      metalness: 0.2,
    });
    cylinderMaterial.name = 'roof-equipment-cylinder';
    roofEquipmentMaterials = [boxMaterial, cylinderMaterial];

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    const addBatch = (
      instances: readonly RoofEquipmentInstance[],
      geometry: THREE.BufferGeometry,
      material: THREE.MeshStandardMaterial,
    ): void => {
      if (instances.length === 0) {
        geometry.dispose();
        return;
      }
      const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      // 设备不投影：阴影 pass 会为每个批次再记一次 draw call，而 1–3m 的箱体
      // 在 500m 外阴影不足 1 像素，性能收益远大于观感损失
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      instances.forEach((item, index) => {
        dummy.position.set(item.east, item.baseY + item.height / 2, -item.north);
        dummy.rotation.set(0, item.rotation, 0);
        dummy.scale.set(item.width, item.height, item.depth);
        dummy.updateMatrix();
        mesh.setMatrixAt(index, dummy.matrix);
        color.setRGB(item.color[0], item.color[1], item.color[2]);
        mesh.setColorAt(index, color);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      group.add(mesh);
    };

    addBatch(build.boxes, createEquipmentBoxGeometry(), boxMaterial);
    addBatch(build.cylinders, createEquipmentCylinderGeometry(6), cylinderMaterial);

    roofEquipmentGroup = group;
    roofEquipmentVisible = true;
    group.visible = true;
    scene.add(group);
    updateRoofEquipmentLod();
  }

  /** 设备整组显隐：每帧只比较一次距离，>1200m 隐藏、回到 1080m 内才显示 */
  function updateRoofEquipmentLod(): void {
    roofEquipmentDistance = camera.position.distanceTo(controls.target);
    // 距离回差独立记状态，切画质档位不会把 1200m 的迟滞“卡”在隐藏侧
    roofEquipmentDistanceVisible = roofEquipmentDistanceVisible
      ? roofEquipmentDistance <= ROOF_DETAIL.equipmentHideDistanceM
      : roofEquipmentDistance <= ROOF_DETAIL.equipmentShowDistanceM;
    // 屋顶设备是 high 档细节：mid / low 直接省 2 个批次，女儿墙仍在近档合并几何里
    const tierAllows = currentProfile?.tier === 'high';
    const wanted = tierAllows && roofEquipmentDistanceVisible;
    if (roofEquipmentGroup && wanted !== roofEquipmentVisible) {
      roofEquipmentVisible = wanted;
      roofEquipmentGroup.visible = wanted;
    }
  }

  function getRoofDetailStats(): RoofDetailStats {
    const visible = roofEquipmentGroup !== null && roofEquipmentVisible;
    const drawCalls =
      visible && roofEquipmentGroup
        ? roofEquipmentGroup.children.filter((child) => child.visible).length
        : 0;
    return {
      ...roofEquipmentStats,
      parapetBuildings: footprintStats.parapetBuildings,
      parapetTriangles: footprintStats.parapetTriangles,
      visible,
      distance: roofEquipmentDistance,
      hideDistanceM: ROOF_DETAIL.equipmentHideDistanceM,
      showDistanceM: ROOF_DETAIL.equipmentShowDistanceM,
      equipmentDrawCalls: drawCalls,
    };
  }

  function setBuildings(chunk: BuildingChunk, footprints?: FootprintChunk): void {
    disposeBuildings();
    buildingRecords = chunk.records;
    const footprintMap = new Map<number, FootprintRecord>(
      footprints?.records.map((item) => [item.buildingId, item] as const) ?? [],
    );
    const footprintIds = new Set<number>(footprintMap.keys());
    osmCount = footprintIds.size;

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
    landmarkBuildingId = landmarkIndex >= 0 ? landmarkIndex : null;

    interface BuildingEntry {
      id: number;
      record: BuildingRecord;
      baseY: number;
      groundY: number;
      topY: number;
      /** 立面 / 屋顶材质分配（地标强制玻璃幕墙） */
      assignment: ReturnType<typeof assignBuildingMaterials>;
    }

    const grouped: BuildingEntry[][] = [];
    chunk.records.forEach((record, index) => {
      if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) return;
      // OSM 锚点走真实 footprint 合并网格，不再进 InstancedMesh
      if (footprintIds.has(index)) return;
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
      // 地形贴合：四角 + 中心采样，基座取最低点，墙体向下延伸出裙边
      const fit = fitRectangle(record, heightAt);
      const assignment = assignBuildingMaterials(
        {
          x: record.x,
          z: record.z,
          width: record.width,
          depth: record.depth,
          height: record.height,
          materialId: record.materialId,
        },
        { landmark: index === landmarkIndex },
      );
      (grouped[materialIndex] ??= []).push({
        id: index,
        record,
        baseY: fit.baseY,
        groundY: fit.groundY,
        topY: fit.topY,
        assignment,
      });
    });

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    grouped.forEach((entries, materialIndex) => {
      if (!entries || entries.length === 0) return;
      // 每个批次克隆一份几何，用来挂逐实例的基座高度（裙房从本栋地面起算）
      const geometry = boxGeometry.clone();
      const baseYs = new Float32Array(entries.length);
      geometry.setAttribute('aBaseY', new THREE.InstancedBufferAttribute(baseYs, 1));
      // 逐实例 alpha：程序化盒体近 / 远档同尺寸，恒为 1；保留属性供 shader 统一裁切
      const fades = new Float32Array(entries.length).fill(1);
      geometry.setAttribute('aFade', new THREE.InstancedBufferAttribute(fades, 1));
      // 逐实例立面 AO：楼栋越密集越暗，屋顶由 shader 的 wallness 自动跳过
      const aoValues = new Float32Array(entries.length);
      for (let index = 0; index < entries.length; index += 1) {
        aoValues[index] = aoFor(entries[index].id);
      }
      geometry.setAttribute('aAO', new THREE.InstancedBufferAttribute(aoValues, 1));
      // 逐实例立面 / 屋顶材质编号：同一批次里也能分出玻璃幕墙、石材、砖混与屋顶做法
      const facadeTypes = new Float32Array(entries.length);
      const roofTypes = new Float32Array(entries.length);
      for (let index = 0; index < entries.length; index += 1) {
        facadeTypes[index] = entries[index].assignment.facadeIndex;
        roofTypes[index] = entries[index].assignment.roofIndex;
      }
      geometry.setAttribute('aFacadeType', new THREE.InstancedBufferAttribute(facadeTypes, 1));
      geometry.setAttribute('aRoofType', new THREE.InstancedBufferAttribute(roofTypes, 1));
      const mesh = new THREE.InstancedMesh(geometry, buildingMaterials[materialIndex], entries.length);
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      const ids: number[] = new Array(entries.length);
      const baseColors = new Float32Array(entries.length * 3);

      entries.forEach((entry, index) => {
        const { record, baseY, groundY, topY } = entry;
        baseYs[index] = groundY;
        ids[index] = entry.id;
        instanceLookup.set(entry.id, { group: buildingGroups.length, instance: index });

        dummy.position.set(record.x, baseY, record.z);
        dummy.rotation.set(0, record.rotation, 0);
        dummy.scale.set(record.width, topY - baseY, record.depth);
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
        baseColors[index * 3] = r;
        baseColors[index * 3 + 1] = g;
        baseColors[index * 3 + 2] = b;
      });

      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      (geometry.getAttribute('aBaseY') as THREE.InstancedBufferAttribute).needsUpdate = true;
      scene.add(mesh);
      buildingGroups.push({
        mesh,
        total: entries.length,
        ids,
        baseColors,
      });
    });

    // OSM 锚点 + 程序化盒体：近 / 远两套合并几何，按 500m 瓦片切档
    if (footprints && footprints.records.length > 0) {
      // 按瓦片排序：同瓦片的建筑在顶点 / 索引数组里连续，切档可以整段拷贝
      const orderedIds = sortBuildingRecordIds(chunk.records);
      const orderedFootprints = orderedIds.flatMap((id) => {
        const item = footprintMap.get(id);
        return item ? [item] : [];
      });

      /* ------------------------- 近档：真实 footprint ------------------------- */
      // 女儿墙并入近档合并几何：OSM 建筑绕真实轮廓，程序化盒体绕矩形；
      // 地标占位体块跳过（精模会替换它，避免女儿墙浮在精模内部）
      const data = buildOsmGeometry(orderedFootprints, chunk.records, heightAt, DSM_URBAN_OFFSET_M, {
        orderedIds,
        parapetSpec: parapetSpecFor,
        excludeParapetIds:
          landmarkIndex >= 0 ? new Set<number>([landmarkIndex]) : undefined,
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      geometry.setAttribute('aBaseY', new THREE.BufferAttribute(data.baseYs, 1));
      const osmAO = new Float32Array(data.positions.length / 3).fill(1);
      fillMergedAO(osmAO, data.entries);
      geometry.setAttribute('aAO', new THREE.BufferAttribute(osmAO, 1));
      // 逐顶点材质编号：墙 / 屋顶在构建时已按逐栋分配写好，shader 用 wallness 区分
      geometry.setAttribute('aFacadeType', new THREE.BufferAttribute(data.facadeTypes, 1));
      geometry.setAttribute('aRoofType', new THREE.BufferAttribute(data.roofTypes, 1));

      osmFade = new Float32Array(data.positions.length / 3).fill(1);
      osmFadeAttr = new THREE.BufferAttribute(osmFade, 1);
      osmFadeAttr.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('aFade', osmFadeAttr);

      osmIndexArray = new Uint32Array(data.indices.length);
      osmDrawnIds = new Uint32Array(data.triangleBuildingIds.length);
      osmIndexAttr = new THREE.BufferAttribute(osmIndexArray, 1);
      osmIndexAttr.setUsage(THREE.DynamicDrawUsage);
      geometry.setIndex(osmIndexAttr);
      geometry.setDrawRange(0, 0);
      geometry.computeBoundingSphere();

      osmMesh = new THREE.Mesh(geometry, buildingMaterials[0]);
      osmMesh.castShadow = true;
      osmMesh.receiveShadow = true;
      osmMesh.matrixAutoUpdate = false;
      osmMesh.name = 'osm-footprints';
      osmMesh.visible = false;
      scene.add(osmMesh);

      osmData = data;
      osmBlocks = buildTileBlocks(
        data.entries.map((entry) => ({
          ...entry,
          slot: buildingTileSlotAt(
            chunk.records[entry.buildingId].x,
            chunk.records[entry.buildingId].z,
          ),
        })),
        data.indices,
        data.triangleBuildingIds,
        64,
      );
      osmTileVertices = new Array(64).fill(null);
      for (const block of osmBlocks) {
        if (block) osmTileVertices[block.slot] = { start: block.vertexStart, count: block.vertexCount };
      }

      footprintStats = {
        count: data.stats.buildings,
        sourceVertices: footprints.vertexCount,
        meshVertices: data.stats.vertices,
        triangles: data.stats.triangles,
        bytes: footprints.byteLength,
        drawCalls: 1,
        maxReliefM: Math.max(0, data.stats.maxReliefM),
        slopeBuildingId: data.stats.slopeBuildingId,
        slopeEast: data.stats.slopeEast,
        slopeNorth: data.stats.slopeNorth,
        slopeReliefM: data.stats.slopeReliefM,
        maxGapM: data.stats.maxGapM,
        dsmOffsetM: DSM_URBAN_OFFSET_M,
        parapetBuildings: data.stats.parapetBuildings,
        parapetTriangles: data.stats.parapetTriangles,
      };

      /* --------------------- 远档：AABB 简化体块 --------------------- */
      // 只简化 OSM footprint：程序化建筑按需求「保留矩形尺寸」，近 / 远同体量，
      // 仍由 InstancedMesh 绘制（避免远档重复一套盒体、也避免档位裁剪时内容跳变）。
      const osmOrderedIds = orderedIds.filter((id) => footprintMap.has(id));
      const far = buildBuildingFarGeometry(chunk.records, footprintMap, heightAt, osmOrderedIds);
      const farGeo = new THREE.BufferGeometry();
      farGeo.setAttribute('position', new THREE.BufferAttribute(far.positions, 3));
      farGeo.setAttribute('normal', new THREE.BufferAttribute(far.normals, 3));
      farGeo.setAttribute('aBaseY', new THREE.BufferAttribute(far.baseYs, 1));
      const farAOAttr = new Float32Array(far.positions.length / 3).fill(1);
      fillMergedAO(farAOAttr, far.entries);
      farGeo.setAttribute('aAO', new THREE.BufferAttribute(farAOAttr, 1));
      farColorAttr = new THREE.BufferAttribute(far.colors, 4);
      farColorAttr.setUsage(THREE.DynamicDrawUsage);
      farGeo.setAttribute('color', farColorAttr);

      farIndexArray = new Uint32Array(far.indices.length);
      farDrawnIds = new Uint32Array(far.triangleBuildingIds.length);
      farIndexAttr = new THREE.BufferAttribute(farIndexArray, 1);
      farIndexAttr.setUsage(THREE.DynamicDrawUsage);
      farGeo.setIndex(farIndexAttr);
      farGeo.setDrawRange(0, 0);
      farGeo.computeBoundingSphere();

      farMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        transparent: true,
        // alpha 1 时等价不透明；过渡带里写深度，保证远档体块之间前后遮挡正确
        depthWrite: true,
        roughness: 0.88,
        metalness: 0.03,
      });
      farMaterial.name = 'building-far';
      // 远档体块也吃烘焙 AO：按面法线判墙面（屋顶跳过），近地面向上渐变
      farMaterial.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, farAO);
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            `#include <common>
attribute float aAO;
attribute float aBaseY;
varying float vAOAO;
varying float vFarLocalH;
varying float vFarWallness;`,
          )
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
  vAOAO = aAO;
  vFarLocalH = max( ( modelMatrix * vec4( transformed, 1.0 ) ).y - aBaseY, 0.0 );
  vFarWallness = 1.0 - smoothstep( 0.35, 0.65, abs( normal.y ) );`,
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
varying float vAOAO;
varying float vFarLocalH;
varying float vFarWallness;
${FACADE_AO_GLSL}`,
          )
          .replace(
            '#include <color_fragment>',
            '#include <color_fragment>\ndiffuseColor.rgb *= bakedFacadeAO( vFarLocalH, vFarWallness );',
          );
      };
      farMaterial.customProgramCacheKey = () => 'building-far-ao-v1';

      farMesh = new THREE.Mesh(farGeo, farMaterial);
      farMesh.castShadow = true;
      farMesh.receiveShadow = true;
      farMesh.matrixAutoUpdate = false;
      farMesh.name = 'buildings-far';
      farMesh.renderOrder = 1;
      farMesh.visible = false;
      scene.add(farMesh);

      farData = far;
      farBlocks = buildTileBlocks(
        far.entries.map((entry) => ({
          ...entry,
          slot: buildingTileSlotAt(
            chunk.records[entry.buildingId].x,
            chunk.records[entry.buildingId].z,
          ),
        })),
        far.indices,
        far.triangleBuildingIds,
        64,
      );
      farTileVertices = new Array(64).fill(null);
      for (const block of farBlocks) {
        if (block) farTileVertices[block.slot] = { start: block.vertexStart, count: block.vertexCount };
      }

      // 每瓦片的切换 / alpha 成本：切档预算与 alpha 预算都按它估算
      for (let slot = 0; slot < 64; slot += 1) {
        tileIndexBytes[slot] =
          (osmBlocks[slot]?.indexCount ?? 0) * 4 + (farBlocks[slot]?.indexCount ?? 0) * 4;
        tileAlphaBytes[slot] =
          (osmTileVertices[slot]?.count ?? 0) * 4 + (farTileVertices[slot]?.count ?? 0) * 16;
      }

      buildingLod = new BuildingLod(createBuildingLodTiles(), {
        indexBytes: (slot) => tileIndexBytes[slot] ?? 0,
        alphaBytes: (slot) => tileAlphaBytes[slot] ?? 0,
      });
      buildingLod.setEnabled(buildingLodEnabled);
      updateBuildingLod();
    }

    // 屋顶设备：只给屋顶 ≥150m² 且 ≥15m 的建筑，固定种子布局；
    // 方体类 / 圆柱类各合并成 1 个 InstancedMesh（最多 2 个批次）
    setRoofEquipment(
      buildRoofEquipment({
        records: chunk.records,
        footprints: footprintMap,
        heightAt,
        excludeIds: landmarkIndex >= 0 ? new Set<number>([landmarkIndex]) : undefined,
      }),
    );

    // 500m 瓦片 AABB 粗筛索引（与地形 LOD 瓦片同尺寸）
    pickTiles = buildPickTiles(
      chunk.records.map((record, id) => ({
        id,
        x: record.x,
        z: record.z,
        width: record.width,
        depth: record.depth,
        height: record.height,
        rotation: record.rotation,
        baseY: heightAt(record.x, record.z) - 1,
      })),
    );

    applyInstanceLimit();
    parkLayout = null;
    queueParkRebuild();
    markShadowDirty();
  }

  /* ------------------------- 建筑 LOD（500m 瓦片） ------------------------- */

  /**
   * 把活跃瓦片的索引块压紧进动态索引缓冲：只有参与绘制的瓦片占三角形，
   * 同时同步 faceIndex → buildingId 映射（拾取用）。
   */
  function packLayer(
    blocks: ReturnType<typeof buildTileBlocks>,
    activeSlots: readonly number[],
    indexArray: Uint32Array,
    drawnIds: Uint32Array,
    geometry: THREE.BufferGeometry,
    mesh: THREE.Mesh,
    indexAttr: THREE.BufferAttribute,
  ): { bytes: number; triangles: number } {
    const packed = packTileBlocks(blocks, activeSlots, indexArray, drawnIds);
    indexAttr.clearUpdateRanges();
    if (packed.bytes > 0) {
      indexAttr.addUpdateRange(0, packed.bytes / 4);
      indexAttr.needsUpdate = true;
    }
    geometry.setDrawRange(0, packed.bytes / 4);
    mesh.visible = packed.triangles > 0;
    return packed;
  }

  /**
   * 每帧推进建筑 LOD：带滞回的瓦片层级 + 410–560m 的 alpha 过渡。
   * 成员切换受 ≤1.5MB / ≤6ms 预算约束；alpha 按瓦片批量写顶点属性。
   */
  function updateBuildingLod(): void {
    const started = performance.now();
    if (
      !buildingLod ||
      !osmMesh ||
      !farMesh ||
      !osmIndexArray ||
      !osmDrawnIds ||
      !farIndexArray ||
      !farDrawnIds ||
      !osmIndexAttr ||
      !farIndexAttr ||
      !osmFadeAttr
    ) {
      return;
    }

    const tick = buildingLod.tick(camera.position.x, -camera.position.z);
    let rebuildBytes = 0;
    if (tick.membershipChanged) {
      const near = packLayer(
        osmBlocks,
        tick.activeNear,
        osmIndexArray,
        osmDrawnIds,
        osmMesh.geometry,
        osmMesh,
        osmIndexAttr,
      );
      const far = packLayer(
        farBlocks,
        tick.activeFar,
        farIndexArray,
        farDrawnIds,
        farMesh.geometry,
        farMesh,
        farIndexAttr,
      );
      osmTriangles = near.triangles;
      farTriangles = far.triangles;
      rebuildBytes = near.bytes + far.bytes;
      lodSwitchedThisFrame = true;
      markShadowDirty();
    }

    if (tick.alphaSlots.length > 0 && osmFade && farData && farColorAttr) {
      osmFadeAttr.clearUpdateRanges();
      farColorAttr.clearUpdateRanges();
      for (const slot of tick.alphaSlots) {
        const alpha = buildingLod.alphas[slot];
        const nearRange = osmTileVertices[slot];
        if (nearRange && nearRange.count > 0) {
          osmFade.fill(alpha, nearRange.start, nearRange.start + nearRange.count);
          osmFadeAttr.addUpdateRange(nearRange.start, nearRange.count);
        }
        const farRange = farTileVertices[slot];
        if (farRange && farRange.count > 0) {
          const colors = farData.colors;
          for (let i = farRange.start; i < farRange.start + farRange.count; i += 1) {
            colors[i * 4 + 3] = 1 - alpha;
          }
          farColorAttr.addUpdateRange(farRange.start * 4, farRange.count * 4);
        }
      }
      osmFadeAttr.needsUpdate = true;
      farColorAttr.needsUpdate = true;
    }

    // 程序化建筑近 / 远同体量，批次常驻；这里只统计可见批次数（HUD / 报告）
    const visibleBatches = buildingGroups.filter(
      (group) => group.mesh.visible && group.mesh.count > 0,
    ).length;

    const elapsed = performance.now() - started;
    const previous = buildingLodStats;
    buildingLodStats = {
      enabled: buildingLod.enabled,
      level: !buildingLod.enabled
        ? 'off'
        : tick.nearTiles === 64
          ? 'near'
          : tick.nearTiles === 0
            ? 'far'
            : 'mixed',
      nearTiles: tick.nearTiles,
      farTiles: tick.farTiles,
      activeNear: tick.activeNear.length,
      activeFar: tick.activeFar.length,
      nearTriangles: osmTriangles,
      farTriangles,
      nearDrawCalls: osmMesh.visible ? 1 : 0,
      farDrawCalls: farMesh.visible ? 1 : 0,
      instancedBatches: visibleBatches,
      toggled: tick.toggled,
      deferred: tick.deferred,
      bytes: tick.bytes,
      alphaBytes: tick.alphaBytes,
      rebuildBytes,
      elapsedMs: elapsed,
      lastSwitchMs: tick.membershipChanged ? elapsed : previous.lastSwitchMs,
      lastSwitchFrameMs: previous.lastSwitchFrameMs,
    };
  }

  /* --------------------------- 拾取 / 高亮 --------------------------- */

  const pickRaycaster = new THREE.Raycaster();
  const pickNdc = new THREE.Vector2();
  const pickCandidates = new Set<number>();
  let lastPickMs: number | null = null;
  const highlightColor = new THREE.Color();

  function writeInstanceColor(group: BuildingGroup, instance: number, boosted: boolean): void {
    const index = instance * 3;
    const base = group.baseColors;
    const color = boosted
      ? brightenColor({ r: base[index], g: base[index + 1], b: base[index + 2] })
      : { r: base[index], g: base[index + 1], b: base[index + 2] };
    group.mesh.setColorAt(instance, highlightColor.setRGB(color.r, color.g, color.b));
    if (group.mesh.instanceColor) group.mesh.instanceColor.needsUpdate = true;
  }

  /** OSM 合并网格的高亮：只改该栋对应的顶点色区间，不重建几何 */
  function writeOsmColor(buildingId: number, boosted: boolean): void {
    if (!osmMesh || !osmData) return;
    const range = osmData.vertexRanges.get(buildingId);
    if (!range) return;
    const attribute = osmMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    const base = osmData.baseColors;
    for (let offset = range.start * 3; offset < (range.start + range.count) * 3; offset += 3) {
      const color = boosted
        ? brightenColor({ r: base[offset], g: base[offset + 1], b: base[offset + 2] })
        : { r: base[offset], g: base[offset + 1], b: base[offset + 2] };
      array[offset] = color.r;
      array[offset + 1] = color.g;
      array[offset + 2] = color.b;
    }
    attribute.needsUpdate = true;
  }

  /** 远档合并网格的高亮：只改该栋对应的 rgba 顶点色，不动 alpha 通道 */
  function writeFarColor(buildingId: number, boosted: boolean): void {
    if (!farMesh || !farData) return;
    const range = farData.vertexRanges.get(buildingId);
    if (!range) return;
    const attribute = farMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    const base = farData.baseColors;
    for (let i = range.start; i < range.start + range.count; i += 1) {
      const offset = i * 4;
      const color = boosted
        ? brightenColor({ r: base[offset], g: base[offset + 1], b: base[offset + 2] })
        : { r: base[offset], g: base[offset + 1], b: base[offset + 2] };
      array[offset] = color.r;
      array[offset + 1] = color.g;
      array[offset + 2] = color.b;
    }
    attribute.needsUpdate = true;
  }

  function applyHighlightColor(buildingId: number | null, boosted: boolean): void {
    if (buildingId === null) return;
    const location = instanceLookup.get(buildingId);
    if (location) {
      const group = buildingGroups[location.group];
      if (!group) return;
      writeInstanceColor(group, location.instance, boosted);
      return;
    }
    writeOsmColor(buildingId, boosted);
    writeFarColor(buildingId, boosted);
  }

  function setHighlight(buildingId: number | null): void {
    if (buildingId === highlightedBuildingId) return;
    if (highlightedBuildingId !== null) applyHighlightColor(highlightedBuildingId, false);
    highlightedBuildingId = buildingId;
    if (highlightEnabled) applyHighlightColor(buildingId, true);
  }

  function setHighlightEnabled(enabled: boolean): void {
    if (enabled === highlightEnabled) return;
    highlightEnabled = enabled;
    applyHighlightColor(highlightedBuildingId, enabled);
  }

  /**
   * 屏幕拾取：像素 → NDC → 射线 → 500m 瓦片 AABB 粗筛 → InstancedMesh / OSM 合并网格 raycast。
   * OSM 网格用 faceIndex → buildingId 映射命中；耗时记录在 lastPickMs 供 HUD / 冒烟断言。
   */
  function pickBuilding(clientX: number, clientY: number): number | null {
    if (isFlying()) return null;
    const startedAt = performance.now();

    const rect = canvas.getBoundingClientRect();
    const ndc = screenToNdc(clientX, clientY, {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
    pickRaycaster.setFromCamera(pickNdc.set(ndc.x, ndc.y), camera);

    queryPickCandidates(pickTiles, pickRaycaster.ray, pickCandidates);
    let result: number | null = null;

    if (pickCandidates.size > 0) {
      const meshes: THREE.Object3D[] = buildingGroups
        .filter((group) => group.mesh.count > 0 && group.mesh.visible)
        .map((group) => group.mesh);
      // 近 / 远档各 1 个合并网格；faceIndex 映射到「当前绘制顺序」的 buildingId
      if (osmMesh && osmMesh.visible) meshes.push(osmMesh);
      if (farMesh && farMesh.visible) meshes.push(farMesh);
      const hits = pickRaycaster.intersectObjects(meshes, false);
      for (const hit of hits) {
        if (hit.object === osmMesh) {
          const id = osmDrawnIds?.[hit.faceIndex ?? -1];
          if (id === undefined || !pickCandidates.has(id)) continue;
          result = id;
          break;
        }
        if (hit.object === farMesh) {
          const id = farDrawnIds?.[hit.faceIndex ?? -1];
          if (id === undefined || !pickCandidates.has(id)) continue;
          result = id;
          break;
        }
        const group = buildingGroups.find((item) => item.mesh === hit.object);
        if (!group) continue;
        const id = resolveInstanceId(hit.instanceId, group.ids, group.mesh.count);
        if (id === null || !pickCandidates.has(id)) continue;
        result = id;
        break;
      }
    }

    lastPickMs = performance.now() - startedAt;
    return result;
  }

  /* ----------------------- 地标拾取 / 悬停 / 聚焦 ----------------------- */

  const landmarkPickSphere = new THREE.Sphere();
  const LANDMARK_PICK_MIN_ALPHA = 0.35;

  function currentPose(): PoseSample {
    return {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z,
      targetX: controls.target.x,
      targetY: controls.target.y,
      targetZ: controls.target.z,
    };
  }

  function writePose(pose: PoseSample): void {
    camera.position.set(pose.x, pose.y, pose.z);
    controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
  }

  function isLandmarkFocusAnimating(): boolean {
    return landmarkFocus !== null && landmarkFocus.phase !== 'focused';
  }

  function getLandmarkFocus(): LandmarkFocusState {
    const distance = camera.position.distanceTo(controls.target);
    const runtime = landmarkFocus;
    if (!runtime) {
      return { phase: 'idle', id: null, titleZh: null, progress: 0, distance };
    }
    const progress =
      runtime.phase === 'focused'
        ? 1
        : focusProgress(runtime.startedAt, performance.now(), runtime.durationMs);
    return {
      phase: runtime.phase,
      id: runtime.id,
      titleZh: runtime.titleZh,
      progress,
      distance,
    };
  }

  /** 只改该地标区间的顶点色 rgb，不新增 draw call / 材质；alpha 通道留给 LOD */
  function applyLandmarkHighlight(id: string, boosted: boolean): void {
    const layer = landmarkLayer;
    const range = layer?.ranges.get(id);
    const base = layer?.baseRgb.get(id);
    if (!layer || !range || !base) return;

    const attribute = layer.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const colors = attribute.array as Float32Array;
    const boost = boosted ? LANDMARK_HOVER_BOOST : 1;
    for (let i = 0; i < range.count; i += 1) {
      const target = i * 4;
      const source = i * 3;
      colors[target] = Math.min(1, base[source] * boost);
      colors[target + 1] = Math.min(1, base[source + 1] * boost);
      colors[target + 2] = Math.min(1, base[source + 2] * boost);
    }
    attribute.addUpdateRange(range.start * 4, range.count * 4);
    attribute.needsUpdate = true;
  }

  function setLandmarkHover(id: string | null): void {
    const next = id !== null && landmarkLayer?.ranges.has(id) ? id : null;
    if (next === hoveredLandmarkId) return;
    if (hoveredLandmarkId) applyLandmarkHighlight(hoveredLandmarkId, false);
    hoveredLandmarkId = next;
    if (next) applyLandmarkHighlight(next, true);
  }

  /** 该地标当前是否足够可见（LOD alpha 低时不参与拾取，避免点中幽灵几何） */
  function landmarkPickableAlpha(id: string): number {
    const item = landmarkStats.items.find((entry) => entry.id === id);
    return item?.alpha ?? 0;
  }

  /**
   * 地标拾取：射线 → 地标包围球粗筛 → 把 drawRange 收到该地标的索引区间再求交。
   * 直接复用现有 landmark mesh，不新建拾取代理；faceIndex 换回顶点后按 ranges 反查。
   */
  function pickLandmark(clientX: number, clientY: number): LandmarkPick | null {
    if (!displayActive) return null;
    const layer = landmarkLayer;
    if (!layer || !layer.mesh.visible) return null;
    const geometry = layer.mesh.geometry;
    const index = geometry.getIndex();
    if (!index) return null;

    const rect = canvas.getBoundingClientRect();
    const ndc = screenToNdc(clientX, clientY, {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
    pickRaycaster.setFromCamera(pickNdc.set(ndc.x, ndc.y), camera);
    const ray = pickRaycaster.ray;

    const candidates: { definition: LandmarkDefinition; distance: number }[] = [];
    for (const definition of layer.definitions) {
      if (landmarkPickableAlpha(definition.id) < LANDMARK_PICK_MIN_ALPHA) continue;
      const bound = layer.bounds.get(definition.id);
      if (!bound) continue;
      landmarkPickSphere.center.set(bound.x, bound.y, bound.z);
      landmarkPickSphere.radius = bound.radius + 2;
      if (!ray.intersectsSphere(landmarkPickSphere)) continue;
      candidates.push({
        definition,
        distance: camera.position.distanceTo(landmarkPickSphere.center),
      });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.distance - b.distance);

    const fullStart = geometry.drawRange.start;
    const fullCount = geometry.drawRange.count;
    let result: LandmarkPick | null = null;
    try {
      for (const candidate of candidates) {
        const range = layer.ranges.get(candidate.definition.id);
        if (!range) continue;
        geometry.setDrawRange(range.indexStart, range.indexCount);
        const hits = pickRaycaster.intersectObject(layer.mesh, false);
        for (const hit of hits) {
          const vertex =
            hit.faceIndex === undefined || hit.faceIndex === null
              ? undefined
              : index.getX(hit.faceIndex * 3);
          const id =
            vertex === undefined ? null : landmarkIdAtVertex(layer.rangeList, vertex);
          if (id === null) continue;
          const definition = layer.definitions.find((item) => item.id === id);
          if (!definition) continue;
          result = { id: definition.id, titleZh: definition.titleZh, kind: definition.kind };
          break;
        }
        if (result) break;
      }
    } finally {
      geometry.setDrawRange(fullStart, fullCount);
    }
    return result;
  }

  /** 地标包围盒中心的屏幕位置（冒烟 / QA 定位点击点） */
  function getLandmarkScreenPoint(id: string): ScreenPoint | null {
    const bound = landmarkLayer?.bounds.get(id);
    if (!bound) return null;
    projectionVector.set(bound.x, bound.y, bound.z).project(camera);
    return {
      x: (projectionVector.x * 0.5 + 0.5) * viewport.width,
      y: (-projectionVector.y * 0.5 + 0.5) * viewport.height,
      visible: projectionVector.z > -1 && projectionVector.z < 1,
    };
  }

  function focusLandmark(id: string): boolean {
    if (!displayActive || !landmarkLayer) return false;
    const definition = landmarkLayer.definitions.find((item) => item.id === id);
    if (!definition) return false;

    // 首次聚焦时保存全景机位；已聚焦时换目标仍以最初的全景为返回点
    const panorama = landmarkFocus?.panorama ?? {
      pose: currentPose(),
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
    };
    const groundY = heightAt(definition.east, -definition.north);
    const target = {
      x: definition.east,
      y: landmarkFocusTargetY(definition, groundY),
      z: -definition.north,
    };
    const offset = camera.position.clone().sub(controls.target);
    const focusCamera = landmarkFocusCamera(target, offset).camera;

    cancelFlight();
    focusPoint = null;
    landmarkFocus = {
      phase: 'focusing',
      id: definition.id,
      titleZh: definition.titleZh,
      from: currentPose(),
      to: {
        x: focusCamera.x,
        y: focusCamera.y,
        z: focusCamera.z,
        targetX: target.x,
        targetY: target.y,
        targetZ: target.z,
      },
      startedAt: performance.now(),
      durationMs: LANDMARK_FOCUS.durationMs,
      panorama,
    };
    // 动画期间锁住轨道控制，结束后自动恢复；不阻塞渲染与其它 UI
    controls.enabled = false;
    clearOrbitDamping();
    setLandmarkHover(null);
    return true;
  }

  function returnFromLandmarkFocus(): boolean {
    const runtime = landmarkFocus;
    if (!runtime) return false;
    landmarkFocus = {
      ...runtime,
      phase: 'returning',
      from: currentPose(),
      to: runtime.panorama.pose,
      startedAt: performance.now(),
      durationMs: LANDMARK_FOCUS.durationMs,
    };
    controls.enabled = false;
    clearOrbitDamping();
    setLandmarkHover(null);
    return true;
  }

  function cancelLandmarkFocus(): void {
    setLandmarkHover(null);
    const runtime = landmarkFocus;
    if (!runtime) return;
    landmarkFocus = null;
    controls.enabled = true;
    if (displayActive) {
      controls.minDistance = runtime.panorama.minDistance;
      controls.maxDistance = runtime.panorama.maxDistance;
    }
  }

  /** 每帧推进聚焦 / 返回动画；到点后恢复自由旋转与对应缩放区间 */
  function stepLandmarkFocus(now: number): void {
    const runtime = landmarkFocus;
    if (!runtime || runtime.phase === 'focused') return;

    const raw = focusProgress(runtime.startedAt, now, runtime.durationMs);
    writePose(lerpPose(runtime.from, runtime.to, focusEase(raw)));
    if (raw < 1) return;

    if (runtime.phase === 'focusing') {
      runtime.phase = 'focused';
      runtime.from = runtime.to;
      const limits = landmarkFocusLimits();
      controls.minDistance = limits.minDistance;
      controls.maxDistance = limits.maxDistance;
      controls.enabled = true;
      clearOrbitDamping();
      return;
    }

    // returning：先回到全景机位，再还原进入聚焦前的缩放区间
    controls.minDistance = runtime.panorama.minDistance;
    controls.maxDistance = runtime.panorama.maxDistance;
    controls.enabled = true;
    landmarkFocus = null;
    clearOrbitDamping();
  }

  function applyInstanceLimit(): void {
    if (!currentProfile) return;
    const total = buildingGroups.reduce((sum, group) => sum + group.total, 0);
    // OSM 合并网格固定常驻；若它本身已超过档位预算（长沙 5342 > 1800），
    // 剩余少量程序化建筑（177 栋）全部保留，避免数据口径里“有楼但没画”。
    let budget =
      osmCount >= currentProfile.maxBuildings
        ? total
        : Math.max(0, currentProfile.maxBuildings - osmCount);
    if (total === 0) return;

    const factor = Math.min(1, budget / total);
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

    // 阴影按距离开关：全景保持展示模式的「无方向光阴影」，近景自动接回 PCFSoft
    applyDisplayShadowState();
    setShadowMapSize(profile.shadowMapSize);
    sun.shadow.radius = profile.shadowRadius;

    // 窗格：high/mid 用程序化窗格，low 退化成顶点色 + 单层暗窗带（不重编译 shader）。
    // 展示模式也保留窗格：shader 内按相机距离 700–1700m 淡出，全景看不出差别，推近自动出现。
    const windowsEnabled = profile.tier !== 'low';
    displayWindowsOn = windowsEnabled;
    for (const uniforms of facadeUniforms) {
      uniforms.uWindowsEnabled.value = windowsEnabled ? 1 : 0;
    }
    if (waterMaterial) {
      // 展示模式按 zoom 相位连续简化水面：全景关闭高频法线扰动，近景恢复细节
      waterMaterial.uniforms.uSimplify.value =
        profile.tier === 'low' ? 1 : displayActive ? 1 - displayDetailValue : 0;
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

    // 拾取预热：先跑一次完整粗筛 + raycast，避免首次点击把 JIT / boundingSphere
    // 初始化算进 8ms 拾取预算；预热结果不保留
    pickBuilding(viewport.width * 0.5, viewport.height * 0.5);
    lastPickMs = null;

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

  /* ----------------------- 飞到 POI（600ms 缓动） ----------------------- */

  let flightPlan: FlightPlan | null = null;
  let lastFlightTarget: { east: number; north: number } | null = null;
  let lastFlightError: number | null = null;

  function flyTo(east: number, north: number, durationMs = FLY_DURATION_MS): void {
    // 终点先做 ±1900m 边界夹取，飞行过程与落点都不会越界
    const targetEast = clampHorizontal(east);
    const targetNorth = clampHorizontal(north);
    const targetZ = -targetNorth;
    const targetY = heightAt(targetEast, targetZ);
    const delta = {
      x: targetEast - controls.target.x,
      y: targetY - controls.target.y,
      z: targetZ - controls.target.z,
    };

    flightPlan = {
      fromTarget: { x: controls.target.x, y: controls.target.y, z: controls.target.z },
      toTarget: { x: targetEast, y: targetY, z: targetZ },
      fromCamera: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      toCamera: {
        x: camera.position.x + delta.x,
        y: camera.position.y + delta.y,
        z: camera.position.z + delta.z,
      },
      startedAt: performance.now(),
      durationMs: Math.max(1, durationMs),
    };
    focusPoint = null;
    lastFlightTarget = { east: targetEast, north: targetNorth };
    lastFlightError = null;
    // 飞行期间关掉轨道控制，结束后再打开，避免阻尼和缓动互相打架
    controls.enabled = false;
  }

  function cancelFlight(): void {
    if (!flightPlan) return;
    flightPlan = null;
    controls.enabled = true;
    lastFlightError = null;
    controls.update();
  }

  function isFlying(): boolean {
    return flightPlan !== null;
  }

  function stepFlight(now: number): void {
    if (!flightPlan) return;
    const plan = flightPlan;
    const sample = flightSample(plan, flightProgress(now, plan));
    controls.target.set(sample.target.x, sample.target.y, sample.target.z);
    camera.position.set(sample.camera.x, sample.camera.y, sample.camera.z);

    if (sample.done) {
      // 终点误差用采样目标与计划目标比较，正常应为 0（浮点误差量级）
      lastFlightError = flightError(sample.target, plan.toTarget);
      flightPlan = null;
      controls.enabled = true;
      controls.update();
    }
  }

  function getFlightState(): FlightState {
    return {
      active: flightPlan !== null,
      targetEast: lastFlightTarget?.east ?? null,
      targetNorth: lastFlightTarget?.north ?? null,
      lastErrorM: lastFlightError,
    };
  }

  function focusOn(east: number, north: number): void {
    cancelFlight();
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
    cancelFlight();
    focusPoint = null;
    cancelLandmarkFocus();
    if (displayActive) {
      applyDisplayPose();
      return;
    }
    camera.position.copy(initialCameraPosition);
    controls.target.copy(initialTarget);
    controls.update();
  }

  /** QA / 评审截图用：把目标点放到指定 ENU 坐标，并按给定距离沿初始视线摆放相机 */
  function setView(
    east: number,
    north: number,
    distance: number,
    targetHeight?: number,
  ): void {
    cancelFlight();
    cancelLandmarkFocus();
    focusPoint = null;
    const targetY =
      targetHeight !== undefined && Number.isFinite(targetHeight)
        ? targetHeight
        : heightAt(east, -north);
    controls.target.set(east, targetY, -north);
    const direction = initialCameraPosition.clone().sub(initialTarget).normalize();
    camera.position.copy(controls.target).addScaledVector(direction, Math.max(60, distance));
    controls.update();
    applyCameraConstraints(camera.position, controls.target, heightAt);
  }

  /* ----------------------- 展示模式 ----------------------- */

  /** 展示模式入画参数：板顶取当前 DEM 最高点，板底取 DIORAMA.baseY */
  function displayFitInput(): DisplayPoseInput {
    return {
      aspect: viewport.width / Math.max(1, viewport.height),
      halfExtent: DIORAMA.outerHalfExtent,
      topY: terrainField?.maxHeight ?? 110,
      bottomY: DIORAMA.baseY,
      fovDeg: DISPLAY_VIEW.fovDeg,
    };
  }

  /** 方向光阴影开关：全景只保留板下接触阴影，近景按距离接回方向光阴影 */
  function applyDisplayShadowState(): void {
    const shadowEnabled = currentProfile?.shadowEnabled === true;
    const wanted = shadowEnabled && (!displayActive || displayShadowOn);
    if (sun.castShadow === wanted) return;
    sun.castShadow = wanted;
    renderer.shadowMap.needsUpdate = true;
  }

  /**
   * 缩放时抬升构图目标：全景目标在板下 600m（为了让 4.5km 沙盘垂直居中），
   * 推近后必须把目标抬到地表，否则 500m 机位会看向地下。
   */
  function displayTargetYAt(distance: number): number {
    if (!displayBase) return controls.target.y;
    const lift = displayTargetLift(displayBase.distance, distance);
    return displayBase.panoramaTargetY + (displayBase.surfaceY - displayBase.panoramaTargetY) * lift;
  }

  /** 相机与目标同时平移，保持视线方向不变，只改变构图中心 */
  function syncDisplayTarget(distance: number): void {
    if (!displayBase) return;
    const dy = displayTargetYAt(distance) - controls.target.y;
    if (Math.abs(dy) < 1e-4) return;
    controls.target.y += dy;
    camera.position.y += dy;
  }

  /**
   * 每帧推进展示缩放：目标点抬升 → 近景相位 → 云淡出 / 阴影 / 水面 / 建筑 LOD 半径。
   * 全部按连续相位驱动，缩放过程没有离散跳变。
   */
  function updateDisplayZoom(): void {
    if (!displayActive) return;
    const distance = camera.position.distanceTo(controls.target);
    displayDistance = distance;
    // 聚焦时目标点由地标决定，不能再按缩放相位抬升 / 平移
    if (!landmarkFocus && !displayQaView) syncDisplayTarget(distance);
    const detail = displayDetail(distance);
    displayDetailValue = detail;
    // 标线只在 500m 近景有意义：1000m 后开始淡出，1500m 外整组隐藏
    updateMarkingFade(distance);

    // 近景微调光照：方向光增强、环境光降低，阴影 / 体块在特写下可读；全景 detail=0 完全不变
    sun.intensity =
      DISPLAY.sunIntensity +
      (DISPLAY_ZOOM.sunIntensityCloseup - DISPLAY.sunIntensity) * detail;
    hemi.intensity =
      DISPLAY.hemiIntensity +
      (DISPLAY_ZOOM.hemiIntensityCloseup - DISPLAY.hemiIntensity) * detail;

    displayClouds?.setZoomFade(displayCloudFade(detail));

    // 阴影带 15% 滞回，避免停在阈值上反复开关
    const wantShadow = displayShadowOn
      ? distance < DISPLAY_ZOOM.shadowStartMeters * 1.15
      : distance < DISPLAY_ZOOM.shadowStartMeters;
    if (wantShadow !== displayShadowOn) {
      displayShadowOn = wantShadow;
      applyDisplayShadowState();
    }

    if (waterMaterial) {
      waterMaterial.uniforms.uSimplify.value = 1 - detail;
    }
    // 近景把阴影相机放大到 900m：1600m 处开始投影时，画面四角仍在阴影覆盖内
    applyShadowRadius(distance < 2000 ? 900 : WORLD_RADIUS_METERS);
    buildingLod?.setNearDistanceMeters(displayBuildingNearRadius(distance));
  }

  /** 清掉 OrbitControls 的阻尼残量：切模式时避免相机继续漂移几帧 */
  function clearOrbitDamping(): void {
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
  }

  /** 默认展示机位：整块 4.5km 入画，FOV 26°、俯角 42°、方位 -30° */
  function applyDisplayPose(): void {
    const pose = displayPose(displayFitInput());
    displayDistance = pose.distance;
    displayBase = {
      distance: pose.distance,
      panoramaTargetY: pose.targetY,
      // 近景目标点落在地表（略高于地面，让建筑体块更居中）
      surfaceY: heightAt(0, 0) + 20,
    };
    displayDetailValue = displayDetail(pose.distance);
    displayShadowOn = false;
    applyShadowRadius(WORLD_RADIUS_METERS);
    camera.fov = pose.fovDeg;
    camera.near = 1;
    camera.far = Math.max(DISPLAY_VIEW.farPlane, pose.distance * 2.5);
    camera.updateProjectionMatrix();

    const limits = displayDistanceLimits(pose.distance);
    controls.target.set(pose.targetX, pose.targetY, pose.targetZ);
    camera.position.set(pose.x, pose.y, pose.z);
    controls.minDistance = limits.min;
    controls.maxDistance = limits.max;
    // 俯角 32–52° 对应极角 38–58°：既能小幅旋转，也不会转到板下
    controls.minPolarAngle = ((90 - DISPLAY_VIEW.maxDepressionDeg) * Math.PI) / 180;
    controls.maxPolarAngle = ((90 - DISPLAY_VIEW.minDepressionDeg) * Math.PI) / 180;
    clearOrbitDamping();
    lastClamp = applyCameraConstraints(camera.position, controls.target, heightAt, {
      skipHorizontal: true,
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
      clearance: 40,
    });
    applyDisplayShadowState();
    displayClouds?.setZoomFade(displayCloudFade(displayDetailValue));
    buildingLod?.setNearDistanceMeters(displayBuildingNearRadius(pose.distance));
    if (waterMaterial && currentProfile) {
      waterMaterial.uniforms.uSimplify.value =
        currentProfile.tier === 'low' ? 1 : 1 - displayDetailValue;
    }
  }

  /**
   * 展示模式沿当前视线推拉到指定距离（QA / 录屏 / 截图用）。
   * 距离夹在 [500m, 默认机位×1.24]，目标点按距离抬升，构图与滚轮缩放完全一致。
   */
  function setDisplayDistance(distance: number): number {
    if (!displayActive) return camera.position.distanceTo(controls.target);
    displayQaView = false;
    // QA / 基准的「全景 ↔ 近景」推拉以沙盘中心为目标，先退出地标聚焦
    cancelLandmarkFocus();
    const limits = displayDistanceLimits(displayBase?.distance ?? displayDistance);
    const target = Number.isFinite(distance) ? distance : displayDistance;
    const clamped = Math.min(limits.max, Math.max(limits.min, target));
    const direction = camera.position.clone().sub(controls.target).normalize();
    const targetY = displayTargetYAt(clamped);
    controls.target.set(0, targetY, 0);
    camera.position.copy(controls.target).addScaledVector(direction, clamped);
    controls.minDistance = limits.min;
    controls.maxDistance = limits.max;
    clearOrbitDamping();
    lastClamp = applyCameraConstraints(camera.position, controls.target, heightAt, {
      skipHorizontal: true,
      minDistance: limits.min,
      maxDistance: limits.max,
      clearance: 40,
    });
    updateDisplayZoom();
    return camera.position.distanceTo(controls.target);
  }

  /**
   * QA / 截图专用：展示模式下把机位对准任意 ENU 坐标，并允许近到 130m。
   * 交互缩放区间保持 500m 起，只有这个入口短暂放宽，截图脚本结束后页面即销毁。
   */
  function setDisplayView(east: number, north: number, distance: number): number {
    if (!displayActive) {
      setView(east, north, distance);
      return camera.position.distanceTo(controls.target);
    }
    cancelLandmarkFocus();
    focusPoint = null;
    displayQaView = true;
    const direction = camera.position.clone().sub(controls.target);
    if (direction.lengthSq() < 1e-6) direction.set(0.6, 0.8, 0.8);
    direction.normalize();
    const targetDistance = Math.max(60, Number.isFinite(distance) ? distance : 300);
    const targetY = heightAt(east, -north) + 8;
    controls.target.set(east, targetY, -north);
    camera.position.copy(controls.target).addScaledVector(direction, targetDistance);
    controls.minDistance = Math.min(500, targetDistance);
    controls.maxDistance = Math.max(controls.maxDistance, targetDistance);
    clearOrbitDamping();
    lastClamp = applyCameraConstraints(camera.position, controls.target, heightAt, {
      skipHorizontal: true,
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
      clearance: 20,
    });
    updateDisplayZoom();
    return camera.position.distanceTo(controls.target);
  }

  function disposeDisplayExtras(): void {
    if (displayClouds) {
      scene.remove(displayClouds.mesh);
      displayClouds.dispose();
      displayClouds = null;
    }
    if (displayShadow) {
      scene.remove(displayShadow.mesh);
      displayShadow.dispose();
      displayShadow = null;
    }
  }

  function setDisplayMode(active: boolean): DisplaySceneState {
    if (active === displayActive) return getDisplayState();
    // 进出展示模式都先清掉地标聚焦 / 悬停，退出时不残留动画与缩放区间
    cancelLandmarkFocus();
    if (active) {
      displaySaved = {
        position: camera.position.clone(),
        target: controls.target.clone(),
        fov: camera.fov,
        near: camera.near,
        far: camera.far,
        minDistance: controls.minDistance,
        maxDistance: controls.maxDistance,
        minPolarAngle: controls.minPolarAngle,
        maxPolarAngle: controls.maxPolarAngle,
        enablePan: controls.enablePan,
      };
      displayActive = true;
      displayQaView = false;
      controls.enablePan = false;
      // 每次进入都从全景相位开始，避免沿用上次近景的云 / 阴影状态
      displayDetailValue = 0;
      displayShadowOn = false;
      displayBase = null;
      applyDisplayLook();
      if (currentProfile) applyQuality(currentProfile);
      rebuildAllLayers();
      applyDisplayPose();

      if (!displayClouds) {
        displayClouds = new CloudField();
        scene.add(displayClouds.mesh);
        displayClouds.update(performance.now() * 0.001, camera);
      }
      displayClouds.setZoomFade(displayCloudFade(displayDetailValue));
      if (!displayShadow) {
        displayShadow = createContactShadow({
          size: DIORAMA.outerHalfExtent * 3.4,
          y: DIORAMA.baseY - 26,
          opacity: 0.9,
        });
        scene.add(displayShadow.mesh);
      }
      markShadowDirty();
    } else {
      displayActive = false;
      displayQaView = false;
      displayDetailValue = 0;
      displayShadowOn = false;
      displayBase = null;
      applyShadowRadius(WORLD_RADIUS_METERS);
      if (currentProfile) applyQuality(currentProfile);
      // 退出展示后建筑 LOD 回到标准模式的 500m 近档半径
      buildingLod?.setNearDistanceMeters(BUILDING_LOD.nearDistanceMeters);
      disposeDisplayExtras();
      applyDisplayLook();
      rebuildAllLayers();

      const saved = displaySaved;
      if (saved) {
        camera.position.copy(saved.position);
        controls.target.copy(saved.target);
        camera.fov = saved.fov;
        camera.near = saved.near;
        camera.far = saved.far;
        camera.updateProjectionMatrix();
        controls.minDistance = saved.minDistance;
        controls.maxDistance = saved.maxDistance;
        controls.minPolarAngle = saved.minPolarAngle;
        controls.maxPolarAngle = saved.maxPolarAngle;
        controls.enablePan = saved.enablePan;
        clearOrbitDamping();
        lastClamp = applyCameraConstraints(camera.position, controls.target, heightAt);
        displaySaved = null;
      }
      displayDistance = 0;
      markShadowDirty();
    }
    return getDisplayState();
  }

  function getDisplayState(): DisplaySceneState {
    return {
      active: displayActive,
      clouds: displayClouds?.count ?? 0,
      cloudOpacity: displayClouds?.opacity ?? 0,
      contactShadow: displayShadow !== null,
      fov: camera.fov,
      distance: displayDistance,
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
      detail: displayDetailValue,
      windows: displayWindowsOn,
      shadows: sun.castShadow,
      roadTriangles: displayRoadTriangles,
      markings: displayMarkingStats,
      focus: getLandmarkFocus(),
      hover: hoveredLandmarkId,
    };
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
      fov: camera.fov,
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

  /* ----------------------- 建筑 LOD 开关（?lod=0 对照） ----------------------- */

  function setBuildingLodEnabled(enabled: boolean): void {
    if (buildingLodEnabled === enabled) return;
    buildingLodEnabled = enabled;
    buildingLod?.setEnabled(enabled);
    buildingLodStats = { ...buildingLodStats, enabled };
    markShadowDirty();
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
    // 画幅变化后重新计算展示机位距离，保证整块沙盘仍在画面内；
    // 地标聚焦期间保持当前机位，避免 resize 把镜头拉回全景
    if (displayActive && !landmarkFocus) applyDisplayPose();
  }

  /* ----------------------- 阴影 texel snapping ----------------------- */

  const shadowCenter = new THREE.Vector3();
  const lastShadowCenter = new THREE.Vector3(
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  const sunOffset = SUN_DIRECTION.clone().multiplyScalar(SUN_DISTANCE);

  /** 近景阴影覆盖半径：展示模式推近后放大到 900m，避免画面边缘出现无阴影分界 */
  let shadowRadius = WORLD_RADIUS_METERS;

  function applyShadowRadius(radius: number): void {
    if (Math.abs(shadowRadius - radius) < 1e-3) return;
    shadowRadius = radius;
    const shadowCamera = sun.shadow.camera;
    shadowCamera.left = -radius;
    shadowCamera.right = radius;
    shadowCamera.top = radius;
    shadowCamera.bottom = -radius;
    shadowCamera.updateProjectionMatrix();
    renderer.shadowMap.needsUpdate = true;
  }

  /** 几何 / 档位变化时手动标脏（阴影不再每帧重绘） */
  function markShadowDirty(): void {
    renderer.shadowMap.needsUpdate = true;
  }

  /**
   * 阴影相机跟随视点：把阴影中心吸附到光空间 texel 网格上，
   * 避免每帧亚 texel 漂移导致的阴影边缘蠕动（shimmer）。
   */
  function updateShadowCamera(): void {
    const texel = (2 * shadowRadius) / Math.max(1, sun.shadow.mapSize.x);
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
    const renderStartedAt = performance.now();
    lodSwitchedThisFrame = false;
    if (flightPlan) {
      stepFlight(performance.now());
    } else {
      controls.update();
      stepFocus();
    }
    if (displayActive) {
      // 聚焦 / 返回动画在渲染前推进，相机与目标同时插值，帧率无关且不阻塞
      stepLandmarkFocus(performance.now());
      updateDisplayZoom();
    }
    // 动画跨越的机位距离区间很大（全景 12km ↔ 聚焦 600m），期间不按缩放区间夹紧
    const animatingLandmarkFocus = isLandmarkFocusAnimating();
    lastClamp = displayActive
      ? applyCameraConstraints(camera.position, controls.target, heightAt, {
          skipHorizontal: true,
          minDistance: animatingLandmarkFocus ? 0 : controls.minDistance,
          maxDistance: animatingLandmarkFocus ? Number.POSITIVE_INFINITY : controls.maxDistance,
          clearance: 40,
        })
      : applyCameraConstraints(camera.position, controls.target, heightAt);
    updateBuildingLod();
    updateLandmarkLod();
    updateRoofEquipmentLod();
    updateParkTreeVisibility();
    if (roadNameLayer) {
      const cameraState = getCameraState();
      roadNameLayer.update(
        {
          width: cameraState.width,
          height: cameraState.height,
          pixelsPerMeter: cameraState.pixelsPerMeter,
          cameraEast: cameraState.x,
          cameraNorth: -cameraState.z,
        },
        // 展示模式推近时贴地路名同步淡出，避免 30m 字高在近景糊满屏幕
        displayActive ? displayLabelFade(displayDetailValue) : 1,
      );
    }
    updateShadowCamera();
    if (terrainLod) terrainStats = terrainLod.update(camera.position);
    if (waterMaterial) waterMaterial.uniforms.uTime.value = performance.now() * 0.001;
    if (displayClouds) displayClouds.update(performance.now() * 0.001, camera);
    renderer.render(scene, camera);

    if (lodSwitchedThisFrame) {
      buildingLodStats = {
        ...buildingLodStats,
        lastSwitchFrameMs: performance.now() - renderStartedAt,
      };
    }
  }

  function dispose(): void {
    controls.dispose();
    disposeLandmarks();
    disposeBuildings();
    // AO 纹理（地形 / 公园 / 展示道路带）统一释放
    terrainMaterial?.ao.uAOTexture.value.dispose();
    parkAO.uAOTexture.value.dispose();
    displayRoadAO.uAOTexture.value.dispose();
    disposeDisplayExtras();
    if (displayRoadMesh) {
      scene.remove(displayRoadMesh);
      displayRoadMesh.geometry.dispose();
      displayRoadMesh = null;
    }
    displayRoadMaterial?.dispose();
    displayRoadMaterial = null;
    if (displayMarkingMesh) {
      scene.remove(displayMarkingMesh);
      displayMarkingMesh.geometry.dispose();
      displayMarkingMesh = null;
    }
    displayMarkingMaterial?.dispose();
    displayMarkingMaterial = null;
    displayMarkingStats = EMPTY_DISPLAY_MARKING_STATS;
    if (roadNameLayer) {
      scene.remove(roadNameLayer.mesh);
      roadNameLayer.dispose();
      roadNameLayer = null;
    }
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
    parkMesh = null;
    disposeParkTrees();
    parkLayout = null;
    disposeObject(waterMesh);
    disposeObject(staticLines);
    boxGeometry.dispose();
    for (const material of buildingMaterials) material.dispose();
    for (const map of shadowMapCache.values()) map.dispose();
    shadowMapCache.clear();
    parkMaterial.dispose();
    parkTreeMaterial.dispose();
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
    setLandmarks,
    getLandmarkStats: () => landmarkStats,
    setRoadNamesVisible: (visible: boolean) => {
      if (roadNameLayer) roadNameLayer.mesh.visible = visible;
      return visible;
    },
    pickBuilding,
    getLastPickMs: () => lastPickMs,
    getBuildingRecord: (buildingId) => buildingRecords[buildingId] ?? null,
    getLandmarkBuildingId: () => landmarkBuildingId,
    setHighlight,
    getHighlight: () => highlightedBuildingId,
    setHighlightEnabled,
    isHighlightEnabled: () => highlightEnabled,
    flyTo,
    cancelFlight,
    isFlying,
    getFlightState,
    prewarm,
    setParks(items, cityId = '') {
      parksData = items;
      parkCityId = cityId;
      parkLayout = null;
      queueParkRebuild();
    },
    getParkStats,
    setRoadNames,
    getRoadNameStats,
    clearRoadNames,
    getRoadNameLabels: () => roadNameLabels,
    setRoads(items) {
      roadsData = items;
      rebuildStaticLines();
      rebuildDisplayRoads();
      parkLayout = null;
      queueParkRebuild();
    },
    setWater(water) {
      waterData = water;
      rebuildWater();
      rebuildStaticLines();
      parkLayout = null;
      queueParkRebuild();
    },
    applyQuality,
    setBakedAO,
    setAOEnabled,
    isAOEnabled: () => aoEnabled,
    getAOStats,
    heightAt,
    focusOn,
    cancelFocus,
    resetView,
    setView,
    setDisplayMode,
    setDisplayDistance,
    setDisplayView,
    getDisplayState,
    pickLandmark,
    setLandmarkHover,
    focusLandmark,
    returnFromLandmarkFocus,
    cancelLandmarkFocus,
    getLandmarkFocus,
    isLandmarkFocusAnimating,
    getLandmarkScreenPoint,
    getCameraState,
    projectToScreen,
    resize,
    render,
    dispose,
    getFootprintStats: () => footprintStats,
    getRenderedBuildingCount: () =>
      osmCount + buildingGroups.reduce((sum, group) => sum + group.mesh.count, 0),
    setBuildingLodEnabled,
    isBuildingLodEnabled: () => buildingLodEnabled,
    getBuildingLodStats: () => buildingLodStats,
    getRoofDetailStats,
  };
}
