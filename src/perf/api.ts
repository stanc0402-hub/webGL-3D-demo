import type { AssetSummary, BuildingRecord } from '../assets/schema';
import type { PrefetchState } from '../assets/assetPrefetch';
import type { QualityProfile, QualityTier } from '../quality/quality';
import type {
  AOStats,
  BuildingLodStats,
  DisplaySceneState,
  FootprintStats,
  LandmarkFocusState,
  RoadNameStats,
  RoofDetailStats,
} from '../scene/createScene';
import type { TerrainLodStats } from '../scene/terrainLodMesh';
import type { LandmarkStats } from '../scene/landmarks';
import type { ParkDetailStats } from '../scene/parkDetail';
import type { DisplayLabelStats } from '../ui/displayLabels';
import type { LabelStats } from '../ui/labels';
import type { BenchResult } from './bench';
import type { PerfReport } from './perfMonitor';

/** 相机快照（用于冒烟断言边界与分层） */
export interface CameraSnapshot {
  x: number;
  y: number;
  z: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  distance: number;
  pixelsPerMeter: number;
  /** 本帧是否触发 4×4km 边界夹取 */
  clamped: boolean;
  /** 本帧是否被地形顶起 */
  raisedFromTerrain: boolean;
}

/** 拾取快照：耗时、选中建筑、高亮开关、飞行中是否禁用 */
export interface PickSnapshot {
  lastMs: number | null;
  selectedId: number | null;
  highlightEnabled: boolean;
  disabled: boolean;
}

/** 飞到 POI 快照：目标 ENU + 上一次终点误差 */
export interface FlightSnapshot {
  active: boolean;
  targetEast: number | null;
  targetNorth: number | null;
  lastErrorM: number | null;
}

/** POI 概况 */
export interface PoiSnapshot {
  total: number;
  /** 有关联建筑、可被 3D 拾取命中的 POI 数量 */
  mapped: number;
  selectedId: string | null;
}

/** 脚本可读的 POI 轻量信息 */
export interface PoiInfo {
  id: string;
  kind: 'landmark' | 'park' | 'bridge';
  titleZh: string;
  buildingId: number | null;
  east: number;
  north: number;
}

/** 当前城市与切换耗时 */
export interface CitySnapshot {
  id: string;
  nameZh: string;
  lastSwitchMs: number | null;
  /** 本次切城的资产来源：预取缓存 / 按需网络加载；启动时为 null */
  switchSource: 'cache' | 'network' | null;
  /** 展示模式下最近一次另一城空闲预取的状态 */
  prefetch: PrefetchState | null;
  buildings: number;
  bytes: number;
  edgeMeters: number;
  poiCount: number;
}

/** 脚本可读的完整快照：帧时间统计 + 质量档位 + 资产概况 + 标签 / LOD / 相机 + 拾取 / 飞行 */
export interface PerfSnapshot extends PerfReport {
  tier: QualityTier;
  dpr: number;
  shadowMapSize: number;
  labelMax: number;
  renderedBuildings: number;
  assets: AssetSummary;
  city: CitySnapshot;
  labels: LabelStats;
  /** 贴地路名：1 个合并网格 + 2048 图集 */
  roadNames: RoadNameStats;
  /** 公园景观细化：草坪分层 / 园路 / 广场 / 乔木 / 驳岸 */
  parks: ParkDetailStats;
  /** 屋顶细节：女儿墙三角形 / 屋顶设备件数与整组显隐 */
  roofDetail: RoofDetailStats;
  /** OSM 真实 footprint 合并网格与地形贴合统计 */
  footprints: FootprintStats;
  /** 烘焙 AO：是否加载 / 强度 / 立面与地面数据量 */
  ao: AOStats;
  lod: TerrainLodStats & { building: BuildingLodStats; landmarks: LandmarkStats };
  camera: CameraSnapshot;
  card: {
    open: boolean;
    lastOpenMs: number | null;
    id: string | null;
    kind: 'poi' | 'building' | null;
  };
  pick: PickSnapshot;
  flight: FlightSnapshot;
  poi: PoiSnapshot;
  /** 展示模式：机位 / 云 / 标签 / 模式切换耗时 */
  display: DisplaySceneState & {
    labels: DisplayLabelStats;
    lastSwitchMs: number | null;
  };
  /** 当前聚焦/开卡的标签 id */
  focus: string | null;
  ready: boolean;
}

/**
 * 脚本出口。页面初始化后挂在 window.__PERF_API__ 上，
 * 冒烟脚本 / 控制台都通过它取 60 秒窗口的基线。
 */
export interface PerfApi {
  version: string;
  ready: boolean;
  getReport(): PerfSnapshot;
  reset(): void;
  setQuality(tier: QualityTier): QualityProfile;
  getQualityProfile(): QualityProfile;
  /** 复位视角（清聚焦、清卡片） */
  resetView(): void;
  /** QA / 评审截图：设置目标 ENU 坐标、缩放距离与可选目标高程 */
  setView(east: number, north: number, distance: number, targetHeight?: number): void;
  /** 屏幕坐标拾取建筑（与真实点击同一条链路），返回记录下标并联动卡片 */
  pickAt(clientX: number, clientY: number): number | null;
  /** 只做拾取、不改卡片 / 高亮，供冒烟定位可点击像素 */
  pickBuildingAt(clientX: number, clientY: number): number | null;
  /** DOM 标签层开关（贴地路名不受影响） */
  setLabelsVisible(visible: boolean): boolean;
  /** QA / 评审截图：显示或隐藏三维路名 */
  setRoadNamesVisible(visible: boolean): boolean;
  isLabelsVisible(): boolean;
  /** QA：贴地路名清单（含方向角） */
  getRoadNames(): {
    id: string;
    name: string;
    east: number;
    north: number;
    angle: number;
    weight: number;
  }[];
  /** POI 轻量信息（含关联建筑下标） */
  getPois(): PoiInfo[];
  /** 运行时切城：重新加载 manifest、重建全部图层并复位相机，返回耗时 ms */
  setCity(city: string): Promise<number>;
  getCityId(): string;
  getBuildingRecord(buildingId: number): BuildingRecord | null;
  /** ENU → 屏幕像素，冒烟用它定位可点击的建筑 */
  projectToScreen(
    east: number,
    north: number,
    height?: number,
  ): { x: number; y: number; visible: boolean };
  /** ENU 坐标处的地形高程（米），用于把点击点投到建筑中部 */
  heightAt(east: number, north: number): number;
  setHighlight(buildingId: number | null): void;
  /** 返回切换后的开关状态 */
  setHighlightEnabled(enabled: boolean): boolean;
  isHighlightEnabled(): boolean;
  flyTo(east: number, north: number, durationMs?: number): void;
  isFlying(): boolean;
  /** 基准模式结果（?bench=1 采满后才有） */
  getBenchResult(): BenchResult | null;
  /** 基准是否还在采集 */
  readonly isBenchRunning: boolean;
  /** 进入 / 退出展示模式，返回切换后的状态 */
  setDisplayMode(active: boolean): boolean;
  /** 展示模式沿当前视线推拉到指定距离（夹在 500m–默认机位×1.24），返回实际距离 */
  setDisplayDistance(distance: number): number;
  /** QA / 截图专用：展示模式下对准任意 ENU 坐标，可近到 130m */
  setDisplayView(east: number, north: number, distance: number): number;
  isDisplayMode(): boolean;
  /** 展示模式标签清单（图标类别 + 名称 + ENU），供冒烟断言 */
  getDisplayLabels(): {
    id: string;
    kind: 'landmark' | 'park' | 'bridge' | 'plaza' | 'water';
    name: string;
    east: number;
    north: number;
  }[];
  /** 当前城市地标清单（含聚焦目标高度） */
  getLandmarks(): {
    id: string;
    titleZh: string;
    kind: 'tower' | 'bridge' | 'pavilion';
    east: number;
    north: number;
    targetY: number;
  }[];
  /** 地标包围盒中心的屏幕坐标（冒烟定位点击点） */
  getLandmarkScreenPoint(id: string): { x: number; y: number; visible: boolean } | null;
  /** 只做地标拾取、不聚焦，返回地标 id */
  pickLandmarkAt(clientX: number, clientY: number): string | null;
  /** 手动设置 / 清除地标悬停（高亮验证用） */
  setLandmarkHover(id: string | null): void;
  /** 聚焦地标：700ms 推到 600m 机位，返回是否开始动画 */
  focusLandmark(id: string): boolean;
  /** 从聚焦退回全景机位，返回是否开始动画 */
  returnFromLandmarkFocus(): boolean;
  getLandmarkFocus(): LandmarkFocusState;
  /** 建筑 LOD 开关（?lod=0 对照用），返回切换后的状态 */
  setBuildingLodEnabled(enabled: boolean): boolean;
  isBuildingLodEnabled(): boolean;
  /** 烘焙 AO 开关（?ao=0 对照用），返回切换后的状态 */
  setAOEnabled(enabled: boolean): boolean;
  isAOEnabled(): boolean;
}

declare global {
  interface Window {
    __PERF_API__?: PerfApi;
  }
}

export function installPerfApi(api: PerfApi): void {
  if (typeof window !== 'undefined') {
    window.__PERF_API__ = api;
  }
}

export function getPerfApi(): PerfApi | undefined {
  return typeof window === 'undefined' ? undefined : window.__PERF_API__;
}
