import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PerfSnapshot } from '../src/perf/api';

/** 拖拽持续 10 秒 */
const DRAG_DURATION_MS = 10_000;
const DRAG_STEPS = 20;
const OUT_DIR = resolve(process.cwd(), 'test-results');

test('M0 冒烟：拖拽 10s、切一次 quality tier、无 console error', async ({ page }) => {
  const consoleErrors: string[] = [];

  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });

  // 用 URL 参数进入 high 档，同时验证档位读取入口
  await page.goto('/?quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 60_000,
  });

  // 启动遮罩（资产 + 三档预热）在 ready 之后必须撤掉
  await expect(page.locator('#boot-mask')).toBeHidden();
  expect(
    await page.evaluate(() => document.documentElement.dataset.appReady),
  ).toBe('1');

  const startProfile = await page.evaluate(() => window.__PERF_API__!.getQualityProfile());
  expect(startProfile.tier).toBe('high');
  expect(startProfile.shadowMapSize).toBe(2048);

  // 在画布中心画圈拖拽 10 秒
  const canvas = page.locator('#scene-canvas');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const centerX = (box?.x ?? 0) + (box?.width ?? 1) / 2;
  const centerY = (box?.y ?? 0) + (box?.height ?? 1) / 2;

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();

  const stepDelay = DRAG_DURATION_MS / DRAG_STEPS;
  for (let i = 0; i < DRAG_STEPS; i += 1) {
    const angle = (i / DRAG_STEPS) * Math.PI * 2;
    await page.mouse.move(
      centerX + Math.cos(angle) * 160,
      centerY + Math.sin(angle) * 90,
      { steps: 4 },
    );
    await page.waitForTimeout(stepDelay);
  }

  await page.mouse.up();

  const afterDrag = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(afterDrag.frames).toBeGreaterThan(8);

  // 切一次档位：high → mid
  await page.locator('button[data-quality="mid"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getQualityProfile().tier), {
      timeout: 10_000,
    })
    .toBe('mid');

  await page.waitForTimeout(2_000);

  const report: PerfSnapshot = await page.evaluate(() => window.__PERF_API__!.getReport());

  await page.screenshot({ path: resolve(OUT_DIR, 'smoke-scene.png') });

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, 'perf-report.json'), JSON.stringify(report, null, 2), 'utf8');

  console.log('[smoke] 帧时间统计', {
    tier: report.tier,
    frames: report.frames,
    fpsAvg: report.fpsAvg,
    p50: report.frameMsP50,
    p95: report.frameMsP95,
    max: report.frameMsMax,
    longFrames: report.longFrames,
    drawCalls: report.drawCalls,
    triangles: report.triangles,
    firstInteractiveMs: report.firstInteractiveMs,
    renderedBuildings: report.renderedBuildings,
  });

  // 基线必须真的采到数据（无 GPU 环境走 SwiftShader，帧率很低，这里只断言采到了样本）
  expect(report.ready).toBe(true);
  expect(report.frames).toBeGreaterThan(8);
  expect(report.frameMsP95).toBeGreaterThan(0);
  expect(report.frameMsP95).toBeLessThan(12_000);
  expect(report.longFrames).toBeGreaterThanOrEqual(0);
  expect(report.drawCalls).toBeGreaterThan(0);
  expect(report.triangles).toBeGreaterThan(0);
  expect(report.firstInteractiveMs).not.toBeNull();
  expect(report.firstInteractiveMs ?? 0).toBeGreaterThan(0);

  // 切档后 DPR / 阴影 / 实例上限按 mid 生效
  expect(report.tier).toBe('mid');
  expect(report.shadowMapSize).toBe(1024);
  expect(report.dpr).toBeLessThanOrEqual(1.5);
  expect(report.renderedBuildings).toBeLessThanOrEqual(1200);

  // draw call 预算：真实数据三层 + 地形 + 建筑合批，控制在 30 以内
  expect(report.drawCalls).toBeLessThan(30);

  // 真实资产：1800 栋建筑、两档 DEM、三个矢量图层都在
  expect(report.assets.buildingCount).toBe(1800);
  expect(report.assets.dem.near.gridSize).toBe(33);
  expect(report.assets.dem.far.gridSize).toBe(17);
  expect(report.assets.dem.near.tiles).toBe(64);
  expect(report.assets.dem.far.tiles).toBe(64);
  expect(report.assets.layers.roads).toBeGreaterThan(300);
  expect(report.assets.layers.parks).toBe(10);
  expect(report.assets.totalBytes).toBeLessThan(2 * 1024 * 1024);

  expect(consoleErrors).toEqual([]);
});

test('M0 标签层 / 神农城详情卡 / 地形 LOD / 相机边界', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`console.error: ${message.text()}`);
  });
  page.on('pageerror', (error) => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });

  await page.goto('/?quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window.__PERF_API__?.getReport().labels.visible ?? 0) >= 3,
    undefined,
    { timeout: 20_000 },
  );

  const initial = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 近层标签', {
    layer: initial.labels.layer,
    visible: initial.labels.visible,
    cap: initial.labels.cap,
    landmark: initial.labels.landmark,
    park: initial.labels.park,
    road: initial.labels.road,
    district: initial.labels.district,
    lodNear: initial.lod.activeNear,
    lodFar: initial.lod.activeFar,
    lodBytes: initial.lod.bytes,
    drawCalls: initial.drawCalls,
  });

  // 默认机位是近层：地标 + 公园 + 道路 + 片区都在，同屏不超过 40
  expect(initial.labels.layer).toBe('near');
  expect(initial.labels.visible).toBeGreaterThanOrEqual(3);
  expect(initial.labels.visible).toBeLessThanOrEqual(40);
  expect(initial.labels.landmark).toBe(1);
  expect(initial.labels.road).toBeGreaterThan(0);
  // LOD：每帧索引写入不超过 1.5MB 预算
  expect(initial.lod.bytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);
  expect(initial.lod.nearTiles + initial.lod.farTiles).toBe(64);

  // 点到神农城开卡
  const landmark = page.locator('[data-label-id="landmark-shennongcheng"] .label__capsule');
  await expect(landmark).toBeVisible();
  await landmark.click();
  await expect(page.locator('#detail-card')).toBeVisible();

  const opened = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 开卡', {
    openMs: opened.card.lastOpenMs,
    focus: opened.focus,
  });
  expect(opened.card.open).toBe(true);
  expect(opened.card.lastOpenMs).not.toBeNull();
  expect(opened.card.lastOpenMs ?? 999).toBeLessThanOrEqual(150);

  const locationText =
    (await page.locator('#detail-card [data-card-field="location"]').textContent()) ?? '';
  const elevationText =
    (await page.locator('#detail-card [data-card-field="elevation"]').textContent()) ?? '';
  expect(locationText).toContain('°');
  expect(locationText).toContain('N');
  expect(elevationText).toContain('m');
  await expect(page.locator('#detail-card .card__media-badge')).toHaveText('AI 示意插画占位');

  // ESC 关卡
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail-card')).toBeHidden();
  expect((await page.evaluate(() => window.__PERF_API__!.getReport())).card.open).toBe(false);

  // 缩到远层：标签收敛为 1 个地标，公园/道路/片区全部淡出
  await page.mouse.move(720, 450);
  for (let i = 0; i < 14; i += 1) {
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(60);
  }
  await page.waitForFunction(
    () => window.__PERF_API__?.getReport().labels.layer === 'far',
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(500);

  const far = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 远层标签收敛', {
    layer: far.labels.layer,
    visible: far.labels.visible,
    park: far.labels.park,
    road: far.labels.road,
    district: far.labels.district,
    lodNear: far.lod.activeNear,
    lodFar: far.lod.activeFar,
  });
  expect(far.labels.layer).toBe('far');
  expect(far.labels.visible).toBeLessThanOrEqual(1);
  expect(far.labels.park).toBe(0);
  expect(far.labels.road).toBe(0);
  expect(far.labels.district).toBe(0);

  // 复位视角
  await page.locator('#view-reset').click();
  await page.waitForTimeout(400);
  const reset = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(Math.abs(reset.camera.targetX)).toBeLessThan(50);
  expect(Math.abs(reset.camera.targetZ)).toBeLessThan(50);

  // 拖到边界不出界：右键拖动 = 平移
  let clamped = false;
  for (let i = 0; i < 14 && !clamped; i += 1) {
    await page.mouse.move(720, 450);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(1220, 450 + i * 4, { steps: 8 });
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(120);

    const report = await page.evaluate(() => window.__PERF_API__!.getReport());
    clamped = report.camera.clamped;
    expect(Math.abs(report.camera.targetX)).toBeLessThanOrEqual(1900 + 1e-6);
    expect(Math.abs(report.camera.targetZ)).toBeLessThanOrEqual(1900 + 1e-6);
    expect(Math.abs(report.camera.x)).toBeLessThanOrEqual(1900 + 1e-6);
    expect(Math.abs(report.camera.z)).toBeLessThanOrEqual(1900 + 1e-6);
    expect(report.camera.y).toBeGreaterThan(report.camera.targetY);
  }
  expect(clamped).toBe(true);

  // 三档可切：low 锁远档地形 + 标签上限 20
  await page.locator('button[data-quality="low"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().labels.cap), {
      timeout: 10_000,
    })
    .toBe(20);
  const low = await page.evaluate(() => window.__PERF_API__!.getReport());
  // low 档强制远档地形：等一帧让 LOD 索引重建完
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().lod.activeFar === 64,
    undefined,
    { timeout: 10_000 },
  );
  const lowTerrain = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(low.labels.visible).toBeLessThanOrEqual(20);
  expect(lowTerrain.lod.activeNear).toBe(0);
  expect(lowTerrain.lod.activeFar).toBe(64);
  // low 档三角形预算 ≤150k、draw call ≤30
  expect(lowTerrain.triangles).toBeLessThanOrEqual(150_000);
  expect(lowTerrain.drawCalls).toBeLessThanOrEqual(30);

  await page.locator('button[data-quality="high"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getQualityProfile().tier), {
      timeout: 10_000,
    })
    .toBe('high');
  await page.waitForTimeout(800);

  const highTier = await page.evaluate(() => window.__PERF_API__!.getReport());
  // high 档三角形预算 ≤500k、draw call ≤30
  expect(highTier.triangles).toBeLessThanOrEqual(500_000);
  expect(highTier.drawCalls).toBeLessThanOrEqual(30);
  expect(highTier.shadowMapSize).toBe(2048);

  expect(consoleErrors).toEqual([]);
});

test('基准模式短跑：?bench=1&seconds=3 生成 raw / steady 双统计', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  // 沙箱没有 GPU，帧率很低，用 ?warmup=2 缩短预热窗口，保证 steady 也有样本
  await page.goto('/?bench=1&seconds=3&tier=high&warmup=2');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());

  if (!result) throw new Error('基准结果为空');
  expect(result.version).toBe('m0-bench-2');
  expect(result.stats.raw.frames).toBeGreaterThan(0);
  expect(result.stats.steady.frames).toBeGreaterThan(0);
  expect(result.stats.warmup.frames).toBeGreaterThanOrEqual(2);

  const numericKeys = ['p50', 'p95', 'p99', 'max', 'avg', 'avgFps', 'longFrames'] as const;
  for (const key of numericKeys) {
    expect(typeof result.stats.steady[key]).toBe('number');
    expect(Number.isNaN(result.stats.steady[key])).toBe(false);
  }
  expect(result.stats.steady.p50).toBeLessThanOrEqual(result.stats.steady.p95);
  expect(result.stats.steady.p95).toBeLessThanOrEqual(result.stats.steady.p99);
  expect(result.stats.steady.p99).toBeLessThanOrEqual(result.stats.steady.max);
  // steady 不会比 raw 更差：raw 含预热尖峰
  expect(result.stats.steady.max).toBeLessThanOrEqual(result.stats.raw.max);
  expect(result.stats.raw.frames).toBe(result.framesMs.length);
  expect(result.framesTier.length).toBe(result.framesMs.length);

  expect(result.rendererStats.avgDrawCalls).toBeGreaterThan(0);
  expect(result.rendererStats.avgTriangles).toBeGreaterThan(0);
  expect(result.rendererStatsRaw.avgDrawCalls).toBeGreaterThan(0);
  expect(Array.isArray(result.budget.checks)).toBe(true);
  expect(result.budget.tier).toBe('high');
  expect(typeof result.budget.pass).toBe('boolean');
  expect(typeof result.softwareRasterizer).toBe('boolean');

  expect(result.gpu.renderer.length).toBeGreaterThan(0);
  expect(result.gpu.vendor.length).toBeGreaterThan(0);
  // note 来自实际 renderer，不再是写死的 SwiftShader 文案
  expect(result.note).toContain(result.gpu.renderer);

  expect(result.tierAtStart).toBe('high');
  expect(result.tierAtEnd).toBe('high');
  expect(result.tier).toBe('high');
  expect(Array.isArray(result.downgrades)).toBe(true);
  expect(result.prewarmMs).toBeGreaterThanOrEqual(0);

  // 画布 / DPR 字段齐全（没有 GPU 的沙箱也能对上 canvas 尺寸）
  expect(result.viewport.width).toBeGreaterThan(0);
  expect(result.viewport.height).toBeGreaterThan(0);
  expect(result.viewport.canvasWidth).toBeGreaterThanOrEqual(result.viewport.width);
  expect(result.viewport.renderPixelRatio).toBeGreaterThan(0);
  expect(result.devicePixelRatio).toBeGreaterThan(0);

  expect(result.firstInteractiveMs).not.toBeNull();
  expect(result.durationSeconds).toBe(3);
  expect(result.poses).toBe(3);

  // 两个出口都在
  await expect(page.locator('[data-bench="copy"]')).toBeEnabled();
  await expect(page.locator('[data-bench="download"]')).toBeEnabled();
  expect(consoleErrors).toEqual([]);
});

test('基准模式：运行中手动切档写入 downgrades（source=manual）', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/?bench=1&seconds=20&tier=high&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.isBenchRunning === true, undefined, {
    timeout: 120_000,
  });

  await page.evaluate(() => window.__PERF_API__!.setQuality('mid'));

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());

  if (!result) throw new Error('基准结果为空');
  expect(result.tierAtStart).toBe('high');
  expect(result.tierAtEnd).toBe('mid');
  expect(result.downgrades).toHaveLength(1);
  expect(result.downgrades[0].source).toBe('manual');
  expect(result.downgrades[0].from).toBe('high');
  expect(result.downgrades[0].to).toBe('mid');
  expect(result.framesTier).toContain('mid');
  // 逐帧档位与帧序列等长
  expect(result.framesTier.length).toBe(result.framesMs.length);
  // 切档后那一帧不进 steady
  expect(result.stats.steady.frames).toBeLessThan(result.stats.raw.frames);
  expect(consoleErrors).toEqual([]);
});
