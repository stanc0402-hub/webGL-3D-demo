import { loadMockAssets } from './assets/mock';
import type { AssetSummary } from './assets/schema';
import { installPerfApi, type PerfApi, type PerfSnapshot } from './perf/api';
import { PerfMonitor } from './perf/perfMonitor';
import {
  QualityController,
  persistTier,
  resolveInitialTier,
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

function describeStatus(tier: QualityTier, assets: AssetSummary): string {
  const dem = assets.dem[assets.activeDemLevel];
  return `就绪 · 假数据 ${assets.buildingCount} 建筑 · DEM ${dem.gridSize}×${dem.gridSize} · ${tier}`;
}

export async function startApp(canvas: HTMLCanvasElement): Promise<AppHandle> {
  const storage = safeStorage();
  const quality = new QualityController(
    resolveInitialTier({ search: window.location.search, storage, nav: navigator }),
  );

  const sceneBundle: SceneBundle = createScene(canvas);
  const monitor = new PerfMonitor({ windowMs: WINDOW_MS });

  // 假数据先走通「ArrayBuffer → reader → InstancedMesh」全链路，接真实数据时只换数据源
  const assets = await loadMockAssets();
  sceneBundle.setBuildings(assets.buildings.records);

  const assetSummary: AssetSummary = {
    buildingCount: assets.buildings.count,
    buildingBytes: assets.bytes.buildings,
    activeDemLevel: quality.profile.demLevel,
    dem: {
      near: {
        gridSize: assets.demByLevel.near.gridSize,
        spacing: assets.demByLevel.near.spacing,
        samples: assets.demByLevel.near.heights.length,
        minHeight: Number(assets.demByLevel.near.minHeight.toFixed(2)),
        maxHeight: Number(assets.demByLevel.near.maxHeight.toFixed(2)),
      },
      far: {
        gridSize: assets.demByLevel.far.gridSize,
        spacing: assets.demByLevel.far.spacing,
        samples: assets.demByLevel.far.heights.length,
        minHeight: Number(assets.demByLevel.far.minHeight.toFixed(2)),
        maxHeight: Number(assets.demByLevel.far.maxHeight.toFixed(2)),
      },
    },
  };

  let ready = false;
  let logged = false;

  const hud: Hud = createHud({
    onQualityChange: (tier: QualityTier) => {
      quality.set(tier);
    },
  });

  // 单一入口：无论来自按钮、URL / 存储初始化还是脚本 API，都走这里重新应用档位
  const unsubscribeQuality = quality.onChange((profile) => {
    assetSummary.activeDemLevel = profile.demLevel;
    sceneBundle.applyQuality(profile);
    hud.setTier(profile.tier);
    hud.setStatus(describeStatus(profile.tier, assetSummary));
    persistTier(storage, profile.tier);
  });

  sceneBundle.applyQuality(quality.profile);
  hud.setTier(quality.tier);
  hud.setStatus('加载资产…');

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
      hud.setStatus(describeStatus(quality.tier, assetSummary));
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
    version: '0.1.0',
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
