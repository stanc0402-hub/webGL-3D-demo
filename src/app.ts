import { loadAssets, type LoadedAssets } from './assets/loadAssets';
import type { AssetSummary, DemLevel } from './assets/schema';
import { createEnuFrame } from './geo/enu';
import { installPerfApi, type PerfApi, type PerfSnapshot } from './perf/api';
import {
  BENCH_POSES,
  BenchTimeline,
  DEFAULT_WARMUP_FRAMES,
  buildBenchResult,
  type BenchFrame,
  type BenchResult,
  type BenchViewport,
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
import { createScene, type SceneBundle } from './scene/createScene';
import { createBenchPanel, type BenchPanel } from './ui/benchPanel';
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

export async function startApp(canvas: HTMLCanvasElement): Promise<AppHandle> {
  const storage = safeStorage();
  const search = new URLSearchParams(window.location.search);
  const benchEnabled = search.get('bench') === '1';
  const benchSeconds = Math.min(600, Math.max(1, Number(search.get('seconds')) || 60));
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

  const sceneBundle: SceneBundle = createScene(canvas);
  const monitor = new PerfMonitor({ windowMs: WINDOW_MS });
  const watchdog = new AdaptiveTierWatchdog(quality.tier);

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

  /* --------------------------- 基准模式 --------------------------- */

  const benchTimeline = new BenchTimeline({ seconds: benchSeconds });
  const benchFrames: BenchFrame[] = [];
  // 手动切档 + 看门狗降档统一记在这里，采集开始时清空
  const tierLog = new TierChangeLog();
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

  function beginBench(timestamp: number): void {
    benchStartAt = timestamp;
    benchStartTier = quality.tier;
    tierLog.reset();
    benchWarmupLeft = 0;
    benchPanel = benchPanel ?? createBenchPanel();
    benchPanel.setRunning(0, quality.tier);
    hudPaused = true;
    labels.setPaused(true);
    hud.setStatus(`基准模式采集中 · ${benchSeconds}s · ${quality.tier}`);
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

  function finishBench(): void {
    benchRunning = false;
    hudPaused = false;
    labels.setPaused(false);

    const result = buildBenchResult({
      startedAt: new Date(Date.now() - benchSeconds * 1000).toISOString(),
      tier: initialTier,
      tierAtStart: benchStartTier,
      tierAtEnd: quality.tier,
      durationSeconds: benchSeconds,
      frames: benchFrames,
      warmupFrames: benchWarmupFrames,
      viewport: readViewport(),
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      gpu: readGpuInfo(sceneBundle.renderer),
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      firstInteractiveMs: getSnapshot().firstInteractiveMs,
      prewarmMs: prewarm.elapsedMs,
      downgrades: tierLog.list(),
      assetsBytes: assetSummary.totalBytes,
      heapUsedMB: readHeapMB(),
      poses: BENCH_POSES.length,
    });
    benchResult = result;
    benchPanel?.setResult(result);
    hud.setStatus(
      `基准完成 · P95 ${result.stats.steady.p95}ms（steady） · draw call ${result.rendererStats.avgDrawCalls} · ${result.tierAtEnd}`,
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
    benchFrames.push({
      timestampMs: timestamp,
      frameMs: deltaMs,
      drawCalls: info.calls,
      triangles: info.triangles,
      tier: quality.tier,
      warmup: benchWarmupLeft > 0,
    });
    if (benchWarmupLeft > 0) benchWarmupLeft -= 1;
    const elapsed = timestamp - benchStartAt;
    if (benchPanel && timestamp - lastPanelUpdateAt > 500) {
      lastPanelUpdateAt = timestamp;
      benchPanel.setRunning(benchTimeline.progress(elapsed), quality.tier);
    }
    if (elapsed >= benchSeconds * 1000) finishBench();
  }

  /** 切档后的第一帧要重建索引 / 上传缓冲，单独算预热，不污染 steady */
  function markTierChangeWarmup(): void {
    if (benchRunning && benchStartAt !== null) benchWarmupLeft = 1;
  }

  function handleDowngrade(event: DowngradeEvent): void {
    tierLog.recordWatchdog(event);
    markTierChangeWarmup();
    quality.set(event.to);
    hud.setStatus(
      `看门狗降档：${event.from} → ${event.to}（窗口 P95 ${event.windowP95}ms > ${event.budgetMs.toFixed(1)}ms）`,
    );
  }

  /** 手动切档（HUD 按钮 / __PERF_API__）：同样写进 downgrades，source = manual */
  function changeTierManually(tier: QualityTier): QualityProfile {
    const from = quality.tier;
    if (tier !== from) {
      tierLog.recordManual({
        from,
        to: tier,
        atMs: performance.now(),
        windowP95: watchdog.windowP95 > 0 ? watchdog.windowP95 : null,
      });
      markTierChangeWarmup();
    }
    quality.set(tier);
    return quality.profile;
  }

  const hud: Hud = createHud({
    onQualityChange: (tier: QualityTier) => {
      changeTierManually(tier);
    },
    onResetView: () => {
      closeAll();
      sceneBundle.resetView();
    },
  });

  // 单一入口：按钮 / URL / 存储 / 脚本 API 都从这里重新应用档位
  const unsubscribeQuality = quality.onChange((profile) => {
    watchdog.reset(profile.tier);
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

  // 冷启动预热：三档各编译一遍 + 静默渲染一帧，加载遮罩（data-app-ready）等这里结束才撤
  const prewarm = await sceneBundle.prewarm([
    QUALITY_PROFILES.high,
    QUALITY_PROFILES.mid,
    QUALITY_PROFILES.low,
  ]);
  hud.setStatus(`预热完成 · ${prewarm.elapsedMs}ms · ${prewarm.frames} 帧 · ${prewarm.tiers.join('/')}`);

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
    const deltaMs = lastFrameTimestamp === null ? 0 : timestamp - lastFrameTimestamp;
    lastFrameTimestamp = timestamp;
    monitor.recordFrame(timestamp);

    // 基准模式：就绪后按时间线驱动固定机位（近 → 中 → 远，静止 + 平滑移动）
    if (benchRunning && benchStartAt === null && ready) beginBench(timestamp);
    if (benchRunning && benchStartAt !== null) {
      const pose = benchTimeline.poseAt(timestamp - benchStartAt);
      sceneBundle.setView(pose.east, pose.north, pose.distance);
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
    }

    const info = sceneBundle.renderer.info.render;
    monitor.updateRendererInfo({ calls: info.calls, triangles: info.triangles });
    if (benchRunning) collectBenchFrame(timestamp, deltaMs, info);

    // 自适应看门狗：滚动窗口 P95 连续超预算才降一档，只降不升
    const downgrade = watchdog.observe(deltaMs, timestamp);
    if (downgrade) handleDowngrade(downgrade);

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

  const hudTimer = window.setInterval(() => {
    if (hudPaused) return;
    hud.update(getSnapshot());
  }, HUD_INTERVAL_MS);

  const api: PerfApi = {
    version: '0.4.0',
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
    setView(east: number, north: number, distance: number): void {
      closeAll();
      sceneBundle.setView(east, north, distance);
    },
    getBenchResult(): BenchResult | null {
      return benchResult;
    },
    get isBenchRunning(): boolean {
      // 预编译 / 预热还没结束、或已经采完，都不算“采集中”
      return benchRunning && benchStartAt !== null;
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
      benchPanel?.dispose();
      hud.dispose();
      sceneBundle.dispose();
      if (window.__PERF_API__ === api) delete window.__PERF_API__;
    },
  };
}
