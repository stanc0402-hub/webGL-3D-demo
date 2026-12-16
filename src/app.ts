import { loadAssets, type LoadedAssets } from './assets/loadAssets';
import type { AssetSummary, DemLevel } from './assets/schema';
import { installPerfApi, type PerfApi, type PerfSnapshot } from './perf/api';
import { PerfMonitor } from './perf/perfMonitor';
import {
  QualityController,
  persistTier,
  resolveInitialTier,
  type QualityProfile,
  type QualityTier,
} from './quality/quality';
import { createScene, type SceneBundle } from './scene/createScene';
import { createHud, type Hud } from './ui/hud';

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

function describeStatus(profile: QualityProfile, assets: AssetSummary): string {
  const dem = assets.dem[profile.demLevel];
  return `真实数据 · ${assets.buildingCount} 建筑 · 道路 ${assets.layers.roads} · DEM ${dem.gridSize}×${dem.gridSize} · ${profile.tier}`;
}

export async function startApp(canvas: HTMLCanvasElement): Promise<AppHandle> {
  const storage = safeStorage();
  const quality = new QualityController(
    resolveInitialTier({ search: window.location.search, storage, nav: navigator }),
  );

  const sceneBundle: SceneBundle = createScene(canvas);
  const monitor = new PerfMonitor({ windowMs: WINDOW_MS });

  // 真实资产：public/assets 由 scripts/build-assets.mjs 生成
  const loaded = await loadAssets();
  const assetSummary = summarize(loaded, quality.tier);
  assetSummary.activeDemLevel = quality.profile.demLevel;

  sceneBundle.setTerrain(loaded.terrain[quality.profile.demLevel]);
  sceneBundle.setBuildings(loaded.buildings);
  sceneBundle.setParks(loaded.parks.items);
  sceneBundle.setRoads(loaded.roads.items);
  sceneBundle.setWater(loaded.water);

  let ready = false;
  let logged = false;

  const hud: Hud = createHud({
    onQualityChange: (tier: QualityTier) => {
      quality.set(tier);
    },
  });

  // 单一入口：按钮 / URL / 存储 / 脚本 API 都从这里重新应用档位
  const unsubscribeQuality = quality.onChange((profile) => {
    assetSummary.activeDemLevel = profile.demLevel;
    // 先换地形档位（近档 33×33 / 远档 17×17），再按新地形高度重锚建筑
    sceneBundle.setTerrain(loaded.terrain[profile.demLevel]);
    sceneBundle.setBuildings(loaded.buildings);
    sceneBundle.applyQuality(profile);
    hud.setTier(profile.tier);
    hud.setStatus(describeStatus(profile, assetSummary));
    persistTier(storage, profile.tier);
  });

  sceneBundle.applyQuality(quality.profile);
  hud.setTier(quality.tier);
  hud.setStatus('加载真实资产…');

  const resizeObserver = new ResizeObserver(() => sceneBundle.resize());
  resizeObserver.observe(canvas);

  function getSnapshot(): PerfSnapshot {
    return {
      ...monitor.getReport(),
      tier: quality.tier,
      dpr: sceneBundle.renderer.getPixelRatio(),
      shadowMapSize: quality.profile.shadowMapSize,
      labelMax: quality.profile.labelMax,
      renderedBuildings: sceneBundle.getRenderedBuildingCount(),
      assets: assetSummary,
      ready,
    };
  }

  let rafId = 0;
  function frame(timestamp: number): void {
    monitor.recordFrame(timestamp);
    sceneBundle.render();

    const info = sceneBundle.renderer.info.render;
    monitor.updateRendererInfo({ calls: info.calls, triangles: info.triangles });

    if (!ready) {
      ready = true;
      monitor.markInteractive(timestamp);
      hud.setReady(true);
      hud.setStatus(describeStatus(quality.profile, assetSummary));
    }

    if (!logged && monitor.isWindowFilled()) {
      logged = true;
      console.info('[perf] 60s baseline window filled', getSnapshot());
    }

    rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);

  const hudTimer = window.setInterval(() => hud.update(getSnapshot()), HUD_INTERVAL_MS);

  const api: PerfApi = {
    version: '0.2.0',
    get ready() {
      return ready;
    },
    getReport: getSnapshot,
    reset(): void {
      monitor.reset();
      logged = false;
    },
    setQuality(tier: QualityTier) {
      quality.set(tier);
      return quality.profile;
    },
    getQualityProfile() {
      return quality.profile;
    },
  };
  installPerfApi(api);

  return {
    getSnapshot,
    dispose(): void {
      cancelAnimationFrame(rafId);
      window.clearInterval(hudTimer);
      resizeObserver.disconnect();
      unsubscribeQuality();
      hud.dispose();
      sceneBundle.dispose();
      if (window.__PERF_API__ === api) delete window.__PERF_API__;
    },
  };
}
