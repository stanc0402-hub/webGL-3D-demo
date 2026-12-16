import { loadAssets, type LoadedAssets } from './assets/loadAssets';
import type { AssetSummary, DemLevel } from './assets/schema';
import { createEnuFrame } from './geo/enu';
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
import { createDetailCard } from './ui/detailCard';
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

  sceneBundle.setTerrain(loaded.terrain);
  sceneBundle.setBuildings(loaded.buildings);
  sceneBundle.setParks(loaded.parks.items);
  sceneBundle.setRoads(loaded.roads.items);
  sceneBundle.setWater(loaded.water);

  // 详情卡经纬度换算使用数据集原点，与构建脚本保持一致
  const enuFrame = createEnuFrame(loaded.manifest.dataset.origin);

  const labelRoot = document.querySelector<HTMLElement>('#label-layer');
  const cardRoot = document.querySelector<HTMLElement>('#detail-card');
  if (!labelRoot || !cardRoot) throw new Error('缺少标签层或详情卡容器');

  const labels = new LabelLayer({
    root: labelRoot,
    projector: (east, north) => sceneBundle.projectToScreen(east, north),
    onSelect: (spec) => handleSelect(spec),
  });
  labels.setSpecs(buildLabelSpecs(loaded));
  labels.setCap(quality.tier === 'low' ? LABEL_CAP.low : LABEL_CAP.default);

  const card = createDetailCard(cardRoot);
  let activeLabelId: string | null = null;

  function closeAll(): void {
    card.close();
    sceneBundle.cancelFocus();
    labels.setFocus(null);
    activeLabelId = null;
  }

  function focusLabel(spec: LabelSpec): void {
    card.close();
    sceneBundle.focusOn(spec.east, spec.north);
    labels.setFocus(spec.id);
    activeLabelId = spec.id;
  }

  function openCard(spec: LabelSpec): void {
    if (!spec.detail) {
      focusLabel(spec);
      return;
    }
    // 卡片与聚焦高亮互斥：开卡时清掉聚焦状态
    sceneBundle.cancelFocus();
    labels.setFocus(null);

    const elevation = sceneBundle.heightAt(spec.east, -spec.north);
    const geo = enuFrame.fromScene({ x: spec.east, y: elevation, z: -spec.north });
    card.open({
      ...spec.detail,
      lat: geo.lat,
      lon: geo.lon,
      elevation,
      illustrationLabel: 'AI 示意插画占位',
    });
    activeLabelId = spec.id;
  }

  function handleSelect(spec: LabelSpec): void {
    // 再点同一标签：取消聚焦 / 关卡
    if (activeLabelId === spec.id) {
      closeAll();
      return;
    }
    // 远层/中层点击只聚焦，近层点击地标才开卡
    if (labels.getLayer() === 'near' && spec.detail) {
      openCard(spec);
      return;
    }
    focusLabel(spec);
  }

  let ready = false;
  let logged = false;

  const hud: Hud = createHud({
    onQualityChange: (tier: QualityTier) => {
      quality.set(tier);
    },
    onResetView: () => {
      closeAll();
      sceneBundle.resetView();
    },
  });

  // 单一入口：按钮 / URL / 存储 / 脚本 API 都从这里重新应用档位
  const unsubscribeQuality = quality.onChange((profile) => {
    assetSummary.activeDemLevel = profile.demLevel;
    labels.setCap(profile.tier === 'low' ? LABEL_CAP.low : LABEL_CAP.default);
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

  // 点击空白（非拖拽）取消聚焦 / 关卡
  let pointerStart: { x: number; y: number } | null = null;
  const onPointerDown = (event: PointerEvent): void => {
    pointerStart = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: PointerEvent): void => {
    const start = pointerStart;
    pointerStart = null;
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    closeAll();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') closeAll();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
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
      labels: labels.getStats(),
      lod: { ...sceneBundle.getTerrainStats(), buildingLevel: sceneBundle.getBuildingLod() },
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
      card: { open: card.isOpen(), lastOpenMs: card.getLastOpenMs() },
      focus: activeLabelId,
      ready,
    };
  }

  let rafId = 0;
  function frame(timestamp: number): void {
    monitor.recordFrame(timestamp);
    sceneBundle.render();

    const cameraState = sceneBundle.getCameraState();
    labels.update(timestamp, {
      width: cameraState.width,
      height: cameraState.height,
      pixelsPerMeter: cameraState.pixelsPerMeter,
      cameraEast: cameraState.x,
      cameraNorth: -cameraState.z,
    });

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
    version: '0.3.0',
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
    resetView(): void {
      closeAll();
      sceneBundle.resetView();
    },
    setView(east: number, north: number, distance: number): void {
      closeAll();
      sceneBundle.setView(east, north, distance);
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
      window.removeEventListener('keydown', onKeyDown);
      unsubscribeQuality();
      labels.dispose();
      card.dispose();
      hud.dispose();
      sceneBundle.dispose();
      if (window.__PERF_API__ === api) delete window.__PERF_API__;
    },
  };
}
