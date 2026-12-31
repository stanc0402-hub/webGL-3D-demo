import { AssetPrefetcher } from './assets/assetPrefetch';
import { loadAssets, type LoadedAssets } from './assets/loadAssets';
import {
  BUILDING_FLAGS,
  MATERIAL_LABELS,
  type AssetSummary,
  type BuildingRecord,
  type DemLevel,
} from './assets/schema';
import {
  CITY_OPTIONS,
  cityOption,
  resolveCityId,
  type CityId,
} from './cities';
import { createEnuFrame } from './geo/enu';
import { installPerfApi, type PerfApi, type PerfSnapshot } from './perf/api';
import { buildPoisFromFile } from './poi/poiFile';
import { buildPoiBuildingMap, buildPois, type Poi } from './poi/pois';
import {
  BENCH_POSES,
  BenchTimeline,
  DEFAULT_WARMUP_FRAMES,
  DISPLAY_BENCH_CLOSEUP_METERS,
  LONG_BENCH_POSE,
  LONG_BUCKET_MS,
  LONG_HEAP_INTERVAL_MS,
  SWITCH_TIERS,
  buildBenchResult,
  buildBuckets,
  buildCyclePlan,
  buildDisplayPlan,
  cycleSegmentAt,
  parseBenchMode,
  type BenchFrame,
  type BenchMode,
  type BenchResult,
  type BenchSwitchTiming,
  type BenchViewport,
  type HeapSample,
} from './perf/bench';
import { PerfMonitor } from './perf/perfMonitor';
import { TierChangeLog } from './perf/tierEvents';
import { AdaptiveTierWatchdog, type DowngradeEvent } from './perf/watchdog';
import {
  QUALITY_PROFILES,
  QualityController,
  isQualityTier,
  persistTier,
  resolveInitialTier,
  type QualityProfile,
  type QualityTier,
} from './quality/quality';
import { createScene, type LandmarkFocusState, type SceneBundle } from './scene/createScene';
import {
  buildLandmarkDefinitions,
  landmarkFocusTargetY,
  resolveLandmarkForLabel,
  type LandmarkDefinition,
  type LandmarkKind,
} from './scene/landmarks';
import { displayDetail, displayLabelFade } from './scene/displayCamera';
import { createBenchPanel, type BenchPanel } from './ui/benchPanel';
import { createDetailCard } from './ui/detailCard';
import {
  buildDisplayLabels,
  DisplayLabelLayer,
  type DisplayLabelSpec,
} from './ui/displayLabels';
import { displayTitle, parseDisplayView, withDisplayView } from './ui/displayMode';
import { createHud, type Hud } from './ui/hud';
import { buildLabelSpecs, LABEL_CAP, LabelLayer, type LabelSpec } from './ui/labels';

/** 60 秒滚动窗口的基线统计 */
const WINDOW_MS = 60_000;
const HUD_INTERVAL_MS = 400;

export interface AppHandle {
  dispose(): void;
  getSnapshot(): PerfSnapshot;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function summarize(assets: LoadedAssets, tier: QualityTier): AssetSummary {
  const demSummary = (level: DemLevel) => {
    const field = assets.terrain[level];
    return {
      gridSize: field.tiles[0].gridSize,
      spacing: field.spacing,
      samples: field.heights.length,
      tiles: field.tiles.length,
      minHeight: Number(field.minHeight.toFixed(2)),
      maxHeight: Number(field.maxHeight.toFixed(2)),
    };
  };

  const buildingMeta = assets.manifest.assets.find((item) => item.kind === 'buildings');

  return {
    buildingCount: assets.buildings.count,
    buildingBytes: buildingMeta?.bytes ?? 0,
    totalBytes: assets.totalBytes,
    activeDemLevel: assets.terrain[tier === 'low' ? 'far' : 'near'].level,
    dem: { near: demSummary('near'), far: demSummary('far') },
    layers: {
      parks: assets.parks.items.length,
      roads: assets.roads.items.length,
      waterAreas: assets.water.areas.length,
      waterLines: assets.water.lines.length,
    },
  };
}

function describeStatus(
  profile: QualityProfile,
  assets: AssetSummary,
  cityName = '株洲',
): string {
  const dem = assets.dem[profile.demLevel];
  return `${cityName} · 真实数据 · ${assets.buildingCount} 建筑 · 道路 ${assets.layers.roads} · DEM ${dem.gridSize}×${dem.gridSize} · ${profile.tier}`;
}

/** 读取 WebGL renderer / vendor（Chrome 上能看到 SwiftShader） */
function readGpuInfo(renderer: { getContext: () => WebGLRenderingContext | WebGL2RenderingContext }): {
  vendor: string;
  renderer: string;
} {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      vendor: ext ? String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL)) : String(gl.getParameter(gl.VENDOR)),
      renderer: ext
        ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER)),
    };
  } catch {
    return { vendor: 'unknown', renderer: 'unknown' };
  }
}

function readHeapMB(): number | null {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  if (!memory || !Number.isFinite(memory.usedJSHeapSize)) return null;
  return Math.round((memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
}

/** 展示模式下要预取的「另一城」 */
function otherCityId(current: CityId): CityId {
  return current === 'zhuzhou' ? 'changsha' : 'zhuzhou';
}

export async function startApp(canvas: HTMLCanvasElement): Promise<AppHandle> {
  const storage = safeStorage();
  const search = new URLSearchParams(window.location.search);
  const benchEnabled = search.get('bench') === '1';
  // 展示模式入口：?view=display；基准采集优先，二者同时出现时忽略展示
  const initialDisplay = !benchEnabled && parseDisplayView(window.location.search);
  const benchMode: BenchMode = parseBenchMode(search.get('mode'));
  // cycle 默认 180s（4×45s），long 默认 600s（10 个 60s 桶）；
  // 真机复核新增的 entry / manual / switch / display 都控制在 60–90s，六次合计 <10 分钟
  const benchDefaultSeconds =
    benchMode === 'cycle'
      ? 180
      : benchMode === 'long'
        ? 600
        : benchMode === 'manual'
          ? 75
          : benchMode === 'switch'
            ? 90
            : benchMode === 'display'
              ? 75
              : 60;
  const benchSeconds = Math.min(
    600,
    Math.max(1, Number(search.get('seconds')) || benchDefaultSeconds),
  );
  // 预热帧数默认 120；沙箱 / 低帧率环境可以用 ?warmup=N 缩短，保证 steady 仍有样本
  const warmupParam = search.get('warmup');
  const benchWarmupFrames =
    warmupParam === null || !Number.isFinite(Number(warmupParam))
      ? DEFAULT_WARMUP_FRAMES
      : Math.min(600, Math.max(0, Math.round(Number(warmupParam))));
  const benchTier = search.get('tier');
  const initialTier = isQualityTier(benchTier)
    ? benchTier
    : resolveInitialTier({ search: window.location.search, storage, nav: navigator });
  const quality = new QualityController(initialTier);

  let cityId: CityId = resolveCityId(search.get('city'));
  const sceneBundle: SceneBundle = createScene(canvas);
  // ?lod=0 关闭建筑 LOD（全部近档），作为远档对照
  sceneBundle.setBuildingLodEnabled(search.get('lod') !== '0');
  // ?ao=0 关闭烘焙 AO（展示模式默认开启；标准模式强度恒为 0）
  sceneBundle.setAOEnabled(search.get('ao') !== '0');
  const monitor = new PerfMonitor({ windowMs: WINDOW_MS });
  const watchdog = new AdaptiveTierWatchdog(quality.tier);

  // 真实资产：public/assets/<city>/ 由 scripts/build-assets.mjs 生成
  let loaded: LoadedAssets = await loadAssets(cityId);
  // 展示模式空闲预取：首屏 ready 之后才启动，不改变首屏资产字节
  const prefetcher = new AssetPrefetcher({ load: (target) => loadAssets(target) });
  let prefetchTarget: CityId | null = null;
  let assetSummary = summarize(loaded, quality.tier);
  assetSummary.activeDemLevel = quality.profile.demLevel;

  sceneBundle.setTerrain(loaded.terrain);
  // 地形材质先建好，再把烘焙 AO 装上（同时回填建筑立面系数）
  sceneBundle.setBakedAO(loaded.ao);
  sceneBundle.setBuildings(loaded.buildings, loaded.footprints);
  sceneBundle.setParks(loaded.parks.items, cityId);
  sceneBundle.setRoads(loaded.roads.items);
  sceneBundle.setWater(loaded.water);

  // 详情卡经纬度换算使用数据集原点，与构建脚本保持一致
  let enuFrame = createEnuFrame(loaded.manifest.dataset.origin);

  // M1 第一批 POI：神农城 + 10 个公园 + roads.json 里有名字的桥（120m 内有建筑才做拾取联动）
  let pois: Poi[] = buildPoisForCity(loaded);
  let poisById = new Map(pois.map((poi) => [poi.id, poi]));
  let poiByBuildingId = buildPoiBuildingMap(pois);

  /** 近档地标精模：位置 / 朝向 / 桥型全部由当前城的道路、POI 与建筑记录派生 */
  let landmarkDefinitions: LandmarkDefinition[] = [];

  function applyLandmarks(assets: LoadedAssets): void {
    landmarkDefinitions = buildLandmarkDefinitions({
      cityId: assets.cityId,
      roads: assets.roads.items,
      buildings: assets.buildings.records,
      poiFile: assets.poiFile,
      frame: enuFrame,
      heightAt: (x, z) => sceneBundle.heightAt(x, z),
      landmarkBuildingId: sceneBundle.getLandmarkBuildingId(),
    });
    sceneBundle.setLandmarks(landmarkDefinitions);
  }

  applyLandmarks(loaded);

  function buildPoisForCity(assets: LoadedAssets): Poi[] {
    if (assets.poiFile && assets.poiFile.length > 0) {
      return buildPoisFromFile(
        assets.poiFile,
        enuFrame,
        (x, z) => sceneBundle.heightAt(x, z),
        assets.buildings.records,
      );
    }
    return buildPois({
      parks: assets.parks,
      roads: assets.roads,
      buildings: assets.buildings.records,
      frame: enuFrame,
      heightAt: (x, z) => sceneBundle.heightAt(x, z),
      landmarkBuildingId: sceneBundle.getLandmarkBuildingId(),
    });
  }

  // 路名烘焙：57 个唯一名称剔除 2 个桥名后烘焙 55 条 → 2048 图集 → 1 个合并网格
  const roadNameStats = await sceneBundle.setRoadNames(
    loaded.roads.items,
    pois.map((poi) => poi.titleZh),
  );
  console.info('[road-names]', roadNameStats);

  const labelRoot = document.querySelector<HTMLElement>('#label-layer');
  const cardRoot = document.querySelector<HTMLElement>('#detail-card');
  if (!labelRoot || !cardRoot) throw new Error('缺少标签层或详情卡容器');

  const labels = new LabelLayer({
    root: labelRoot,
    projector: (east, north) => sceneBundle.projectToScreen(east, north),
    onSelect: (spec) => handleSelect(spec),
  });
  labels.setSpecs(buildLabelSpecs(loaded, pois));
  labels.setCap(quality.tier === 'low' ? LABEL_CAP.low : LABEL_CAP.default);

  // 展示模式标签层：圆形图标 + 胶囊 + 引线，每城 10–14 个，与标准标签互不复用 DOM
  const displayLabelRoot = document.querySelector<HTMLElement>('#display-labels');
  if (!displayLabelRoot) throw new Error('缺少展示模式标签容器');
  const displayLabels = new DisplayLabelLayer({
    root: displayLabelRoot,
    projector: (east, north) => sceneBundle.projectToScreen(east, north),
    // 只有能对应到五处地标的标签可点击（神农城标签也能点中神农塔）
    isSelectable: (spec) =>
      resolveLandmarkForLabel(landmarkDefinitions, { name: spec.name }) !== null,
    onSelect: (spec) => focusLandmarkFromLabel(spec),
  });
  displayLabels.setVisible(false);
  displayLabels.setSpecs(buildDisplayLabels(pois, loaded.water));

  const card = createDetailCard(cardRoot);
  let activeLabelId: string | null = null;

  /** 用一批已加载资产重建地形 / 建筑 / 图层 / POI / 标签；路名异步烘焙不阻塞切城 */
  async function applyCityAssets(assets: LoadedAssets): Promise<void> {
    loaded = assets;
    cityId = assets.cityId;
    enuFrame = createEnuFrame(assets.manifest.dataset.origin);

    sceneBundle.setTerrain(assets.terrain);
    sceneBundle.setBakedAO(assets.ao);
    sceneBundle.setBuildings(assets.buildings, assets.footprints);
    sceneBundle.setParks(assets.parks.items, cityId);
    sceneBundle.setRoads(assets.roads.items);
    sceneBundle.setWater(assets.water);

    pois = buildPoisForCity(assets);
    poisById = new Map(pois.map((poi) => [poi.id, poi]));
    poiByBuildingId = buildPoiBuildingMap(pois);
    applyLandmarks(assets);

    sceneBundle.clearRoadNames();
    rebuildRoadNamesAsync(assets, pois.map((poi) => poi.titleZh));

    labels.setSpecs(buildLabelSpecs(assets, pois));
    labels.setCap(quality.tier === 'low' ? LABEL_CAP.low : LABEL_CAP.default);
    labels.setFocus(null);
    displayLabels.setSpecs(buildDisplayLabels(pois, assets.water));
    activeLabelId = null;

    assetSummary = summarize(assets, quality.tier);
    assetSummary.activeDemLevel = quality.profile.demLevel;
  }

  let roadNameToken = 0;
  let roadNameQueue: Promise<void> = Promise.resolve();

  /** 路名图集首次烘焙要 2–4s（软件 canvas PNG），放到切城之后异步做，保证切城 ≤1s */
  function rebuildRoadNamesAsync(assets: LoadedAssets, excludeNames: readonly string[]): void {
    const token = (roadNameToken += 1);
    roadNameQueue = roadNameQueue.then(async () => {
      if (token !== roadNameToken) return;
      try {
        const stats = await sceneBundle.setRoadNames(assets.roads.items, excludeNames);
        if (token !== roadNameToken) {
          sceneBundle.clearRoadNames();
          return;
        }
        console.info(`[road-names:${assets.cityId}]`, stats);
        hud.update(getSnapshot());
      } catch (error) {
        console.error('[road-names]', error);
      }
    });
  }

  let citySwitching = false;
  let lastCitySwitchMs: number | null = null;
  let lastCitySwitchSource: 'cache' | 'network' | null = null;
  let cityLoadingHideTimer = 0;

  /** 展示模式切城加载反馈：缓存未命中 / 等待预取时显示，避免点击后无响应 */
  function setCityLoading(visible: boolean, text?: string): void {
    const root = document.querySelector<HTMLElement>('#display-loading');
    const label = document.querySelector<HTMLElement>('#display-loading-text');
    if (label && text) label.textContent = text;
    if (root) root.hidden = !visible;
  }

  function showCitySwitchError(nextCity: CityId, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    hud.setStatus(`切城失败：${message}`);
    if (!displayActive) return;
    setCityLoading(true, `切换到${cityOption(nextCity).nameZh}失败，请重试`);
    window.clearTimeout(cityLoadingHideTimer);
    cityLoadingHideTimer = window.setTimeout(() => setCityLoading(false), 3_000);
  }

  /** 运行时切城：优先用预取缓存，未就绪时给出可见加载反馈 → 重建全部图层 → 复位相机 */
  async function switchCity(
    nextCity: CityId,
    options: { updateUrl?: boolean } = {},
  ): Promise<number> {
    if (citySwitching) throw new Error('城市切换正在进行中');
    if (benchRunning) throw new Error('基准采集期间不能切换城市');
    if (nextCity === cityId) return lastCitySwitchMs ?? 0;

    const startedAt = performance.now();
    const nextNameZh = cityOption(nextCity).nameZh;
    citySwitching = true;
    let switched = false;
    let source: 'cache' | 'network' = 'cache';
    try {
      // 1) 已就绪的预取缓存直接取用，不显示加载反馈
      let assets = prefetcher.take(nextCity);
      if (assets) {
        hud.setStatus(`切换到${nextNameZh}：使用预取缓存…`);
      } else {
        // 2) 预取还在路上：等它完成，不重复发请求；期间显示加载反馈
        if (prefetcher.isPending(nextCity)) {
          setCityLoading(true, `正在准备${nextNameZh}资产…`);
          hud.setStatus(`切换到${nextNameZh}：等待预取完成…`);
          assets = await prefetcher.waitFor(nextCity);
        }
        // 3) 没有缓存或预取失败：降级回按需加载
        if (!assets) {
          source = 'network';
          setCityLoading(true, `正在加载${nextNameZh}资产…`);
          hud.setStatus(`切换到${nextNameZh}：加载资产…`);
          assets = await loadAssets(nextCity);
        }
      }

      // 先清交互与旧城市 DOM，再替换场景对象
      closeAll();
      card.close();
      sceneBundle.cancelFlight();
      sceneBundle.cancelFocus();
      sceneBundle.setHighlight(null);
      labels.setSpecs([]);
      displayLabels.setSpecs([]);

      await applyCityAssets(assets);
      sceneBundle.applyQuality(quality.profile);
      sceneBundle.resetView();
      clearDisplayFocusChrome();
      // 三档着色器已在冷启动预热过，切城只需换几何/纹理，不再重复预热（真机 <1s 的关键）

      lastCitySwitchMs = Math.round(performance.now() - startedAt);
      lastCitySwitchSource = source;
      setCityLoading(false);
      if (options.updateUrl !== false) {
        const url = new URL(window.location.href);
        url.searchParams.set('city', nextCity);
        history.replaceState(null, '', url);
      }
      hud.setCity(nextCity);
      refreshDisplayChrome();
      hud.setStatus(
        `${describeStatus(quality.profile, assetSummary, nextNameZh)} · ` +
          `切城 ${lastCitySwitchMs}ms（${source === 'cache' ? '预取缓存' : '按需加载'}）`,
      );
      hud.update(getSnapshot());
      switched = true;
      return lastCitySwitchMs;
    } catch (error) {
      setCityLoading(false);
      showCitySwitchError(nextCity, error);
      throw error;
    } finally {
      citySwitching = false;
      // 切城成功后再空闲预取旧城；切城进行中直接调度会被 guard 挡掉
      if (switched) scheduleCityPrefetch();
    }
  }

  /**
   * 展示模式空闲预取另一城：只在首帧 ready 之后、非基准、非切城中启动；
   * 失败只记录状态，不抛出、不重试，切城自然降级为按需加载。
   */
  function scheduleCityPrefetch(): void {
    if (!ready || !displayActive || benchRunning || citySwitching) return;
    const target = otherCityId(cityId);
    prefetchTarget = target;
    if (!prefetcher.shouldPrefetch(target)) return;

    void prefetcher.prefetch(target).then((assets) => {
      const state = prefetcher.getState(target);
      if (!assets) {
        console.warn('[city-prefetch] 预取失败，切城时回退按需加载', {
          cityId: target,
          error: state.error,
        });
        return;
      }
      console.info('[city-prefetch] 预取完成', {
        cityId: target,
        bytes: state.bytes,
        durationMs: state.durationMs,
        requestedAtMs: Math.round(state.requestedAtMs ?? 0),
        startedAtMs: Math.round(state.startedAtMs ?? 0),
      });
    });
  }

  function currentPoiId(): string | null {
    return activeLabelId !== null && poisById.has(activeLabelId) ? activeLabelId : null;
  }

  function closeAll(): void {
    card.close();
    sceneBundle.cancelFocus();
    sceneBundle.cancelFlight();
    sceneBundle.setHighlight(null);
    labels.setFocus(null);
    activeLabelId = null;
  }

  function focusLabel(spec: LabelSpec): void {
    card.close();
    // 标签聚焦与 3D 高亮互斥
    sceneBundle.setHighlight(null);
    sceneBundle.focusOn(spec.east, spec.north);
    labels.setFocus(spec.id);
    activeLabelId = spec.id;
  }

  const POI_KIND_LABEL: Readonly<Record<Poi['kind'], string>> = {
    landmark: 'POI · 地标',
    park: 'POI · 公园',
    bridge: 'POI · 桥梁',
  };

  function openPoiCard(poi: Poi): number {
    // 卡片与聚焦互斥；飞行由 flyTo 负责，600ms 后落点误差写进快照
    sceneBundle.cancelFocus();
    labels.setFocus(null);

    const elapsed = card.open({
      id: poi.id,
      mode: 'poi',
      titleZh: poi.titleZh,
      titleEn: poi.titleEn,
      body: poi.body,
      source: poi.source,
      lat: poi.lat,
      lon: poi.lon,
      elevation: poi.elevation,
      illustrationLabel: poi.illustrationLabel,
      kindLabel: POI_KIND_LABEL[poi.kind],
    });
    sceneBundle.flyTo(poi.east, poi.north);
    activeLabelId = poi.id;
    return elapsed;
  }

  function openBuildingCard(buildingId: number, record: BuildingRecord): number {
    const elevation = sceneBundle.heightAt(record.x, record.z);
    const geo = enuFrame.fromScene({ x: record.x, y: elevation, z: record.z });
    const isOsm = (record.flags & BUILDING_FLAGS.SOURCE_OSM) !== 0;
    const material = MATERIAL_LABELS[record.materialId] ?? 'other';

    sceneBundle.cancelFocus();
    labels.setFocus(null);
    activeLabelId = null;

    return card.open({
      id: `building-${buildingId}`,
      mode: 'building',
      titleZh: `建筑 #${buildingId}`,
      titleEn: `Building #${buildingId}`,
      body:
        `普通建筑体块：${isOsm ? 'OSM 轮廓 AABB' : '程序化盒体'}，材质 ${material}。` +
        '高度与占地来自 M0 建筑二进制记录，未接真实楼层 / 竣工资料。',
      source: isOsm
        ? 'OSM 建筑轮廓（buildings_filled.geojson）→ 32B 记录 AABB'
        : '程序化占位体块（构建脚本生成）',
      lat: geo.lat,
      lon: geo.lon,
      elevation,
      kindLabel: '普通建筑',
      heightM: record.height,
      floors: Math.max(1, Math.round(record.height / 3.2)),
      footprintM2: record.width * record.depth,
      heightSource:
        'buildings.bin height 字段（构建脚本取自 buildings_filled.geojson，缺省 6m）',
    });
  }

  /** 旧调用方的兜底：有 detail 但不在 POI 表里的标签 */
  function openSpecCard(spec: LabelSpec): void {
    if (!spec.detail) {
      focusLabel(spec);
      return;
    }
    sceneBundle.cancelFocus();
    sceneBundle.setHighlight(null);
    labels.setFocus(null);

    const elevation = sceneBundle.heightAt(spec.east, -spec.north);
    const geo = enuFrame.fromScene({ x: spec.east, y: elevation, z: -spec.north });
    card.open({
      ...spec.detail,
      id: spec.id,
      mode: 'poi',
      lat: geo.lat,
      lon: geo.lon,
      elevation,
      illustrationLabel: 'AI 示意插画占位',
    });
    activeLabelId = spec.id;
  }

  /** 3D 拾取命中后统一入口：高亮 + 开 POI 卡 / 普通建筑卡 */
  function selectBuilding(buildingId: number): void {
    const record = sceneBundle.getBuildingRecord(buildingId);
    if (!record) return;

    // 3D 点选与标签聚焦互斥
    labels.setFocus(null);
    sceneBundle.setHighlight(buildingId);

    const poi = poiByBuildingId.get(buildingId);
    let openMs: number;
    if (poi) {
      openMs = openPoiCard(poi);
    } else {
      openMs = openBuildingCard(buildingId, record);
    }

    const pickMs = sceneBundle.getLastPickMs();
    hud.setStatus(
      `拾取建筑 #${buildingId}${poi ? ` · ${poi.titleZh}` : ' · 普通建筑'} · ` +
        `${pickMs === null ? '—' : pickMs.toFixed(1)}ms · 开卡 ${openMs.toFixed(1)}ms`,
    );
  }

  function handleSelect(spec: LabelSpec): void {
    // 再点同一标签：取消聚焦 / 关卡
    if (activeLabelId === spec.id) {
      closeAll();
      return;
    }
    // 远层 / 中层点击只聚焦，近层点击才开卡
    if (labels.getLayer() === 'near') {
      const poi = poisById.get(spec.id);
      if (poi) {
        // 标签开卡不保留建筑高亮
        sceneBundle.setHighlight(null);
        openPoiCard(poi);
        return;
      }
      if (spec.detail) {
        openSpecCard(spec);
        return;
      }
    }
    focusLabel(spec);
  }

  let ready = false;
  let logged = false;

  /* --------------------------- 基准模式 --------------------------- */

  const benchTimeline = new BenchTimeline({ seconds: benchSeconds });
  // cycle：总时长均分 4 段，每段重跑一遍「近 → 中 → 远」机位，便于横向比较三档
  const cyclePlan = benchMode === 'cycle' ? buildCyclePlan({ seconds: benchSeconds }) : [];
  // switch：总时长均分 6 段，固定机位跑 low ↔ high，专门量切档耗时
  const switchPlan =
    benchMode === 'switch'
      ? buildCyclePlan({ seconds: benchSeconds, tiers: SWITCH_TIERS })
      : [];
  // display：标准 → 全景 → 500m → 全景 → 标准，五段等分
  const displayPlan =
    benchMode === 'display'
      ? buildDisplayPlan({ seconds: benchSeconds, tier: initialTier })
      : [];
  const benchSegmentPlan =
    benchMode === 'cycle'
      ? cyclePlan
      : benchMode === 'switch'
        ? switchPlan
        : benchMode === 'display'
          ? displayPlan
          : [];
  const cyclePoseTimeline = new BenchTimeline({
    seconds:
      cyclePlan.length > 0
        ? Math.max(1, (cyclePlan[0].endMs - cyclePlan[0].startMs) / 1000)
        : 1,
  });
  const benchFrames: BenchFrame[] = [];
  const benchSwitches: BenchSwitchTiming[] = [];
  /** display 场景每段的进入 / 退出 / 推拉同步耗时，下标与 displayPlan 一致 */
  const benchPhaseTransitions: (number | null)[] = [];
  const benchHeapSamples: HeapSample[] = [];
  // 手动切档 + 看门狗降档 + cycle 自动切档统一记在这里，采集开始时清空
  const tierLog = new TierChangeLog();
  let nextHeapSampleAt = LONG_HEAP_INTERVAL_MS;
  let nextBucketLogAt = LONG_BUCKET_MS;
  let benchRunning = benchEnabled;
  let benchStartAt: number | null = null;
  let benchStartTier: QualityTier = initialTier;
  /** 切档后的第一帧只预热、不计入 steady */
  let benchWarmupLeft = 0;
  let benchResult: BenchResult | null = null;
  let benchPanel: BenchPanel | null = null;
  let lastFrameTimestamp: number | null = null;
  let lastPanelUpdateAt = 0;
  let hudPaused = false;
  /** display 场景：已执行的阶段下标；-1 表示还没进入任何展示阶段 */
  let benchDisplayPhase = -1;
  /** display 场景进入展示模式时的默认机位距离（本机 1440×900 约 12068m） */
  let benchDisplayBaseDistance: number | null = null;

  function pushHeapSample(atMs: number): void {
    const usedMB = readHeapMB();
    if (usedMB === null) return;
    benchHeapSamples.push({ atMs: Math.round(atMs), usedMB });
  }

  function beginBench(timestamp: number): void {
    // cycle 固定 high 起跑、switch 固定 low 起跑；entry / manual 走 URL 指定的档位
    if (benchMode === 'cycle' && quality.tier !== 'high') quality.set('high');
    if (benchMode === 'switch' && quality.tier !== 'low') quality.set('low');
    benchStartAt = timestamp;
    benchStartTier = quality.tier;
    tierLog.reset();
    benchFrames.length = 0;
    benchSwitches.length = 0;
    benchPhaseTransitions.length = 0;
    benchDisplayPhase = -1;
    benchDisplayBaseDistance = null;
    benchHeapSamples.length = 0;
    nextHeapSampleAt = LONG_HEAP_INTERVAL_MS;
    nextBucketLogAt = LONG_BUCKET_MS;
    benchWarmupLeft = 0;
    pushHeapSample(0);
    benchPanel = benchPanel ?? createBenchPanel();
    benchPanel.setRunning(0, quality.tier, benchMode);
    hudPaused = true;
    labels.setPaused(true);
    const hint =
      benchMode === 'manual'
        ? ' · 进度约 25% 点 mid、50% 点 low、75% 点 high'
        : benchMode === 'switch'
          ? ' · 脚本 low ↔ high 自动切档'
          : benchMode === 'display'
            ? ' · 脚本进入展示 / 推近 500m / 还原 / 退出'
            : '';
    hud.setStatus(`基准模式采集中 · ${benchMode} · ${benchSeconds}s · ${quality.tier}${hint}`);
  }

  function readViewport(): BenchViewport {
    return {
      width: canvas.clientWidth || 1,
      height: canvas.clientHeight || 1,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      renderPixelRatio: sceneBundle.renderer.getPixelRatio(),
    };
  }

  function finishBench(elapsedMs: number): void {
    benchRunning = false;
    hudPaused = false;
    labels.setPaused(false);
    // 极低帧率下可能还没走到退出阶段，采完强制回到标准模式，避免把页面留在展示态
    if (benchMode === 'display' && displayActive) {
      setDisplayMode(false, { updateUrl: false });
    }

    if (benchHeapSamples.length === 0 || benchHeapSamples[benchHeapSamples.length - 1].atMs < elapsedMs) {
      pushHeapSample(elapsedMs);
    }

    const result = buildBenchResult({
      startedAt: new Date(Date.now() - elapsedMs).toISOString(),
      mode: benchMode,
      tier: initialTier,
      tierAtStart: benchStartTier,
      tierAtEnd: quality.tier,
      durationSeconds: benchSeconds,
      frames: benchFrames,
      warmupFrames: benchWarmupFrames,
      startAtMs: benchStartAt ?? 0,
      cyclePlan: benchSegmentPlan.length > 0 ? benchSegmentPlan : undefined,
      switches:
        benchMode === 'cycle' || benchMode === 'switch' || benchMode === 'manual'
          ? benchSwitches
          : undefined,
      phaseTransitions: benchMode === 'display' ? benchPhaseTransitions : undefined,
      bucketMs: LONG_BUCKET_MS,
      viewport: readViewport(),
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      gpu: readGpuInfo(sceneBundle.renderer),
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      firstInteractiveMs: getSnapshot().firstInteractiveMs,
      prewarmMs: prewarm.elapsedMs,
      tierEvents: tierLog.list(),
      // cycle / switch / manual / display 都由脚本或操作者控档，关掉看门狗避免抢档
      watchdogEnabled: !['cycle', 'switch', 'manual', 'display'].includes(benchMode),
      assetsBytes: assetSummary.totalBytes,
      heapUsedMB: readHeapMB(),
      heapSeries: benchHeapSamples,
      poses: ['long', 'entry', 'manual', 'switch', 'display'].includes(benchMode)
        ? 1
        : BENCH_POSES.length,
    });
    benchResult = result;
    benchPanel?.setResult(result);

    const summary =
      result.segments.length > 0
        ? `${result.segments.length} 段 · ` +
          result.segments
            .map(
              (segment) =>
                `${segment.label ?? segment.tier} P95 ${segment.stats.steady.p95}ms`,
            )
            .join(' / ')
        : benchMode === 'long'
          ? `${result.buckets.length} 个 P95 桶 · heap ${result.heapSummary?.deltaMB ?? '—'}MB`
          : `P95 ${result.stats.steady.p95}ms（steady）`;
    hud.setStatus(
      `基准完成 · ${summary} · draw call ${result.rendererStats.avgDrawCalls} · ${result.tierAtEnd}`,
    );
    hud.update(getSnapshot());
    console.info('[bench] result', result);
  }

  function collectBenchFrame(
    timestamp: number,
    deltaMs: number,
    info: { calls: number; triangles: number },
  ): void {
    if (benchStartAt === null || deltaMs <= 0) return;
    const elapsed = timestamp - benchStartAt;
    // cycle / switch 段首稳定窗口也不进 steady（display 的 settleMs 为 0，不影响）
    const cycleSettling =
      benchSegmentPlan.length > 0 && cycleSegmentAt(benchSegmentPlan, elapsed).settling;
    benchFrames.push({
      timestampMs: timestamp,
      frameMs: deltaMs,
      drawCalls: info.calls,
      triangles: info.triangles,
      tier: quality.tier,
      // 启动预热帧 / cycle 段首稳定窗口 / 切档后首帧都不进 steady
      warmup:
        benchWarmupLeft > 0 ||
        benchFrames.length < benchWarmupFrames ||
        cycleSettling,
    });
    if (benchWarmupLeft > 0) benchWarmupLeft -= 1;

    if (elapsed >= nextHeapSampleAt) {
      pushHeapSample(elapsed);
      while (nextHeapSampleAt <= elapsed) nextHeapSampleAt += LONG_HEAP_INTERVAL_MS;
    }

    // long：每 60s 打一个桶到控制台，跑完 JSON 里是完整 buckets
    if (benchMode === 'long' && elapsed >= nextBucketLogAt) {
      const buckets = buildBuckets(benchFrames, LONG_BUCKET_MS, nextBucketLogAt, benchStartAt);
      const latest = buckets[buckets.length - 1];
      if (latest) {
        console.info('[bench] bucket', {
          index: latest.index,
          startMs: latest.startMs,
          endMs: latest.endMs,
          ...latest.stats,
          ...latest.rendererStats,
        });
      }
      nextBucketLogAt += LONG_BUCKET_MS;
    }

    if (benchPanel && timestamp - lastPanelUpdateAt > 500) {
      lastPanelUpdateAt = timestamp;
      const progress =
        benchMode === 'pose'
          ? benchTimeline.progress(elapsed)
          : Math.min(1, elapsed / (benchSeconds * 1000));
      benchPanel.setRunning(progress, quality.tier, benchMode);
    }
    if (elapsed >= benchSeconds * 1000) finishBench(elapsed);
  }

  /** 切档后的第一帧要重建索引 / 上传缓冲，单独算预热，不污染 steady */
  function markTierChangeWarmup(): void {
    if (benchRunning && benchStartAt !== null) benchWarmupLeft = 1;
  }

  /** cycle 自动切档：记录 quality.set 的同步耗时，首帧按 warmup 处理 */
  function switchBenchTier(tier: QualityTier, timestamp: number): void {
    const from = quality.tier;
    if (from === tier) return;
    const startedAt = performance.now();
    quality.set(tier);
    const applyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    tierLog.recordBench({ from, to: tier, atMs: timestamp });
    benchSwitches.push({ atMs: timestamp, from, to: tier, applyMs });
    markTierChangeWarmup();
    hud.setStatus(`基准切档 ${from} → ${tier} · apply ${applyMs}ms`);
  }

  function handleDowngrade(event: DowngradeEvent): void {
    tierLog.recordWatchdog(event);
    markTierChangeWarmup();
    quality.set(event.to);
    hud.setStatus(
      `看门狗降档：${event.from} → ${event.to}（窗口 P95 ${event.windowP95}ms > ${event.budgetMs.toFixed(1)}ms）`,
    );
  }

  /** 手动切档（HUD 按钮 / __PERF_API__）：同样写进 tierEvents，source = manual */
  function changeTierManually(tier: QualityTier): QualityProfile {
    const from = quality.tier;
    if (tier === from) return quality.profile;

    const startedAt = performance.now();
    tierLog.recordManual({
      from,
      to: tier,
      atMs: startedAt,
      windowP95: watchdog.windowP95 > 0 ? watchdog.windowP95 : null,
    });
    markTierChangeWarmup();
    quality.set(tier);
    const applyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    // manual 基准：切档耗时与 cycle 的 switchBenchTier 同口径，供事后切段
    if (benchRunning && benchMode === 'manual') {
      benchSwitches.push({ atMs: startedAt, from, to: tier, applyMs });
      hud.setStatus(`手动切档 ${from} → ${tier} · apply ${applyMs}ms`);
    }
    return quality.profile;
  }

  const hud: Hud = createHud({
    cities: CITY_OPTIONS,
    initialCity: cityId,
    onCityChange: (next: string) => {
      if (next === cityId) return;
      void switchCity(next as CityId).catch((error: unknown) => {
        console.error('[city-switch]', error);
        hud.setStatus(`切城失败：${error instanceof Error ? error.message : String(error)}`);
      });
    },
    onQualityChange: (tier: QualityTier) => {
      changeTierManually(tier);
    },
    onResetView: () => {
      closeAll();
      sceneBundle.resetView();
    },
    onToggleHighlight: () => {
      sceneBundle.setHighlightEnabled(!sceneBundle.isHighlightEnabled());
      hud.update(getSnapshot());
    },
    onToggleLabels: () => {
      labels.setVisible(!labels.isVisible());
      hud.update(getSnapshot());
    },
    onToggleDisplay: () => {
      setDisplayMode(!displayActive);
    },
  });

  /* --------------------------- 展示模式 --------------------------- */

  const displayRoot = document.querySelector<HTMLElement>('#display-ui');
  const displayTitleZh = document.querySelector<HTMLElement>('#display-title-zh');
  const displayTitleEn = document.querySelector<HTMLElement>('#display-title-en');
  const displayCitySelect = document.querySelector<HTMLSelectElement>('#display-city-select');
  const displayExitButton = document.querySelector<HTMLButtonElement>('#display-exit');
  const displayFocusButton = document.querySelector<HTMLButtonElement>('#display-focus');
  const displayFocusName = document.querySelector<HTMLElement>('#display-focus-name');

  if (displayCitySelect) {
    displayCitySelect.textContent = '';
    for (const city of CITY_OPTIONS) {
      const optionEl = document.createElement('option');
      optionEl.value = city.id;
      optionEl.textContent = city.nameZh;
      displayCitySelect.append(optionEl);
    }
    displayCitySelect.value = cityId;
  }

  let displayActive = false;
  let standardLabelsVisible = labels.isVisible();
  let cityAtDisplayEntry: CityId | null = null;
  let displaySwitchMs: number | null = null;

  function refreshDisplayChrome(): void {
    const title = displayTitle(cityId);
    if (displayTitleZh) displayTitleZh.textContent = title.zh;
    if (displayTitleEn) displayTitleEn.textContent = title.en;
    if (displayCitySelect) displayCitySelect.value = cityId;
  }

  /** 右上角聚焦胶囊：只在聚焦 / 动画期间出现，文案「地标名 · 返回全景」 */
  let focusCapsuleKey = '';
  function syncDisplayFocusCapsule(): void {
    const focus = sceneBundle.getLandmarkFocus();
    const key =
      displayActive && focus.phase !== 'idle'
        ? `${focus.phase}:${focus.id ?? ''}:${focus.titleZh ?? ''}`
        : '';
    if (key === focusCapsuleKey) return;
    focusCapsuleKey = key;
    if (!key) {
      displayFocusButton?.setAttribute('hidden', '');
      return;
    }
    if (displayFocusName && focus.titleZh) displayFocusName.textContent = focus.titleZh;
    displayFocusButton?.setAttribute(
      'aria-label',
      `${focus.titleZh ?? '地标'} · 返回全景`,
    );
    displayFocusButton?.removeAttribute('hidden');
  }

  /** 点击地标标签 = 点中地标本体：聚焦到对应地标 */
  function focusLandmarkFromLabel(spec: DisplayLabelSpec): void {
    if (!displayActive) return;
    const definition = resolveLandmarkForLabel(landmarkDefinitions, { name: spec.name });
    if (!definition) return;
    sceneBundle.focusLandmark(definition.id);
    syncDisplayFocusCapsule();
  }

  /** 退出展示 / 切城时清掉悬停光标与聚焦胶囊，避免残留 */
  function clearDisplayFocusChrome(): void {
    sceneBundle.setLandmarkHover(null);
    canvas.style.cursor = '';
    focusCapsuleKey = '';
    displayFocusButton?.setAttribute('hidden', '');
  }

  /**
   * 进入 / 退出展示模式。
   * - 进入：藏标准 HUD 与 DOM 标签，切展示机位 / 配色 / 云，写 URL `?view=display`；
   * - 退出：完整恢复原 HUD、标签可见性与相机参数；展示期间切过城则回到当前城市初始视角。
   */
  function setDisplayMode(
    active: boolean,
    options: { updateUrl?: boolean } = {},
  ): boolean {
    if (active === displayActive) return displayActive;
    const startedAt = performance.now();
    displayActive = active;

    if (active) {
      closeAll();
      standardLabelsVisible = labels.isVisible();
      labels.setVisible(false);
      cityAtDisplayEntry = cityId;
      sceneBundle.setDisplayMode(true);
      clearDisplayFocusChrome();
      displayLabels.setVisible(true);
      refreshDisplayChrome();
      displayRoot?.removeAttribute('hidden');
      document.documentElement.dataset.display = '1';
      // 进入展示后再空闲预取另一城；ready 之前调用会被 schedule 内部挡掉
      scheduleCityPrefetch();
    } else {
      sceneBundle.setDisplayMode(false);
      clearDisplayFocusChrome();
      displayLabels.setVisible(false);
      labels.setVisible(standardLabelsVisible);
      displayRoot?.setAttribute('hidden', '');
      document.documentElement.dataset.display = '0';
      if (cityAtDisplayEntry !== null && cityAtDisplayEntry !== cityId) {
        sceneBundle.resetView();
      }
      cityAtDisplayEntry = null;
    }
    displaySwitchMs = Math.round(performance.now() - startedAt);

    if (options.updateUrl !== false) {
      history.replaceState(null, '', withDisplayView(window.location.href, active));
    }
    hud.update(getSnapshot());
    return displayActive;
  }

  displayExitButton?.addEventListener('click', () => setDisplayMode(false));

  const handleFocusCapsuleClick = (): void => {
    sceneBundle.returnFromLandmarkFocus();
    syncDisplayFocusCapsule();
  };
  displayFocusButton?.addEventListener('click', handleFocusCapsuleClick);

  displayCitySelect?.addEventListener('change', () => {
    const next = displayCitySelect.value;
    if (!next || next === cityId) return;
    void switchCity(next as CityId).catch((error: unknown) => {
      // 展示模式下失败原因已写进加载反馈，不再重复打 console.error
      console.warn('[city-switch]', error);
    });
  });

  // 单一入口：按钮 / URL / 存储 / 脚本 API 都从这里重新应用档位
  const unsubscribeQuality = quality.onChange((profile) => {
    watchdog.reset(profile.tier);
    assetSummary.activeDemLevel = profile.demLevel;
    labels.setCap(profile.tier === 'low' ? LABEL_CAP.low : LABEL_CAP.default);
    sceneBundle.applyQuality(profile);
    hud.setTier(profile.tier);
    hud.setStatus(describeStatus(profile, assetSummary, cityOption(cityId).nameZh));
    persistTier(storage, profile.tier);
  });

  sceneBundle.applyQuality(quality.profile);
  hud.setTier(quality.tier);
  hud.setStatus('加载真实资产…');

  // 冷启动 URL 进入展示模式：在预热前切换，让材质 / 着色器按展示配色完成编译
  if (initialDisplay) setDisplayMode(true, { updateUrl: false });

  // 冷启动预热：三档各编译一遍 + 静默渲染一帧，加载遮罩（data-app-ready）等这里结束才撤
  const prewarm = await sceneBundle.prewarm([
    QUALITY_PROFILES.high,
    QUALITY_PROFILES.mid,
    QUALITY_PROFILES.low,
  ]);
  hud.setStatus(`预热完成 · ${prewarm.elapsedMs}ms · ${prewarm.frames} 帧 · ${prewarm.tiers.join('/')}`);

  const resizeObserver = new ResizeObserver(() => sceneBundle.resize());
  resizeObserver.observe(canvas);

  // 点击空白（非拖拽）清除选中；点中建筑开对应卡；展示模式点中地标则聚焦
  let pointerStart: { x: number; y: number } | null = null;
  const onPointerDown = (event: PointerEvent): void => {
    pointerStart = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: PointerEvent): void => {
    const start = pointerStart;
    pointerStart = null;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;

    // 展示模式：只拾取地标，点空白不聚焦、也不误开详情卡
    if (displayActive) {
      const landmark = sceneBundle.pickLandmark(event.clientX, event.clientY);
      if (!landmark) return;
      sceneBundle.focusLandmark(landmark.id);
      syncDisplayFocusCapsule();
      return;
    }

    // 飞行中拾取暂停：点击直接忽略，不误清当前卡片
    if (sceneBundle.isFlying()) return;

    const buildingId = sceneBundle.pickBuilding(event.clientX, event.clientY);
    if (buildingId === null) {
      closeAll();
      return;
    }
    selectBuilding(buildingId);
  };

  // 悬停地标：光标变手型 + 顶点色轻微提亮；按帧合并，拖拽期间不拾取
  let hoverFrame = 0;
  let hoverPoint: { x: number; y: number } | null = null;
  const clearLandmarkHover = (): void => {
    if (hoverFrame !== 0) {
      cancelAnimationFrame(hoverFrame);
      hoverFrame = 0;
    }
    hoverPoint = null;
    sceneBundle.setLandmarkHover(null);
    canvas.style.cursor = '';
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!displayActive) return;
    if (event.buttons !== 0) {
      clearLandmarkHover();
      return;
    }
    hoverPoint = { x: event.clientX, y: event.clientY };
    if (hoverFrame !== 0) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const point = hoverPoint;
      if (!point || !displayActive) return;
      if (sceneBundle.isLandmarkFocusAnimating()) {
        sceneBundle.setLandmarkHover(null);
        canvas.style.cursor = '';
        return;
      }
      const landmark = sceneBundle.pickLandmark(point.x, point.y);
      sceneBundle.setLandmarkHover(landmark?.id ?? null);
      canvas.style.cursor = landmark ? 'pointer' : '';
    });
  };
  const onPointerLeave = (): void => clearLandmarkHover();

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (displayActive) {
      // 聚焦中按 ESC 先回全景，仍在展示模式；未聚焦才退出展示
      if (sceneBundle.getLandmarkFocus().phase !== 'idle') {
        sceneBundle.returnFromLandmarkFocus();
        syncDisplayFocusCapsule();
        return;
      }
      setDisplayMode(false);
      return;
    }
    closeAll();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('keydown', onKeyDown);

  function getSnapshot(): PerfSnapshot {
    const cameraState = sceneBundle.getCameraState();
    return {
      ...monitor.getReport(),
      tier: quality.tier,
      dpr: sceneBundle.renderer.getPixelRatio(),
      shadowMapSize: quality.profile.shadowMapSize,
      labelMax: quality.profile.labelMax,
      renderedBuildings: sceneBundle.getRenderedBuildingCount(),
      assets: assetSummary,
      city: {
        id: cityId,
        nameZh: cityOption(cityId).nameZh,
        lastSwitchMs: lastCitySwitchMs,
        switchSource: lastCitySwitchSource,
        /** 最近一次预取任务（展示模式下的另一城） */
        prefetch: prefetchTarget ? prefetcher.getState(prefetchTarget) : null,
        buildings: assetSummary.buildingCount,
        bytes: assetSummary.totalBytes,
        edgeMeters: loaded.manifest.city?.edgeMeters ?? 4000,
        poiCount: pois.length,
      },
      footprints: sceneBundle.getFootprintStats(),
      roofDetail: sceneBundle.getRoofDetailStats(),
      ao: sceneBundle.getAOStats(),
      labels: labels.getStats(),
      roadNames: sceneBundle.getRoadNameStats(),
      parks: sceneBundle.getParkStats(),
      lod: {
        ...sceneBundle.getTerrainStats(),
        building: sceneBundle.getBuildingLodStats(),
        landmarks: sceneBundle.getLandmarkStats(),
      },
      camera: {
        x: cameraState.x,
        y: cameraState.y,
        z: cameraState.z,
        targetX: cameraState.targetX,
        targetY: cameraState.targetY,
        targetZ: cameraState.targetZ,
        distance: cameraState.distance,
        pixelsPerMeter: cameraState.pixelsPerMeter,
        clamped: cameraState.clamped,
        raisedFromTerrain: cameraState.raisedFromTerrain,
      },
      card: {
        open: card.isOpen(),
        lastOpenMs: card.getLastOpenMs(),
        id: card.getCurrentId(),
        kind: card.getCurrentMode(),
      },
      pick: {
        lastMs: sceneBundle.getLastPickMs(),
        selectedId: sceneBundle.getHighlight(),
        highlightEnabled: sceneBundle.isHighlightEnabled(),
        disabled: sceneBundle.isFlying(),
      },
      flight: sceneBundle.getFlightState(),
      poi: {
        total: pois.length,
        mapped: poiByBuildingId.size,
        selectedId: currentPoiId(),
      },
      display: {
        ...sceneBundle.getDisplayState(),
        labels: displayLabels.getStats(),
        lastSwitchMs: displaySwitchMs,
      },
      focus: activeLabelId,
      ready,
    };
  }

  /** display 基准：执行单个阶段的切换动作，并记录进入 / 退出 / 推拉的同步耗时 */
  function applyBenchDisplayPhase(index: number): void {
    const phase = displayPlan[index];
    if (!phase) return;
    const startedAt = performance.now();
    if (index === 1) {
      setDisplayMode(true, { updateUrl: false });
      // 默认全景机位距离（1440×900 下约 12068m），退出推拉时回到这里
      benchDisplayBaseDistance = sceneBundle.getDisplayState().distance;
    } else if (index === 2) {
      sceneBundle.setDisplayDistance(DISPLAY_BENCH_CLOSEUP_METERS);
    } else if (index === 3) {
      sceneBundle.setDisplayDistance(
        benchDisplayBaseDistance ?? DISPLAY_BENCH_CLOSEUP_METERS,
      );
    } else if (index === 4) {
      setDisplayMode(false, { updateUrl: false });
    }
    const transitionMs =
      index > 0 ? Math.round((performance.now() - startedAt) * 100) / 100 : null;
    if (transitionMs !== null) benchPhaseTransitions[index] = transitionMs;
    hud.setStatus(
      `基准阶段 ${index + 1}/${displayPlan.length} · ${phase.label}` +
        (transitionMs === null ? '' : ` · ${transitionMs}ms`),
    );
  }

  function advanceBenchDisplayPhase(target: number): void {
    while (benchDisplayPhase < target) {
      benchDisplayPhase += 1;
      applyBenchDisplayPhase(benchDisplayPhase);
    }
  }

  let rafId = 0;
  function frame(timestamp: number): void {
    const deltaMs = lastFrameTimestamp === null ? 0 : timestamp - lastFrameTimestamp;
    lastFrameTimestamp = timestamp;
    monitor.recordFrame(timestamp);

    // 基准模式：pose 走三机位巡航，cycle 每段重跑一遍，long / entry / manual / switch 固定机位
    if (benchRunning && benchStartAt === null && ready) beginBench(timestamp);
    if (benchRunning && benchStartAt !== null) {
      const elapsed = timestamp - benchStartAt;
      if ((benchMode === 'cycle' || benchMode === 'switch') && benchSegmentPlan.length > 0) {
        const { segment } = cycleSegmentAt(benchSegmentPlan, elapsed);
        if (quality.tier !== segment.tier) switchBenchTier(segment.tier, timestamp);
        if (benchMode === 'cycle') {
          const pose = cyclePoseTimeline.poseAt(elapsed - segment.startMs);
          sceneBundle.setView(pose.east, pose.north, pose.distance);
        } else {
          sceneBundle.setView(LONG_BENCH_POSE.east, LONG_BENCH_POSE.north, LONG_BENCH_POSE.distance);
        }
      } else if (benchMode === 'display' && displayPlan.length > 0) {
        const { segment } = cycleSegmentAt(displayPlan, elapsed);
        // 一帧跨过多个阶段时逐段补齐，避免低帧率下漏掉进入 / 退出
        advanceBenchDisplayPhase(segment.index);
        if (segment.index === 0 || segment.index === displayPlan.length - 1) {
          sceneBundle.setView(LONG_BENCH_POSE.east, LONG_BENCH_POSE.north, LONG_BENCH_POSE.distance);
        }
      } else if (benchMode === 'long' || benchMode === 'entry' || benchMode === 'manual') {
        sceneBundle.setView(LONG_BENCH_POSE.east, LONG_BENCH_POSE.north, LONG_BENCH_POSE.distance);
      } else {
        const pose = benchTimeline.poseAt(elapsed);
        sceneBundle.setView(pose.east, pose.north, pose.distance);
      }
    }

    sceneBundle.render();

    // 采集期间暂停标签重排 / 投影，避免把测量工具本身算进帧时间
    if (!hudPaused) {
      const cameraState = sceneBundle.getCameraState();
      labels.update(timestamp, {
        width: cameraState.width,
        height: cameraState.height,
        pixelsPerMeter: cameraState.pixelsPerMeter,
        cameraEast: cameraState.x,
        cameraNorth: -cameraState.z,
      });
      if (displayActive) {
        // 标签按缩放相位淡出：近景让位给建筑体块 / 窗格，不作为前景遮挡
        displayLabels.setZoomFade(displayLabelFade(displayDetail(cameraState.distance)));
        displayLabels.update({
          width: cameraState.width,
          height: cameraState.height,
        });
        // 聚焦动画在场景内推进，这里同步右上角胶囊（只在状态变化时写 DOM）
        syncDisplayFocusCapsule();
      }
    }

    const info = sceneBundle.renderer.info.render;
    monitor.updateRendererInfo({ calls: info.calls, triangles: info.triangles });
    if (benchRunning) collectBenchFrame(timestamp, deltaMs, info);

    // 自适应看门狗：滚动窗口 P95 连续超预算才降一档，只降不升。
    // cycle / switch / manual / display 由脚本或操作者控档，跳过看门狗避免污染分段统计。
    const scriptedBench =
      benchRunning &&
      (benchMode === 'cycle' ||
        benchMode === 'switch' ||
        benchMode === 'manual' ||
        benchMode === 'display');
    const downgrade = scriptedBench ? null : watchdog.observe(deltaMs, timestamp);
    if (downgrade) handleDowngrade(downgrade);

    if (!ready) {
      ready = true;
      // firstInteractiveMs 新口径：资产加载 + 三档预热完成后的第一帧。
      // rAF 时间戳以 timeOrigin 为 0，所以这里记录的就是「导航开始 → 资产 + 预热后首帧」。
      monitor.markInteractive(timestamp);
      hud.setReady(true);
      hud.setStatus(describeStatus(quality.profile, assetSummary));
      // 首屏字节已经确定，展示模式下再空闲预取另一城
      scheduleCityPrefetch();
    }

    if (!logged && monitor.isWindowFilled()) {
      logged = true;
      console.info('[perf] 60s baseline window filled', getSnapshot());
    }

    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);

  const hudTimer = window.setInterval(() => {
    if (hudPaused) return;
    hud.update(getSnapshot());
  }, HUD_INTERVAL_MS);

  const api: PerfApi = {
    version: '0.6.0',
    get ready() {
      return ready;
    },
    getReport: getSnapshot,
    reset(): void {
      monitor.reset();
      logged = false;
    },
    setQuality(tier: QualityTier) {
      return changeTierManually(tier);
    },
    getQualityProfile() {
      return quality.profile;
    },
    resetView(): void {
      closeAll();
      sceneBundle.resetView();
    },
    setView(east: number, north: number, distance: number, targetHeight?: number): void {
      closeAll();
      sceneBundle.setView(east, north, distance, targetHeight);
    },
    pickAt(clientX: number, clientY: number): number | null {
      if (sceneBundle.isFlying()) return null;
      const buildingId = sceneBundle.pickBuilding(clientX, clientY);
      if (buildingId === null) {
        closeAll();
        return null;
      }
      selectBuilding(buildingId);
      return buildingId;
    },
    pickBuildingAt(clientX: number, clientY: number): number | null {
      return sceneBundle.pickBuilding(clientX, clientY);
    },
    setLabelsVisible(visible: boolean): boolean {
      labels.setVisible(visible);
      hud.update(getSnapshot());
      return labels.isVisible();
    },
    setRoadNamesVisible(visible: boolean): boolean {
      return sceneBundle.setRoadNamesVisible(visible);
    },
    isLabelsVisible(): boolean {
      return labels.isVisible();
    },
    getRoadNames() {
      return sceneBundle.getRoadNameLabels();
    },
    getPois() {
      return pois.map((poi) => ({
        id: poi.id,
        kind: poi.kind,
        titleZh: poi.titleZh,
        buildingId: poi.buildingId,
        east: poi.east,
        north: poi.north,
      }));
    },
    getBuildingRecord(buildingId: number): BuildingRecord | null {
      return sceneBundle.getBuildingRecord(buildingId);
    },
    projectToScreen(east: number, north: number, height?: number) {
      return sceneBundle.projectToScreen(east, north, height);
    },
    heightAt(east: number, north: number): number {
      return sceneBundle.heightAt(east, -north);
    },
    setHighlight(buildingId: number | null): void {
      sceneBundle.setHighlight(buildingId);
    },
    setHighlightEnabled(enabled: boolean): boolean {
      sceneBundle.setHighlightEnabled(enabled);
      return sceneBundle.isHighlightEnabled();
    },
    isHighlightEnabled(): boolean {
      return sceneBundle.isHighlightEnabled();
    },
    flyTo(east: number, north: number, durationMs?: number): void {
      closeAll();
      sceneBundle.flyTo(east, north, durationMs);
    },
    isFlying(): boolean {
      return sceneBundle.isFlying();
    },
    getBenchResult(): BenchResult | null {
      return benchResult;
    },
    get isBenchRunning(): boolean {
      // 预编译 / 预热还没结束、或已经采完，都不算“采集中”
      return benchRunning && benchStartAt !== null;
    },
    setCity(id: string): Promise<number> {
      return switchCity(id as CityId);
    },
    getCityId(): string {
      return cityId;
    },
    setDisplayMode(active: boolean): boolean {
      return setDisplayMode(active);
    },
    setDisplayDistance(distance: number): number {
      return sceneBundle.setDisplayDistance(distance);
    },
    setDisplayView(east: number, north: number, distance: number): number {
      return sceneBundle.setDisplayView(east, north, distance);
    },
    isDisplayMode(): boolean {
      return displayActive;
    },
    getDisplayLabels() {
      return displayLabels.getSpecs().map((spec) => ({
        id: spec.id,
        kind: spec.kind,
        name: spec.name,
        east: spec.east,
        north: spec.north,
      }));
    },
    /** 地标清单（含聚焦目标高度），供冒烟 / QA 定位与断言 */
    getLandmarks(): {
      id: string;
      titleZh: string;
      kind: LandmarkKind;
      east: number;
      north: number;
      targetY: number;
    }[] {
      return landmarkDefinitions.map((definition) => ({
        id: definition.id,
        titleZh: definition.titleZh,
        kind: definition.kind,
        east: definition.east,
        north: definition.north,
        targetY: landmarkFocusTargetY(
          definition,
          sceneBundle.heightAt(definition.east, -definition.north),
        ),
      }));
    },
    getLandmarkScreenPoint(id: string) {
      return sceneBundle.getLandmarkScreenPoint(id);
    },
    pickLandmarkAt(clientX: number, clientY: number): string | null {
      return sceneBundle.pickLandmark(clientX, clientY)?.id ?? null;
    },
    setLandmarkHover(id: string | null): void {
      sceneBundle.setLandmarkHover(id);
    },
    focusLandmark(id: string): boolean {
      const started = sceneBundle.focusLandmark(id);
      syncDisplayFocusCapsule();
      return started;
    },
    returnFromLandmarkFocus(): boolean {
      const started = sceneBundle.returnFromLandmarkFocus();
      syncDisplayFocusCapsule();
      return started;
    },
    getLandmarkFocus(): LandmarkFocusState {
      return sceneBundle.getLandmarkFocus();
    },
    setBuildingLodEnabled(enabled: boolean): boolean {
      sceneBundle.setBuildingLodEnabled(enabled);
      hud.update(getSnapshot());
      return sceneBundle.isBuildingLodEnabled();
    },
    isBuildingLodEnabled(): boolean {
      return sceneBundle.isBuildingLodEnabled();
    },
    setAOEnabled(enabled: boolean): boolean {
      sceneBundle.setAOEnabled(enabled);
      hud.update(getSnapshot());
      return sceneBundle.isAOEnabled();
    },
    isAOEnabled(): boolean {
      return sceneBundle.isAOEnabled();
    },
  };
  installPerfApi(api);

  return {
    getSnapshot,
    dispose(): void {
      cancelAnimationFrame(rafId);
      window.clearInterval(hudTimer);
      resizeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      displayFocusButton?.removeEventListener('click', handleFocusCapsuleClick);
      if (hoverFrame !== 0) cancelAnimationFrame(hoverFrame);
      window.removeEventListener('keydown', onKeyDown);
      unsubscribeQuality();
      labels.dispose();
      displayLabels.dispose();
      card.dispose();
      benchPanel?.dispose();
      hud.dispose();
      prefetcher.dispose();
      sceneBundle.dispose();
      if (window.__PERF_API__ === api) delete window.__PERF_API__;
    },
  };
}
