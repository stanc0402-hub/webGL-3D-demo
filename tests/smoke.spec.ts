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
    roofVisible: report.roofDetail.visible,
    roofDrawCalls: report.roofDetail.equipmentDrawCalls,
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

  // draw call 预算：真实数据三层 + 地形 + 建筑合批 + 5 个绿植批次 + 视角可见的标签 / 路名批次。
  // M8 屋顶设备在 mid 档整组隐藏，设备 DC = 0；拖动后的视角会让标签 / 绿植批次在 30–32 之间浮动，
  // 因此上限放到 34（high 档 500m 的 +2 设备批次另有独立预算断言）。
  expect(report.drawCalls).toBeLessThanOrEqual(34);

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
  await page.waitForFunction(
    () => (window.__PERF_API__?.getReport().roadNames.total ?? 0) > 0,
    undefined,
    { timeout: 20_000 },
  );

  const initial = await page.evaluate(() => window.__PERF_API__!.getReport());
  const canvas = page.locator('#scene-canvas');
  console.log('[smoke] 近层标签', {
    layer: initial.labels.layer,
    visible: initial.labels.visible,
    cap: initial.labels.cap,
    landmark: initial.labels.landmark,
    park: initial.labels.park,
    road: initial.labels.road,
    district: initial.labels.district,
    roadNames: initial.roadNames,
    lodNear: initial.lod.activeNear,
    lodFar: initial.lod.activeFar,
    lodBytes: initial.lod.bytes,
    drawCalls: initial.drawCalls,
  });

  // 默认机位是近层：地标 + 公园 + 桥梁 + 片区，道路名已迁到贴地网格
  expect(initial.labels.layer).toBe('near');
  expect(initial.labels.visible).toBeGreaterThanOrEqual(3);
  expect(initial.labels.visible).toBeLessThanOrEqual(40);
  expect(initial.labels.landmark).toBe(1);
  expect(initial.labels.road).toBe(0);
  // 贴地路名：1 个合并网格 / 1 个 draw call、总量 ≤200、单屏 ≤60、图集 ≤300KB
  expect(initial.roadNames.total).toBeGreaterThan(0);
  expect(initial.roadNames.total).toBeLessThanOrEqual(200);
  expect(initial.roadNames.visible).toBeGreaterThan(0);
  expect(initial.roadNames.visible).toBeLessThanOrEqual(60);
  expect(initial.roadNames.meshes).toBe(1);
  expect(initial.roadNames.drawCalls).toBe(1);
  expect(initial.roadNames.atlasWidth).toBe(2048);
  expect(initial.roadNames.atlasBytes).toBeLessThanOrEqual(300 * 1024);
  await page.screenshot({ path: resolve(OUT_DIR, 'm1-roadnames.png') });

  // 关闭 / 开启 DOM 标签不影响贴地路名
  const roadVisibleBefore = initial.roadNames.visible;
  const labelsOff = await page.evaluate(() => window.__PERF_API__!.setLabelsVisible(false));
  expect(labelsOff).toBe(false);
  await page.waitForTimeout(400);
  const withLabelsOff = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(withLabelsOff.labels.enabled).toBe(false);
  expect(withLabelsOff.roadNames.visible).toBe(roadVisibleBefore);
  expect(withLabelsOff.roadNames.drawCalls).toBe(1);
  await page.evaluate(() => window.__PERF_API__!.setLabelsVisible(true));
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

  // 中等缩放截一张贴地路名特写：默认视角下 25px 的路名在坡地上偏小，这张图用于验收
  // 「沿道路方向旋转 + 贴地不被地形裁断」，不参与断言。
  await canvas.evaluate((element) => {
    for (let i = 0; i < 3; i += 1) {
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true, cancelable: true }));
    }
  });
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().roadNames.visible), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(800);
  await page.screenshot({ path: resolve(OUT_DIR, 'm1-roadnames-zoom.png') });

  // 缩到远层：标签收敛为 1 个地标，公园 / 桥梁 / 片区全部淡出；贴地路名同步淡出
  // 直接向 canvas 派发 wheel，避免缩放后标签胶囊移到光标下方吞掉滚轮事件。
  await canvas.evaluate((element) => {
    for (let i = 0; i < 24; i += 1) {
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true, cancelable: true }));
    }
  });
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
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().roadNames.visible), {
      timeout: 10_000,
    })
    .toBe(0);
  expect(far.roadNames.drawCalls).toBe(1);

  // 远层点标签只聚焦、不开卡，且不产生 3D 高亮（标签与拾取互斥）
  await page.locator('[data-label-id="landmark-shennongcheng"] .label__capsule').click();
  await page.waitForTimeout(300);
  const focusedOnly = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(focusedOnly.card.open).toBe(false);
  expect(focusedOnly.focus).toBe('landmark-shennongcheng');
  expect(focusedOnly.pick.selectedId).toBeNull();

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

  // 三档可切：low 锁远档地形 + 标签上限 16（道路名已移出 DOM）
  await page.locator('button[data-quality="low"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().labels.cap), {
      timeout: 10_000,
    })
    .toBe(16);
  const low = await page.evaluate(() => window.__PERF_API__!.getReport());
  // low 档强制远档地形：等一帧让 LOD 索引重建完
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().lod.activeFar === 64,
    undefined,
    { timeout: 10_000 },
  );
  const lowTerrain = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(low.labels.visible).toBeLessThanOrEqual(16);
  expect(lowTerrain.lod.activeNear).toBe(0);
  expect(lowTerrain.lod.activeFar).toBe(64);
  // 切档不重建路名：网格 / 图集 / 总量保持不变
  expect(lowTerrain.roadNames.meshes).toBe(1);
  expect(lowTerrain.roadNames.total).toBe(initial.roadNames.total);
  expect(lowTerrain.roadNames.atlasWidth).toBe(initial.roadNames.atlasWidth);
  expect(lowTerrain.roadNames.atlasBytes).toBe(initial.roadNames.atlasBytes);
  // low 档三角形预算 ≤175k、draw call ≤30
  // （M10 江岸驳岸 / 步道 / 栏杆并入公园地面网格，株洲标准模式 +约 2.2 万三角形，原 150k 调到 175k）
  expect(lowTerrain.triangles).toBeLessThanOrEqual(175_000);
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

test('基准模式短跑：?bench=1&seconds=8 生成 raw / steady 双统计', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  // 沙箱没有 GPU，M7 公园细化后单帧更慢；拉长 steady 窗口并保留 2 帧预热
  await page.goto('/?bench=1&seconds=8&tier=high&warmup=2');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());

  if (!result) throw new Error('基准结果为空');
  expect(result.version).toBe('m0-bench-4');
  expect(result.mode).toBe('pose');
  expect(result.segments).toEqual([]);
  expect(result.buckets).toEqual([]);
  expect(result.drift).toBeNull();
  expect(Array.isArray(result.heapSeries)).toBe(true);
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
  expect(Array.isArray(result.tierEvents)).toBe(true);
  expect(result.watchdogEnabled).toBe(true);
  expect(result.prewarmMs).toBeGreaterThanOrEqual(0);

  // 画布 / DPR 字段齐全（没有 GPU 的沙箱也能对上 canvas 尺寸）
  expect(result.viewport.width).toBeGreaterThan(0);
  expect(result.viewport.height).toBeGreaterThan(0);
  expect(result.viewport.canvasWidth).toBeGreaterThanOrEqual(result.viewport.width);
  expect(result.viewport.renderPixelRatio).toBeGreaterThan(0);
  expect(result.devicePixelRatio).toBeGreaterThan(0);

  expect(result.firstInteractiveMs).not.toBeNull();
  expect(result.durationSeconds).toBe(8);
  expect(result.poses).toBe(3);

  // 两个出口都在
  await expect(page.locator('[data-bench="copy"]')).toBeEnabled();
  await expect(page.locator('[data-bench="download"]')).toBeEnabled();
  expect(consoleErrors).toEqual([]);
});

test('基准模式：运行中手动切档写入 tierEvents（source=manual）', async ({ page }) => {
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
  expect(result.tierEvents).toHaveLength(1);
  expect(result.tierEvents[0].source).toBe('manual');
  expect(result.tierEvents[0].from).toBe('high');
  expect(result.tierEvents[0].to).toBe('mid');
  expect(result.framesTier).toContain('mid');
  // 逐帧档位与帧序列等长
  expect(result.framesTier.length).toBe(result.framesMs.length);
  // 切档后那一帧不进 steady
  expect(result.stats.steady.frames).toBeLessThan(result.stats.raw.frames);
  expect(consoleErrors).toEqual([]);
});

test('基准 cycle 短跑：high→mid→low→high 四段 + 切档耗时 / 首帧排除', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // 24s 版本：4 段各 6s，沙箱单帧约 1.4s 时每段仍有 3–4 帧可采
  await page.goto('/?bench=1&mode=cycle&seconds=24&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  console.log('[smoke] cycle 短跑', {
    mode: result.mode,
    segments: result.segments.map((segment: { tier: string; stats: { steady: { frames: number; p95: number } }; switch: { applyMs: number; firstFrameMs: number | null } | null }) => ({
      tier: segment.tier,
      steady: segment.stats.steady.frames,
      p95: segment.stats.steady.p95,
      applyMs: segment.switch?.applyMs ?? null,
      firstFrameMs: segment.switch?.firstFrameMs ?? null,
    })),
    tierEvents: result.tierEvents,
  });

  expect(result.version).toBe('m0-bench-4');
  expect(result.mode).toBe('cycle');
  expect(result.segments).toHaveLength(4);
  expect(result.segments.map((segment: { tier: string }) => segment.tier)).toEqual([
    'high',
    'mid',
    'low',
    'high',
  ]);
  // 第一段没有切档；后三段都要带 applyMs 与切档首帧
  expect(result.segments[0].switch).toBeNull();
  for (const segment of result.segments.slice(1)) {
    expect(segment.switch).not.toBeNull();
    const switchCost = segment.switch;
    if (!switchCost) throw new Error('切档记录缺失');
    expect(switchCost.to).toBe(segment.tier);
    expect(switchCost.applyMs).toBeGreaterThanOrEqual(0);
    expect(switchCost.firstFrameMs).not.toBeNull();
  }
  // cycle 自动切档写入 tierEvents，且看门狗关闭避免抢档
  expect(result.tierEvents.filter((event: { source: string }) => event.source === 'bench')).toHaveLength(3);
  expect(result.watchdogEnabled).toBe(false);
  // 分段 stats 至少有一段采到 steady 帧（沙箱帧率低，不要求每段都有）
  expect(
    result.segments.some(
      (segment: { stats: { steady: { frames: number } } }) => segment.stats.steady.frames > 0,
    ),
  ).toBe(true);
  // 分段窗口按 [start, end) 划分，采集结束的那一帧可能落在最后一段之外，
  // 所以只要求「段内帧数 ≤ 总帧数且大部分被覆盖」，精确铺满由单测保证。
  const segmentFrames = result.segments.reduce(
    (sum: number, segment: { stats: { raw: { frames: number } } }) => sum + segment.stats.raw.frames,
    0,
  );
  expect(segmentFrames).toBeGreaterThan(0);
  expect(segmentFrames).toBeLessThanOrEqual(result.stats.raw.frames);
  expect(result.buckets).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('M2 坡地建筑贴合：footprint 合并 1 draw call、基座间隙 ≤0.2m、不悬空截图', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForFunction(() => window.__PERF_API__!.getReport().footprints.count > 0, undefined, {
    timeout: 30_000,
  });

  const report = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] footprint', report.footprints, {
    drawCalls: report.drawCalls,
    renderedBuildings: report.renderedBuildings,
  });

  // 100 个 OSM 锚点 → 1 个合并 Mesh；三角形映射与贴合统计齐全
  expect(report.footprints.count).toBe(100);
  expect(report.footprints.sourceVertices).toBe(648);
  expect(report.footprints.bytes).toBe(6816);
  expect(report.footprints.meshVertices).toBeGreaterThan(report.footprints.sourceVertices);
  expect(report.footprints.triangles).toBeGreaterThan(0);
  expect(report.footprints.drawCalls).toBe(1);
  expect(report.footprints.maxGapM).toBeLessThanOrEqual(0.2);
  expect(report.footprints.slopeBuildingId).not.toBeNull();
  expect(report.assets.buildingCount).toBe(1800);
  expect(report.assets.layers.parks).toBe(10);
  expect(report.drawCalls).toBeLessThan(30);
  expect(report.renderedBuildings).toBeGreaterThanOrEqual(100);

  // 飞到高差最大的 OSM 建筑，截图留档（与 AABB 版本对比见 handoff）
  await page.evaluate(
    ({ east, north }) => window.__PERF_API__!.setView(east, north, 240),
    { east: report.footprints.slopeEast, north: report.footprints.slopeNorth },
  );
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-slope-building.png') });

  // 切档后合并网格仍在（OSM 不参与实例裁剪）
  await page.locator('button[data-quality="mid"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getQualityProfile().tier), {
      timeout: 10_000,
    })
    .toBe('mid');
  await page.waitForTimeout(500);
  const mid = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(mid.footprints.count).toBe(100);
  expect(mid.footprints.drawCalls).toBe(1);
  expect(mid.footprints.maxGapM).toBeLessThanOrEqual(0.2);
  expect(mid.renderedBuildings).toBeLessThanOrEqual(1200);
  expect(mid.drawCalls).toBeLessThan(30);
  expect(consoleErrors).toEqual([]);
});

test('基准 long 短跑：60s 桶 / 10s heap 序列 / 漂移字段齐全', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // 5s 版本：1 个截断桶（0–5s），首尾各 1 次 heap 采样
  await page.goto('/?bench=1&mode=long&seconds=5&tier=high&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  console.log('[smoke] long 短跑', {
    mode: result.mode,
    buckets: result.buckets.map((bucket: { index: number; stats: { frames: number; p95: number; max: number } }) => ({
      index: bucket.index,
      frames: bucket.stats.frames,
      p95: bucket.stats.p95,
      max: bucket.stats.max,
    })),
    heapSummary: result.heapSummary,
    drift: result.drift,
  });

  expect(result.version).toBe('m0-bench-4');
  expect(result.mode).toBe('long');
  expect(result.buckets).toHaveLength(1);
  expect(result.buckets[0].startMs).toBe(0);
  expect(result.buckets[0].endMs).toBe(5_000);
  expect(result.buckets[0].stats.frames).toBeGreaterThan(0);
  expect(result.stats.raw.max).toBeGreaterThan(0);
  // heap 序列：开始 + 结束至少 2 个点，斜率是数字
  expect(result.heapSeries.length).toBeGreaterThanOrEqual(2);
  expect(result.heapSummary).not.toBeNull();
  const heap = result.heapSummary;
  if (!heap) throw new Error('heap 汇总缺失');
  expect(typeof heap.slopeMBPerMinute).toBe('number');
  // 只有 1 个桶时无法判断漂移
  expect(result.drift).toBeNull();
  expect(result.segments).toEqual([]);
  expect(Array.isArray(result.tierEvents)).toBe(true);
  expect(result.watchdogEnabled).toBe(true);
  // 面板与 JSON 导出复用
  await expect(page.locator('[data-bench="copy"]')).toBeEnabled();
  await expect(page.locator('[data-bench="download"]')).toBeEnabled();
  expect(consoleErrors).toEqual([]);
});

test('新增基准场景 entry：URL 直进档位 + 资产/预热后首帧口径', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?bench=1&mode=entry&tier=low&seconds=4&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  expect(result.version).toBe('m0-bench-4');
  expect(result.mode).toBe('entry');
  expect(result.tier).toBe('low');
  expect(result.tierAtStart).toBe('low');
  expect(result.poses).toBe(1);
  expect(result.segments).toEqual([]);
  expect(typeof result.firstInteractiveMs).toBe('number');
  // 新口径：首帧时间包含资产加载 + 预热，必然不小于单独的 prewarmMs
  expect(result.firstInteractiveMs).toBeGreaterThan(0);
  expect(result.firstInteractiveMs).toBeGreaterThanOrEqual(result.prewarmMs);
  expect(consoleErrors).toEqual([]);
});

test('新增基准场景 switch：low ↔ high 六段、每次切档带 applyMs', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // 沙箱约 1 fps：30s → 每段 5s，保证每个段都至少有一帧触发切档
  await page.goto('/?bench=1&mode=switch&tier=low&seconds=30&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  expect(result.mode).toBe('switch');
  expect(result.tierAtStart).toBe('low');
  expect(result.segments).toHaveLength(6);
  expect(result.segments.map((segment: { tier: string }) => segment.tier)).toEqual([
    'low',
    'high',
    'low',
    'high',
    'low',
    'high',
  ]);
  // 首段无切档，后五段各带一次 low ↔ high 的同步耗时
  expect(result.segments[0].switch).toBeNull();
  for (const segment of result.segments.slice(1)) {
    const switchCost = segment.switch;
    expect(switchCost).not.toBeNull();
    if (!switchCost) throw new Error('切档记录缺失');
    expect(switchCost.applyMs).toBeGreaterThanOrEqual(0);
  }
  expect(result.tierEvents.filter((event: { source: string }) => event.source === 'bench')).toHaveLength(5);
  expect(result.watchdogEnabled).toBe(false);
  expect(consoleErrors).toEqual([]);
});

test('新增基准场景 display：五阶段进入 / 500m / 还原 / 退出', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?bench=1&mode=display&tier=high&seconds=10&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  expect(result.mode).toBe('display');
  expect(result.segments).toHaveLength(5);
  expect(result.segments.map((segment: { label?: string }) => segment.label)).toEqual([
    'standard-before',
    'display-panorama',
    'display-closeup-500m',
    'display-panorama-return',
    'standard-after',
  ]);
  expect(result.watchdogEnabled).toBe(false);
  // 采完必须回到标准模式，不能把页面留在展示态
  const displayActive = await page.evaluate(() => window.__PERF_API__!.isDisplayMode());
  expect(displayActive).toBe(false);
  expect(consoleErrors).toEqual([]);
});

test('新增基准场景 manual：运行中手动 high→mid→low→high 分四段', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?bench=1&mode=manual&tier=high&seconds=16&warmup=1');
  await page.waitForFunction(() => window.__PERF_API__?.isBenchRunning === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForTimeout(2_500);
  await page.evaluate(() => window.__PERF_API__!.setQuality('mid'));
  await page.waitForTimeout(2_500);
  await page.evaluate(() => window.__PERF_API__!.setQuality('low'));
  await page.waitForTimeout(2_500);
  await page.evaluate(() => window.__PERF_API__!.setQuality('high'));

  const result = await page
    .waitForFunction(() => window.__PERF_API__?.getBenchResult() ?? null, undefined, {
      timeout: 180_000,
    })
    .then((handle) => handle.jsonValue());
  if (!result) throw new Error('基准结果为空');

  expect(result.mode).toBe('manual');
  expect(result.tierAtStart).toBe('high');
  expect(result.tierAtEnd).toBe('high');
  expect(result.segments.map((segment: { tier: string }) => segment.tier)).toEqual([
    'high',
    'mid',
    'low',
    'high',
  ]);
  expect(result.segments[0].switch).toBeNull();
  for (const segment of result.segments.slice(1)) {
    const switchCost = segment.switch;
    expect(switchCost).not.toBeNull();
    if (!switchCost) throw new Error('切档记录缺失');
    expect(switchCost.applyMs).toBeGreaterThanOrEqual(0);
  }
  expect(result.tierEvents).toHaveLength(3);
  expect(result.tierEvents.every((event: { source: string }) => event.source === 'manual')).toBe(true);
  expect(result.watchdogEnabled).toBe(false);
  expect(consoleErrors).toEqual([]);
});

test('M1 拾取闭环：3D 高亮 / POI 开卡 / 飞到 POI / 连续 20 次切换', async ({ page }) => {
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
    () => (window.__PERF_API__?.getPois().length ?? 0) === 13,
    undefined,
    { timeout: 20_000 },
  );

  const pois = await page.evaluate(() => window.__PERF_API__!.getPois());
  expect(pois).toHaveLength(13);
  expect(pois.filter((poi) => poi.kind === 'park')).toHaveLength(10);
  expect(pois.filter((poi) => poi.kind === 'bridge').map((poi) => poi.titleZh)).toEqual([
    '株洲大桥',
    '天元大桥',
  ]);

  const mapped = pois.filter((poi) => poi.buildingId !== null);
  console.log('[smoke] POI 概览', {
    total: pois.length,
    mapped: mapped.length,
    parks: pois.filter((poi) => poi.kind === 'park').length,
    bridges: pois.filter((poi) => poi.kind === 'bridge').length,
  });
  expect(mapped.length).toBeGreaterThanOrEqual(8);

  const landmark = pois.find((poi) => poi.kind === 'landmark');
  expect(landmark).toBeTruthy();
  if (!landmark || landmark.buildingId === null) throw new Error('神农城没有关联建筑');

  // 扫出一个真正命中地标建筑的像素（只拾取，不改卡片 / 高亮）
  const poiSpot = await page.evaluate(
    ({ buildingId }) => {
      const api = window.__PERF_API__!;
      const record = api.getBuildingRecord(buildingId);
      if (!record) return null;
      const base = api.heightAt(record.x, -record.z);
      const center = api.projectToScreen(record.x, -record.z, base + record.height * 0.5);
      for (let dy = -120; dy <= 120; dy += 8) {
        for (let dx = -45; dx <= 45; dx += 5) {
          const x = center.x + dx;
          const y = center.y + dy;
          if (x < 4 || y < 4 || x > 1436 || y > 896) continue;
          // 必须能真正点到 canvas（避开 HUD / 卡片 / 标签胶囊）
          if (document.elementFromPoint(x, y)?.id !== 'scene-canvas') continue;
          if (api.pickBuildingAt(x, y) === buildingId) return { x, y };
        }
      }
      return null;
    },
    { buildingId: landmark.buildingId },
  );
  expect(poiSpot).not.toBeNull();
  if (!poiSpot) return;

  // 真实鼠标点击：3D 点 POI 建筑 → 高亮 + POI 卡 + 起飞
  await page.mouse.click(poiSpot.x, poiSpot.y);
  await expect(page.locator('#detail-card')).toBeVisible();

  const opened = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 3D 点 POI', {
    card: opened.card,
    pick: opened.pick,
    flight: opened.flight,
    target: [opened.camera.targetX.toFixed(1), opened.camera.targetZ.toFixed(1)],
  });
  expect(opened.card.open).toBe(true);
  expect(opened.card.kind).toBe('poi');
  expect(opened.card.id).toBe(landmark.id);
  expect(opened.card.lastOpenMs ?? 999).toBeLessThanOrEqual(150);
  expect(opened.pick.selectedId).toBe(landmark.buildingId);
  expect(opened.pick.highlightEnabled).toBe(true);
  expect(opened.pick.lastMs ?? 999).toBeLessThanOrEqual(8);
  expect(opened.poi.selectedId).toBe(landmark.id);

  await expect(page.locator('#detail-card [data-card-field="location"]')).toContainText('°');
  await expect(page.locator('#detail-card .card__media-badge')).toHaveText('AI 示意插画占位');

  // 飞到 POI 后：终点误差 ≤5m，相机目标与 POI 坐标一致
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().flight.active === false,
    undefined,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(150);
  const flown = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 飞到 POI', {
    flight: flown.flight,
    target: [flown.camera.targetX.toFixed(1), flown.camera.targetZ.toFixed(1)],
  });
  expect(flown.flight.lastErrorM).not.toBeNull();
  expect(flown.flight.lastErrorM ?? 999).toBeLessThanOrEqual(5);
  expect(Math.abs(flown.camera.targetX - landmark.east)).toBeLessThanOrEqual(5);
  expect(Math.abs(flown.camera.targetZ + landmark.north)).toBeLessThanOrEqual(5);

  await page.screenshot({ path: resolve(OUT_DIR, 'm1-pick.png') });

  // 飞行中禁用拾取，结束后恢复
  const guard = await page.evaluate(
    ({ east, north }) => {
      const api = window.__PERF_API__!;
      api.flyTo(east, north);
      return { flying: api.isFlying(), picked: api.pickAt(720, 450) };
    },
    { east: landmark.east, north: landmark.north },
  );
  expect(guard.flying).toBe(true);
  expect(guard.picked).toBeNull();
  await page.waitForFunction(() => window.__PERF_API__!.isFlying() === false, undefined, {
    timeout: 15_000,
  });

  // 高亮开关：关闭后选中不丢，再开恢复
  const off = await page.evaluate(() => window.__PERF_API__!.setHighlightEnabled(false));
  expect(off).toBe(false);
  const disabled = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(disabled.pick.highlightEnabled).toBe(false);
  await page.evaluate(() => window.__PERF_API__!.setHighlightEnabled(true));

  // 定位可点击的 POI 像素 + 普通建筑像素（只拾取，不改状态）
  const spots = await page.evaluate(
    ({ poiBuildingId }) => {
      const api = window.__PERF_API__!;

      const findHit = (buildingId: number) => {
        const record = api.getBuildingRecord(buildingId);
        if (!record) return null;
        const base = api.heightAt(record.x, -record.z);
        const center = api.projectToScreen(record.x, -record.z, base + record.height * 0.5);
        for (let dy = -120; dy <= 120; dy += 6) {
          for (let dx = -45; dx <= 45; dx += 5) {
            const x = center.x + dx;
            const y = center.y + dy;
            if (x < 4 || y < 4 || x > 1436 || y > 896) continue;
            if (document.elementFromPoint(x, y)?.id !== 'scene-canvas') continue;
            if (api.pickBuildingAt(x, y) === buildingId) return { x, y, buildingId };
          }
        }
        return null;
      };

      const poi = findHit(poiBuildingId);
      const poiIds = new Set(
        api
          .getPois()
          .map((item) => item.buildingId)
          .filter((value): value is number => value !== null),
      );

      let ordinary: { x: number; y: number; buildingId: number } | null = null;
      for (let id = 0; id < 1800 && !ordinary; id += 1) {
        if (poiIds.has(id)) continue;
        const record = api.getBuildingRecord(id);
        if (!record || record.height < 8) continue;
        const base = api.heightAt(record.x, -record.z);
        const center = api.projectToScreen(record.x, -record.z, base + record.height * 0.5);
        if (
          !center.visible ||
          center.x < 320 ||
          center.x > 1080 ||
          center.y < 110 ||
          center.y > 860
        ) {
          continue;
        }
        for (let dy = -15; dy <= 15 && !ordinary; dy += 5) {
          for (let dx = -15; dx <= 15; dx += 5) {
            const x = center.x + dx;
            const y = center.y + dy;
            if (document.elementFromPoint(x, y)?.id !== 'scene-canvas') continue;
            if (api.pickBuildingAt(x, y) === id) {
              ordinary = { x, y, buildingId: id };
              break;
            }
          }
        }
      }

      return { poi, ordinary };
    },
    { poiBuildingId: landmark.buildingId },
  );
  expect(spots.poi).not.toBeNull();
  expect(spots.ordinary).not.toBeNull();
  if (!spots.poi || !spots.ordinary) return;
  const ordinarySpot = spots.ordinary;

  // 普通建筑卡：高度 / 层数 / 占地 / 几何来源 / 高度来源
  await page.mouse.click(ordinarySpot.x, ordinarySpot.y);
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().card.id), {
      timeout: 10_000,
    })
    .toBe(`building-${ordinarySpot.buildingId}`);

  const buildingCard = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 普通建筑卡', {
    card: buildingCard.card,
    pick: buildingCard.pick,
    building: ordinarySpot.buildingId,
  });
  expect(buildingCard.card.kind).toBe('building');
  expect(buildingCard.pick.selectedId).toBe(ordinarySpot.buildingId);
  expect(buildingCard.card.lastOpenMs ?? 999).toBeLessThanOrEqual(150);
  for (const field of ['height', 'floors', 'footprint', 'heightSource']) {
    await expect(page.locator(`#detail-card [data-card-field="${field}"]`)).toBeVisible();
  }
  await expect(page.locator('#detail-card [data-card-field="height"]')).toContainText('m');
  await expect(page.locator('#detail-card [data-card-field="floors"]')).toContainText('层');
  await expect(page.locator('#detail-card [data-card-field="footprint"]')).toContainText('m²');

  // 连续 20 次切换：POI ↔ 普通建筑，卡片 id / 类型 / 高亮每次都对
  for (let round = 0; round < 10; round += 1) {
    await page.mouse.click(spots.poi.x, spots.poi.y);
    await expect
      .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().card.id), {
        timeout: 10_000,
      })
      .toBe(landmark.id);
    let report = await page.evaluate(() => window.__PERF_API__!.getReport());
    expect(report.card.kind).toBe('poi');
    expect(report.pick.selectedId).toBe(landmark.buildingId);
    expect(report.card.lastOpenMs ?? 999).toBeLessThanOrEqual(150);

    // 飞行中禁用拾取，等结束后再切普通建筑
    await page.waitForFunction(() => window.__PERF_API__!.isFlying() === false, undefined, {
      timeout: 15_000,
    });

    await page.mouse.click(ordinarySpot.x, ordinarySpot.y);
    await expect
      .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().card.id), {
        timeout: 10_000,
      })
      .toBe(`building-${ordinarySpot.buildingId}`);
    report = await page.evaluate(() => window.__PERF_API__!.getReport());
    expect(report.card.kind).toBe('building');
    expect(report.pick.selectedId).toBe(ordinarySpot.buildingId);
    expect(report.card.lastOpenMs ?? 999).toBeLessThanOrEqual(150);
  }

  // ESC 清理：卡片、聚焦、高亮全部复位
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail-card')).toBeHidden();
  const cleared = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(cleared.card.open).toBe(false);
  expect(cleared.pick.selectedId).toBeNull();

  expect(consoleErrors).toEqual([]);
});

test('M2 多城市：切到长沙再切回株洲，≤1s 且无残留', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForFunction(() => window.__PERF_API__!.getReport().roadNames.total > 0, undefined, {
    timeout: 30_000,
  });

  const before = await page.evaluate(() => window.__PERF_API__!.getReport());
  const beforeDom = await page.evaluate(
    () => document.querySelectorAll('#label-layer .label').length,
  );
  expect(before.city.id).toBe('zhuzhou');
  expect(before.city.buildings).toBe(1800);
  expect(before.assets.layers.parks).toBe(10);
  expect(before.footprints.count).toBe(100);

  // 切长沙：核心切换（不含异步路名烘焙）必须 ≤1s
  const toChangsha = await page.evaluate(() => window.__PERF_API__!.setCity('changsha'));
  expect(toChangsha).toBeLessThanOrEqual(1_000);
  await page.waitForFunction(
    () =>
      window.__PERF_API__!.getReport().city.id === 'changsha' &&
      window.__PERF_API__!.getReport().roadNames.total > 0,
    undefined,
    { timeout: 45_000 },
  );
  await page.waitForTimeout(600);

  const changsha = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 长沙', {
    switchMs: toChangsha,
    buildings: changsha.assets.buildingCount,
    parks: changsha.assets.layers.parks,
    roads: changsha.assets.layers.roads,
    drawCalls: changsha.drawCalls,
    triangles: changsha.triangles,
    footprints: changsha.footprints,
    roadNames: changsha.roadNames.total,
    atlasBytes: changsha.roadNames.atlasBytes,
    labels: changsha.labels.visible,
    poi: changsha.poi.total,
  });

  expect(changsha.city.id).toBe('changsha');
  expect(changsha.city.nameZh).toBe('长沙');
  expect(changsha.assets.buildingCount).toBe(5519);
  expect(changsha.assets.layers.parks).toBe(10);
  expect(changsha.assets.layers.roads).toBeGreaterThan(1000);
  expect(changsha.footprints.count).toBe(5342);
  expect(changsha.poi.total).toBe(14);
  expect(changsha.labels.visible).toBeGreaterThan(0);
  expect(changsha.labels.visible).toBeLessThanOrEqual(40);
  expect(changsha.roadNames.drawCalls).toBe(1);
  expect(changsha.roadNames.total).toBeGreaterThan(0);
  expect(changsha.roadNames.total).toBeLessThanOrEqual(200);
  expect(changsha.roadNames.atlasBytes).toBeLessThanOrEqual(300 * 1024);
  // M8 起 high 档多 2 个屋顶设备批次（方体 / 圆柱），仍在 +3 DC 预算内
  expect(changsha.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-changsha.png') });

  // 长沙的 POI 卡 / 标签点击 / 飞到 POI 与株洲同一条链路
  const changshaPoi = await page.evaluate(
    () =>
      window.__PERF_API__!.getPois().find((poi) => poi.kind === 'landmark') ??
      window.__PERF_API__!.getPois()[0],
  );
  expect(changshaPoi).toBeTruthy();
  await page.evaluate(
    ({ east, north }) => window.__PERF_API__!.setView(east, north, 360),
    changshaPoi,
  );
  await page.waitForTimeout(900);
  const poiCapsule = page.locator(
    `[data-label-id="${changshaPoi.id}"] .label__capsule`,
  );
  await expect(poiCapsule).toBeVisible();
  await poiCapsule.click();
  await expect(page.locator('#detail-card')).toBeVisible();
  expect((await page.evaluate(() => window.__PERF_API__!.getReport())).card.open).toBe(true);
  await page.keyboard.press('Escape');
  await page.evaluate(
    ({ east, north }) => window.__PERF_API__!.flyTo(east, north, 300),
    changshaPoi,
  );
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getReport().flight.active), {
      timeout: 10_000,
    })
    .toBe(false);
  const changshaFlight = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(changshaFlight.flight.lastErrorM ?? 999).toBeLessThanOrEqual(5);
  expect(consoleErrors).toEqual([]);

  // 长沙 low 档全览三角形 ≤150k
  await page.locator('button[data-quality="low"]').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.getQualityProfile().tier), {
      timeout: 10_000,
    })
    .toBe('low');
  await page.waitForTimeout(1_000);
  const changshaLow = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 长沙 low', {
    drawCalls: changshaLow.drawCalls,
    triangles: changshaLow.triangles,
    rendered: changshaLow.renderedBuildings,
  });
  // 长沙 low 档：灌木层与远距绿植已收起，仅保留 300m 内乔木；
  // M8 起近档合并几何含女儿墙（+约 1 万三角形），low 档预算从 160k 调到 175k；
  // M10 湘江 / 龙王港 / 桃子湖驳岸与步道并入公园地面网格（+约 2.9 万），再调到 200k
  expect(changshaLow.triangles).toBeLessThanOrEqual(200_000);
  expect(changshaLow.drawCalls).toBeLessThan(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-changsha-low.png') });

  // 切回株洲：相机复位、DOM 标签数量与初始一致、旧城市对象清空
  const back = await page.evaluate(() => window.__PERF_API__!.setCity('zhuzhou'));
  expect(back).toBeLessThanOrEqual(1_000);
  await page.waitForFunction(
    () =>
      window.__PERF_API__!.getReport().city.id === 'zhuzhou' &&
      window.__PERF_API__!.getReport().roadNames.total === 55,
    undefined,
    { timeout: 45_000 },
  );
  await page.waitForTimeout(400);
  const zhuzhou = await page.evaluate(() => window.__PERF_API__!.getReport());
  const afterDom = await page.evaluate(
    () => document.querySelectorAll('#label-layer .label').length,
  );
  const search = await page.evaluate(() => window.location.search);

  console.log('[smoke] 切回株洲', { switchMs: back, afterDom, beforeDom, search });
  expect(zhuzhou.city.id).toBe('zhuzhou');
  expect(zhuzhou.assets.buildingCount).toBe(1800);
  expect(zhuzhou.footprints.count).toBe(100);
  expect(zhuzhou.poi.total).toBe(13);
  expect(zhuzhou.labels.total).toBe(before.labels.total);
  expect(afterDom).toBe(beforeDom);
  // 相机复位：距离与目标点回到初始值（浮点误差内）
  expect(zhuzhou.camera.distance).toBeCloseTo(before.camera.distance, 1);
  expect(zhuzhou.camera.targetX).toBeCloseTo(before.camera.targetX, 1);
  expect(zhuzhou.camera.targetZ).toBeCloseTo(before.camera.targetZ, 1);
  expect(search).toContain('city=zhuzhou');
  expect(consoleErrors).toEqual([]);
});

test('M2 展示模式：两城进出、切城保持、云 / 标签 / 相机恢复', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // 1) URL 进入展示模式（与 ?city= 兼容）
  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForTimeout(900);

  const zh = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示模式 株洲', {
    display: zh.display,
    drawCalls: zh.drawCalls,
    triangles: zh.triangles,
    camera: zh.camera,
  });

  expect(zh.display.active).toBe(true);
  expect(zh.display.clouds).toBeGreaterThanOrEqual(8);
  expect(zh.display.clouds).toBeLessThanOrEqual(12);
  expect(zh.display.contactShadow).toBe(true);
  expect(zh.display.fov).toBeGreaterThanOrEqual(22);
  expect(zh.display.fov).toBeLessThanOrEqual(28);
  // 近正交机位：距离远大于标准模式，且被夹在展示缩放区间内
  expect(zh.camera.distance).toBeGreaterThan(3000);
  expect(zh.camera.distance).toBeGreaterThanOrEqual(zh.display.minDistance);
  expect(zh.camera.distance).toBeLessThanOrEqual(zh.display.maxDistance);
  expect(zh.camera.y).toBeGreaterThan(0);
  expect(zh.drawCalls).toBeLessThanOrEqual(30);
  expect(zh.city.id).toBe('zhuzhou');

  // 展示标签：10–14 个，圆形图标都是内联 SVG，不出现道路 kind
  expect(zh.display.labels.total).toBeGreaterThanOrEqual(10);
  expect(zh.display.labels.total).toBeLessThanOrEqual(14);
  expect(zh.display.labels.visible).toBeGreaterThanOrEqual(10);
  const zhLabelKinds = await page.evaluate(() =>
    [...document.querySelectorAll('#display-labels .display-label')].map((el) => ({
      kind: (el as HTMLElement).dataset.kind,
      hasIcon: Boolean(el.querySelector('.display-label__icon svg')),
    })),
  );
  expect(zhLabelKinds.length).toBe(zh.display.labels.total);
  expect(zhLabelKinds.every((item) => item.hasIcon)).toBe(true);
  expect(zhLabelKinds.every((item) => item.kind !== 'road')).toBe(true);
  expect(zhLabelKinds.map((item) => item.kind)).toContain('water');

  // 常驻性能 HUD / 档位 / 城市切换全部隐藏，只留标题、退出与不显眼的城市切换
  await expect(page.locator('#hud')).toBeHidden();
  await expect(page.locator('#display-ui')).toBeVisible();
  expect(await page.locator('#display-title-zh').textContent()).toBe('株洲');
  expect(await page.locator('#display-title-en').textContent()).toBe('Zhuzhou');
  await expect(page.locator('#display-exit')).toBeVisible();
  await expect(page.locator('#display-city-select')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('view')).toBe('display');
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-display-zhuzhou.png') });

  // 小幅旋转 / 缩放夹紧：滚轮到极限也不越界，拖拽不会转到板下
  await page.mouse.move(720, 450);
  for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  const zoomOut = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(zoomOut.camera.distance).toBeLessThanOrEqual(zh.display.maxDistance + 2);
  for (let i = 0; i < 14; i += 1) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(300);
  const zoomIn = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(zoomIn.camera.distance).toBeGreaterThanOrEqual(zh.display.minDistance - 2);

  await page.mouse.move(720, 450);
  await page.mouse.down();
  await page.mouse.move(720, 80, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const rotated = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(rotated.camera.y).toBeGreaterThan(0);
  expect(rotated.display.active).toBe(true);

  // 复位到展示机位，便于后续切城截图
  await page.evaluate(() => window.__PERF_API__!.resetView());
  await page.waitForTimeout(400);

  // 2) 切城后仍保持展示模式，云数量不变、旧城标签不残留
  const displaySwitchMs = await page.evaluate(() => window.__PERF_API__!.setCity('changsha'));
  console.log('[smoke] 展示模式切城耗时', displaySwitchMs);
  expect(displaySwitchMs).toBeLessThanOrEqual(1_000);
  expect(zh.display.lastSwitchMs ?? 9999).toBeLessThanOrEqual(1_000);
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().city.id === 'changsha',
    undefined,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(900);

  const cs = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示模式 长沙', {
    display: cs.display,
    drawCalls: cs.drawCalls,
    triangles: cs.triangles,
    camera: cs.camera,
  });

  expect(cs.display.active).toBe(true);
  expect(cs.display.clouds).toBe(zh.display.clouds);
  expect(cs.display.contactShadow).toBe(true);
  expect(cs.drawCalls).toBeLessThanOrEqual(30);
  expect(cs.display.labels.total).toBeGreaterThanOrEqual(10);
  expect(cs.display.labels.total).toBeLessThanOrEqual(14);
  expect(cs.display.labels.visible).toBeGreaterThanOrEqual(10);
  const kinds = cs.display.labels;
  expect(kinds.plaza + kinds.water + kinds.park + kinds.bridge + kinds.landmark).toBeGreaterThan(0);
  expect(await page.locator('#display-title-zh').textContent()).toBe('长沙');
  expect(await page.locator('#display-title-en').textContent()).toBe('Changsha');
  expect(await page.locator('#display-city-select').inputValue()).toBe('changsha');
  expect(await page.locator('#display-labels [data-label-id="park-1"]').count()).toBe(0);
  expect(await page.locator('#display-labels .display-label').count()).toBe(cs.display.labels.total);
  // 切城后镜头仍装满整块 4.5km 沙盘
  expect(cs.camera.distance).toBeGreaterThan(3000);
  expect(cs.camera.distance).toBeLessThanOrEqual(cs.display.maxDistance);
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-display-changsha.png') });

  // 3) 退出：HUD / 标签 / FOV / URL 全部恢复
  await page.locator('#display-exit').click();
  await page.waitForTimeout(700);
  const exited = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(exited.display.active).toBe(false);
  expect(exited.display.clouds).toBe(0);
  expect(exited.display.contactShadow).toBe(false);
  expect(exited.display.fov).toBe(55);
  expect(exited.labels.enabled).toBe(true);
  await expect(page.locator('#hud')).toBeVisible();
  await expect(page.locator('#display-ui')).toBeHidden();
  expect(new URL(page.url()).searchParams.has('view')).toBe(false);
  // 相机回到标准初始机位
  expect(exited.camera.x).toBeCloseTo(620, 0);
  expect(exited.camera.y).toBeCloseTo(515, 0);
  expect(exited.camera.z).toBeCloseTo(760, 0);

  // 4) HUD 按钮进入 / Esc 退出，来回切换无残留
  await page.locator('#display-toggle').click();
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.isDisplayMode()), { timeout: 10_000 })
    .toBe(true);
  expect(new URL(page.url()).searchParams.get('view')).toBe('display');
  await page.keyboard.press('Escape');
  await expect
    .poll(() => page.evaluate(() => window.__PERF_API__!.isDisplayMode()), { timeout: 10_000 })
    .toBe(false);
  const final = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(final.display.clouds).toBe(0);
  expect(final.display.fov).toBe(55);
  await expect(page.locator('#hud')).toBeVisible();

  expect(consoleErrors).toEqual([]);
});

test('M2 切城预取：缓存命中 ≤1.5s、预取失败降级按需加载并显示反馈', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  // 1) 进入展示模式：首帧之后才空闲预取另一城，首屏仍是当前城资产
  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForFunction(
    () => {
      const prefetch = window.__PERF_API__!.getReport().city.prefetch;
      return prefetch?.cityId === 'changsha' && prefetch.status === 'ready';
    },
    undefined,
    { timeout: 60_000 },
  );

  const before = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 预取就绪', {
    prefetch: before.city.prefetch,
    firstInteractiveMs: before.firstInteractiveMs,
    currentBytes: before.city.bytes,
  });
  expect(before.city.id).toBe('zhuzhou');
  // 预取只发生在首帧之后，不占首屏预算
  expect(before.city.prefetch?.requestedAtMs ?? 0).toBeGreaterThanOrEqual(
    before.firstInteractiveMs ?? 0,
  );
  expect(before.city.prefetch?.bytes ?? 0).toBeGreaterThan(before.city.bytes);
  expect(before.city.bytes).toBeLessThanOrEqual(1024 * 1024);

  // 2) 缓存命中切城：核心切换 + 到画面可交互都要 <1.5s
  const switched = await page.evaluate(async () => {
    const startedAt = performance.now();
    const reportedMs = await window.__PERF_API__!.setCity('changsha');
    const report = window.__PERF_API__!.getReport();
    return {
      reportedMs,
      wallMs: Math.round(performance.now() - startedAt),
      source: report.city.switchSource,
      cityId: report.city.id,
    };
  });
  console.log('[smoke] 预取命中切城', switched);
  expect(switched.source).toBe('cache');
  expect(switched.cityId).toBe('changsha');
  expect(switched.reportedMs).toBeLessThan(1_500);
  expect(switched.wallMs).toBeLessThan(1_500);

  // 画面可交互：新城市标签重建完成且帧继续推进
  await page.waitForFunction(
    () => {
      const report = window.__PERF_API__!.getReport();
      return report.city.id === 'changsha' && report.display.active;
    },
    undefined,
    { timeout: 15_000 },
  );
  const framesBefore = await page.evaluate(() => window.__PERF_API__!.getReport().frames);
  await page.waitForFunction(
    (frames) => window.__PERF_API__!.getReport().frames > frames + 2,
    framesBefore,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-prefetch-cache-hit.png') });

  // 切到长沙后，空闲时把株洲重新预取好，支撑来回切
  await page.waitForFunction(
    () => {
      const prefetch = window.__PERF_API__!.getReport().city.prefetch;
      return prefetch?.cityId === 'zhuzhou' && prefetch.status === 'ready';
    },
    undefined,
    { timeout: 60_000 },
  );
  const switchedBack = await page.evaluate(async () => {
    const startedAt = performance.now();
    const reportedMs = await window.__PERF_API__!.setCity('zhuzhou');
    return {
      reportedMs,
      wallMs: Math.round(performance.now() - startedAt),
      source: window.__PERF_API__!.getReport().city.switchSource,
    };
  });
  console.log('[smoke] 预取命中切回株洲', switchedBack);
  expect(switchedBack.source).toBe('cache');
  expect(switchedBack.reportedMs).toBeLessThan(1_500);
  expect(switchedBack.wallMs).toBeLessThan(1_500);

  // 3) 预取失败：只降级，不影响页面；切城回按需加载并给加载反馈
  await page.route('**/assets/changsha/manifest.json', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: 'not-json' }),
  );
  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.waitForFunction(
    () => {
      const prefetch = window.__PERF_API__!.getReport().city.prefetch;
      return prefetch?.cityId === 'changsha' && prefetch.status === 'failed';
    },
    undefined,
    { timeout: 60_000 },
  );
  const failed = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 预取失败', failed.city.prefetch);
  expect(failed.city.id).toBe('zhuzhou');
  expect(failed.city.prefetch?.error).toBeTruthy();

  // 解除坏响应，改成延迟放行，让按需加载的反馈可观测
  await page.unroute('**/assets/changsha/manifest.json');
  await page.route('**/assets/changsha/**', async (route) => {
    await new Promise((done) => setTimeout(done, 400));
    await route.continue();
  });
  await page.selectOption('#display-city-select', 'changsha');
  await expect(page.locator('#display-loading')).toBeVisible();
  await page.screenshot({ path: resolve(OUT_DIR, 'm2-prefetch-loading.png') });
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().city.id === 'changsha',
    undefined,
    { timeout: 30_000 },
  );
  await expect(page.locator('#display-loading')).toBeHidden();
  const degraded = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 降级按需加载', {
    switchMs: degraded.city.lastSwitchMs,
    source: degraded.city.switchSource,
  });
  expect(degraded.city.switchSource).toBe('network');
  expect(degraded.display.active).toBe(true);
  expect(consoleErrors).toEqual([]);
});

test('M3 展示模式推近：滚轮到 500m 特写 / 云与标签收敛 / 近档 LOD / 预算', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120000,
  });
  await page.waitForTimeout(900);

  const waitFrames = async (count: number): Promise<void> => {
    const start = await page.evaluate(() => window.__PERF_API__!.getReport().frames);
    await page
      .waitForFunction(
        ([frames, need]) => window.__PERF_API__!.getReport().frames >= frames + need,
        [start, count],
        { timeout: 60_000 },
      )
      .catch(() => undefined);
  };

  const panorama = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示推近 全景', {
    distance: panorama.camera.distance,
    min: panorama.display.minDistance,
    max: panorama.display.maxDistance,
    labels: panorama.display.labels.visible,
    clouds: panorama.display.cloudOpacity,
    drawCalls: panorama.drawCalls,
  });
  expect(panorama.display.minDistance).toBe(500);
  // 远景端构图不变：默认机位仍在 12km 量级、标签 / 云满配、方向光阴影关闭
  expect(panorama.camera.distance).toBeGreaterThan(9000);
  expect(panorama.display.labels.visible).toBeGreaterThanOrEqual(10);
  expect(panorama.display.cloudOpacity).toBeGreaterThan(0.9);
  expect(panorama.display.shadows).toBe(false);

  // 1) 真实滚轮路径：一路推到 500m 下限（大 delta 减少软光栅下的输入等待）
  await page.mouse.move(720, 450);
  for (let i = 0; i < 9; i += 1) await page.mouse.wheel(0, -1000);
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().display.detail > 0.99,
    undefined,
    { timeout: 60_000 },
  );
  await waitFrames(3);

  const close = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示推近 500m', {
    distance: close.camera.distance,
    targetY: close.camera.targetY,
    cameraY: close.camera.y,
    display: close.display,
    lod: close.lod.building,
    drawCalls: close.drawCalls,
    triangles: close.triangles,
  });
  expect(close.camera.distance).toBeCloseTo(500, 0);
  expect(close.display.detail).toBeGreaterThan(0.99);
  expect(close.display.windows).toBe(true);
  expect(close.display.shadows).toBe(true);
  expect(close.display.cloudOpacity).toBe(0);
  expect(close.display.labels.visible).toBe(0);
  // 目标点已从板下抬到地表，相机不会看向地下
  expect(close.camera.targetY).toBeGreaterThan(0);
  expect(close.camera.y).toBeGreaterThan(close.camera.targetY);
  // 近景自动切近档
  expect(close.lod.building.nearTiles).toBeGreaterThan(0);
  expect(close.drawCalls).toBeLessThanOrEqual(30);
  expect(close.triangles).toBeLessThanOrEqual(500_000);
  await page.screenshot({ path: resolve(OUT_DIR, 'm3-display-close-zhuzhou.png') });

  // 2) 连续采样：detail / 目标点 / 云 / 阴影都随距离单调、无 NaN
  const sweep = await page.evaluate(() => {
    const api = window.__PERF_API__!;
    const rows: {
      requested: number;
      distance: number;
      detail: number;
      targetY: number;
      clouds: number;
      shadows: boolean;
    }[] = [];
    for (const distance of [12068, 9000, 7000, 5000, 3000, 2200, 1600, 1200, 800, 500]) {
      api.setDisplayDistance(distance);
      const report = api.getReport();
      rows.push({
        requested: distance,
        distance: report.display.distance,
        detail: report.display.detail,
        targetY: report.camera.targetY,
        clouds: report.display.cloudOpacity,
        shadows: report.display.shadows,
      });
    }
    return rows;
  });
  for (let i = 1; i < sweep.length; i += 1) {
    const previous = sweep[i - 1];
    const current = sweep[i];
    expect(Number.isFinite(current.distance)).toBe(true);
    expect(current.distance).toBeLessThan(previous.distance);
    expect(current.detail).toBeGreaterThanOrEqual(previous.detail);
    expect(current.targetY).toBeGreaterThanOrEqual(previous.targetY - 0.01);
    expect(current.clouds).toBeLessThanOrEqual(previous.clouds + 1e-9);
    // 阴影只会在近景打开一次，不会随缩放反复跳
    if (previous.shadows) expect(current.shadows).toBe(true);
  }
  expect(sweep[0].shadows).toBe(false);
  expect(sweep[sweep.length - 1].shadows).toBe(true);

  // 3) 中间档：离建筑更近但标签仍保留；回全景后展示视觉完整恢复
  await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(2600));
  await waitFrames(3);
  const mid = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示推近 中间档', {
    distance: mid.camera.distance,
    detail: mid.display.detail,
    labels: mid.display.labels.visible,
    clouds: mid.display.cloudOpacity,
    drawCalls: mid.drawCalls,
  });
  expect(mid.camera.distance).toBeGreaterThan(2000);
  expect(mid.display.labels.visible).toBeGreaterThan(0);
  expect(mid.display.cloudOpacity).toBeLessThan(0.95);
  expect(mid.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm3-display-mid-zhuzhou.png') });

  await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(12068));
  await waitFrames(3);
  const restored = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(restored.camera.distance).toBeGreaterThan(9000);
  expect(restored.display.detail).toBe(0);
  expect(restored.display.cloudOpacity).toBeGreaterThan(0.9);
  expect(restored.display.labels.visible).toBeGreaterThanOrEqual(10);
  expect(restored.display.shadows).toBe(false);
  await page.screenshot({ path: resolve(OUT_DIR, 'm3-display-panorama-zhuzhou.png') });

  expect(consoleErrors).toEqual([]);
});

test('M2 建筑 LOD：两城缩放切档、预算与过渡、展示模式远档', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120000,
  });
  await page.waitForTimeout(1000);

  const initial = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 建筑 LOD 初始', initial.lod.building, {
    drawCalls: initial.drawCalls,
    footprints: initial.footprints.triangles,
  });
  expect(initial.lod.building.enabled).toBe(true);
  expect(initial.lod.building.activeNear).toBeGreaterThan(0);
  expect(initial.lod.building.activeFar).toBeGreaterThan(0);
  expect(initial.lod.building.nearTriangles).toBeGreaterThan(0);
  expect(initial.lod.building.farTriangles).toBeGreaterThan(0);
  expect(initial.lod.building.rebuildBytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);
  expect(initial.drawCalls).toBeLessThanOrEqual(30);

  // 远档全览：OSM 全量 AABB（990 三角形）明显少于近档 footprint（1744）
  await page.evaluate(() => window.__PERF_API__!.setView(0, 0, 3000));
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().lod.building.activeFar >= 60,
    undefined,
    { timeout: 30000 },
  );
  await page.waitForTimeout(600);
  const farZh = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 株洲远档', farZh.lod.building, {
    drawCalls: farZh.drawCalls,
    triangles: farZh.triangles,
  });
  expect(farZh.lod.building.level).toMatch(/far|mixed/);
  expect(farZh.lod.building.farTriangles).toBeGreaterThan(0);
  expect(farZh.lod.building.farTriangles).toBeLessThan(farZh.footprints.triangles);
  // M8 起近档合并几何含女儿墙（株洲 100 栋 OSM + 1,700 栋程序化盒体）
  expect(farZh.footprints.triangles).toBe(31500);
  expect(farZh.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm0-lod-zhuzhou-far.png') });

  // 同一视角关闭建筑 LOD（近档对照）：全部近档、远档网格不参与绘制
  expect(await page.evaluate(() => window.__PERF_API__!.setBuildingLodEnabled(false))).toBe(false);
  await page.waitForFunction(
    () =>
      window.__PERF_API__!.getReport().lod.building.activeNear === 64 &&
      window.__PERF_API__!.getReport().lod.building.activeFar === 0,
    undefined,
    { timeout: 30000 },
  );
  const noLodZh = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 株洲关闭 LOD', noLodZh.lod.building, { drawCalls: noLodZh.drawCalls });
  expect(noLodZh.lod.building.level).toBe('off');
  expect(noLodZh.lod.building.farDrawCalls).toBe(0);
  expect(noLodZh.lod.building.nearTriangles).toBe(noLodZh.footprints.triangles);
  expect(noLodZh.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm0-lod-zhuzhou-far-nolod.png') });

  // 恢复 LOD + 近档特写 + 连续缩放：切档帧 ≤33.3ms、单帧索引写入 ≤1.5MB
  await page.evaluate(() => window.__PERF_API__!.setBuildingLodEnabled(true));
  await page.evaluate(() => window.__PERF_API__!.setView(0, 0, 240));
  await page.waitForTimeout(1200);
  const nearZh = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(nearZh.lod.building.activeNear).toBeGreaterThan(0);
  expect(nearZh.lod.building.nearTriangles).toBeGreaterThan(0);
  await page.screenshot({ path: resolve(OUT_DIR, 'm0-lod-zhuzhou-near.png') });

  const sweep = await page.evaluate(async () => {
    const api = window.__PERF_API__!;
    const canvas = document.getElementById('scene-canvas')!;
    let maxSwitch = 0;
    let maxBytes = 0;
    for (let i = 0; i < 10; i += 1) {
      canvas.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: i < 5 ? -360 : 360,
          bubbles: true,
          cancelable: true,
        }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const building = api.getReport().lod.building;
      if (building.lastSwitchFrameMs !== null) maxSwitch = Math.max(maxSwitch, building.lastSwitchFrameMs);
      maxBytes = Math.max(maxBytes, building.rebuildBytes);
    }
    return { maxSwitch, maxBytes };
  });
  console.log('[smoke] 株洲连续缩放切档', sweep);
  expect(sweep.maxSwitch).toBeLessThanOrEqual(33.3);
  expect(sweep.maxBytes).toBeLessThanOrEqual(1.5 * 1024 * 1024);

  // 切长沙：远档 OSM 三角形显著低于近档（45710 vs 100697）
  const switchMs = await page.evaluate(() => window.__PERF_API__!.setCity('changsha'));
  expect(switchMs).toBeLessThanOrEqual(1000);
  await page.waitForFunction(
    () =>
      window.__PERF_API__!.getReport().city.id === 'changsha' &&
      window.__PERF_API__!.getReport().footprints.count === 5342,
    undefined,
    { timeout: 60000 },
  );
  await page.evaluate(() => window.__PERF_API__!.setView(0, 0, 3000));
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().lod.building.activeFar >= 60,
    undefined,
    { timeout: 30000 },
  );
  await page.waitForTimeout(900);
  const farCs = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 长沙远档', farCs.lod.building, {
    drawCalls: farCs.drawCalls,
    footprints: farCs.footprints.triangles,
  });
  expect(farCs.lod.building.farTriangles).toBeGreaterThan(0);
  expect(farCs.lod.building.farTriangles).toBeLessThan(farCs.footprints.triangles * 0.6);
  expect(farCs.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm0-lod-changsha-far.png') });

  // 展示模式：整城远档 + draw call ≤30，退出后恢复
  const displayState = await page.evaluate(() => window.__PERF_API__!.setDisplayMode(true));
  expect(displayState).toBe(true);
  await page.waitForTimeout(1200);
  const display = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] 展示模式远档', display.lod.building, { drawCalls: display.drawCalls });
  expect(display.display.active).toBe(true);
  // 展示模式机位在城外，绝大多数瓦片走远档；贴近机位的个别瓦片按距离正常分档
  expect(display.lod.building.activeFar).toBeGreaterThanOrEqual(60);
  expect(display.lod.building.farTriangles).toBeGreaterThan(0);
  expect(display.drawCalls).toBeLessThanOrEqual(30);
  await page.screenshot({ path: resolve(OUT_DIR, 'm0-lod-display-changsha.png') });
  await page.evaluate(() => window.__PERF_API__!.setDisplayMode(false));
  await page.waitForTimeout(600);
  const exited = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(exited.display.active).toBe(false);
  expect(exited.lod.building.enabled).toBe(true);

  expect(consoleErrors).toEqual([]);
});

test('M2 建筑 LOD 关闭对照：?lod=0 全部近档', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?quality=high&lod=0');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120000,
  });
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().lod.building.activeNear === 64,
    undefined,
    { timeout: 30000 },
  );
  const report = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] ?lod=0', report.lod.building);
  expect(await page.evaluate(() => window.__PERF_API__!.isBuildingLodEnabled())).toBe(false);
  expect(report.lod.building.level).toBe('off');
  expect(report.lod.building.activeFar).toBe(0);
  expect(report.lod.building.farDrawCalls).toBe(0);
  expect(report.lod.building.nearTriangles).toBe(report.footprints.triangles);
  expect(report.drawCalls).toBeLessThanOrEqual(30);
  expect(consoleErrors).toEqual([]);
});

test('M6 展示模式：悬停地标高亮、点击聚焦 600m、缩放夹紧、胶囊 / ESC 返回', async ({ page }) => {
  // M7 公园细化后单帧更慢，聚焦 / 拾取链路步骤多，放宽到 5 分钟
  test.setTimeout(300_000);
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120000,
  });
  await page.waitForTimeout(1200);

  const initial = await page.evaluate(() => window.__PERF_API__!.getReport());
  const panoramaDistance = initial.camera.distance;
  const landmarks = await page.evaluate(() => window.__PERF_API__!.getLandmarks());
  console.log('[smoke] M6 初始', {
    panoramaDistance,
    landmarks: landmarks.map((item) => item.id),
    focus: initial.display.focus,
  });
  expect(initial.display.active).toBe(true);
  expect(panoramaDistance).toBeGreaterThan(3000);
  expect(initial.display.focus.phase).toBe('idle');
  expect(landmarks.map((item) => item.id)).toEqual([
    'zz-shennong-tower',
    'zz-zhuzhou-bridge',
    'zz-tianyuan-bridge',
  ]);
  const tower = landmarks.find((item) => item.id === 'zz-shennong-tower')!;

  // 全景地标常驻可见：alpha=1、地标合并 mesh 1 个 draw call、占位体块让位
  await page.waitForFunction(
    () => {
      const stats = window.__PERF_API__!.getReport().lod.landmarks;
      return stats.drawCalls === 1 && stats.items.every((item) => item.alpha === 1 && item.visible);
    },
    undefined,
    { timeout: 40_000 },
  );
  const panoLandmarks = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] M6 全景地标', {
    drawCalls: panoLandmarks.drawCalls,
    landmarkDrawCalls: panoLandmarks.lod.landmarks.drawCalls,
    hiddenPlaceholders: panoLandmarks.lod.landmarks.hiddenPlaceholders,
    maxAlpha: panoLandmarks.lod.landmarks.maxAlpha,
  });
  expect(panoLandmarks.lod.landmarks.maxAlpha).toBe(1);
  expect(panoLandmarks.lod.landmarks.drawCalls).toBe(1);
  // 占位建筑让位，精模与体块不重复渲染
  expect(panoLandmarks.lod.landmarks.hiddenPlaceholders).toBeGreaterThanOrEqual(1);

  // 远档可辨识性：293m 塔在 12km 全景应保持 ≥24px 高（实测约 38px）
  const towerPixelHeight = await page.evaluate(
    (item) => {
      const api = window.__PERF_API__!;
      const ground = item.targetY - 293 * 0.55;
      const base = api.projectToScreen(item.east, item.north, ground);
      const top = api.projectToScreen(item.east, item.north, ground + 293);
      return Math.abs(base.y - top.y);
    },
    tower,
  );
  console.log('[smoke] M6 塔远档像素高度', towerPixelHeight);
  expect(towerPixelHeight).toBeGreaterThan(24);

  // 全景直接拾取塔身，无需先推近
  const towerPoint = await page.evaluate(
    () => window.__PERF_API__!.getLandmarkScreenPoint('zz-shennong-tower'),
  );
  expect(towerPoint).not.toBeNull();
  expect(towerPoint!.visible).toBe(true);
  expect(
    await page.evaluate(
      ({ x, y }) => window.__PERF_API__!.pickLandmarkAt(x, y),
      { x: towerPoint!.x, y: towerPoint!.y },
    ),
  ).toBe('zz-shennong-tower');

  // 悬停：光标手型 + 地标 id 进入快照，landmark 仍只有 1 个 draw call
  const beforeHover = await page.evaluate(() => window.__PERF_API__!.getReport());
  await page.mouse.move(towerPoint!.x, towerPoint!.y);
  await page.waitForTimeout(700);
  const hovered = await page.evaluate(() => window.__PERF_API__!.getReport());
  const canvasCursor = await page.evaluate(
    () => document.querySelector<HTMLCanvasElement>('#scene-canvas')!.style.cursor,
  );
  console.log('[smoke] M6 悬停', {
    cursor: canvasCursor,
    hover: hovered.display.hover,
    drawCalls: `${beforeHover.drawCalls} → ${hovered.drawCalls}`,
    landmarkDrawCalls: hovered.lod.landmarks.drawCalls,
  });
  expect(canvasCursor).toBe('pointer');
  expect(hovered.display.hover).toBe('zz-shennong-tower');
  expect(hovered.lod.landmarks.drawCalls).toBe(1);
  // 仅顶点色提亮，不新增 draw call / 材质
  expect(hovered.drawCalls).toBe(beforeHover.drawCalls);

  // 点击地标：700ms 动画 → 600m 机位，到达后夹在 300–1500m
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'focused',
    undefined,
    { timeout: 30_000 },
  );
  const focused = await page.evaluate(() => window.__PERF_API__!.getReport());
  const capsuleText = await page.locator('#display-focus').textContent();
  console.log('[smoke] M6 聚焦', {
    focus: focused.display.focus,
    camera: focused.camera,
    min: focused.display.minDistance,
    max: focused.display.maxDistance,
  });
  expect(focused.display.focus.phase).toBe('focused');
  expect(focused.display.focus.id).toBe('zz-shennong-tower');
  expect(focused.display.focus.titleZh).toBe('神农塔');
  expect(focused.camera.distance).toBeCloseTo(600, 0);
  expect(focused.camera.targetX).toBeCloseTo(tower.east, 0);
  expect(focused.camera.targetY).toBeCloseTo(tower.targetY, 0);
  expect(focused.camera.targetZ).toBeCloseTo(-tower.north, 0);
  expect(focused.display.minDistance).toBe(300);
  expect(focused.display.maxDistance).toBe(1500);
  expect(focused.lod.landmarks.drawCalls).toBe(1);
  await expect(page.locator('#display-focus')).toBeVisible();
  expect(capsuleText?.replace(/\s+/g, '')).toContain('神农塔·返回全景');
  await page.screenshot({ path: resolve(OUT_DIR, 'm6-focus-600m.png') });

  // 到达后仍可自由缩放，距离夹在 300–1500m
  await page.mouse.move(720, 450);
  for (let i = 0; i < 12; i += 1) await page.mouse.wheel(0, 500);
  await page.waitForTimeout(800);
  const zoomOut = await page.evaluate(() => window.__PERF_API__!.getReport());
  for (let i = 0; i < 22; i += 1) await page.mouse.wheel(0, -500);
  await page.waitForTimeout(800);
  const zoomIn = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] M6 聚焦缩放', {
    out: zoomOut.camera.distance,
    in: zoomIn.camera.distance,
  });
  expect(zoomOut.camera.distance).toBeLessThanOrEqual(1502);
  expect(zoomOut.camera.distance).toBeGreaterThan(1400);
  expect(zoomIn.camera.distance).toBeGreaterThanOrEqual(298);
  expect(zoomIn.camera.distance).toBeLessThan(400);
  expect(zoomIn.display.focus.phase).toBe('focused');

  // 胶囊按钮返回进入聚焦前的机位与缩放区间
  await page.click('#display-focus');
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'idle',
    undefined,
    { timeout: 30_000 },
  );
  const returned = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] M6 胶囊返回', {
    distance: returned.camera.distance,
    min: returned.display.minDistance,
    max: returned.display.maxDistance,
  });
  expect(returned.display.active).toBe(true);
  expect(returned.display.focus.phase).toBe('idle');
  expect(returned.camera.distance).toBeCloseTo(panoramaDistance, 0);
  expect(returned.display.minDistance).toBe(500);
  await expect(page.locator('#display-focus')).toBeHidden();

  // 全景下点「神农城」标签 = 点中神农塔
  await page.evaluate(() => window.__PERF_API__!.resetView());
  await page.waitForFunction(
    () => {
      const host = document.querySelector<HTMLElement>(
        '#display-labels [data-label-id="landmark-shennongcheng"]',
      );
      return Boolean(host && Number(host.style.opacity) > 0.9 && host.style.pointerEvents === 'auto');
    },
    undefined,
    { timeout: 30_000 },
  );
  const labelBox = await page
    .locator('#display-labels [data-label-id="landmark-shennongcheng"] .display-label__capsule')
    .boundingBox();
  expect(labelBox).not.toBeNull();
  await page.mouse.click(
    (labelBox?.x ?? 0) + (labelBox?.width ?? 0) / 2,
    (labelBox?.y ?? 0) + (labelBox?.height ?? 0) / 2,
  );
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'focused',
    undefined,
    { timeout: 30_000 },
  );
  const labelFocused = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(labelFocused.display.focus.id).toBe('zz-shennong-tower');
  expect(labelFocused.camera.distance).toBeCloseTo(600, 0);

  // ESC 回全景，仍留在展示模式
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'idle',
    undefined,
    { timeout: 30_000 },
  );
  const escaped = await page.evaluate(() => window.__PERF_API__!.getReport());
  console.log('[smoke] M6 ESC 返回', { distance: escaped.camera.distance, active: escaped.display.active });
  expect(escaped.display.active).toBe(true);
  expect(escaped.display.focus.phase).toBe('idle');
  expect(escaped.camera.distance).toBeCloseTo(panoramaDistance, 0);
  await expect(page.locator('#display-focus')).toBeHidden();

  // 全景直接点桥身：细长桥体按像素射线拾取，画内可见段落都能点中并聚焦
  const bridgeHit = await page.evaluate(() => {
    const api = window.__PERF_API__!;
    const center = api.getLandmarkScreenPoint('zz-tianyuan-bridge');
    if (!center) return null;
    const canvas = document.querySelector<HTMLCanvasElement>('#scene-canvas')!;
    for (let dy = -120; dy <= 120; dy += 2) {
      for (let dx = -200; dx <= 200; dx += 2) {
        const x = center.x + dx;
        const y = center.y + dy;
        if (x < 0 || y < 0 || x >= canvas.clientWidth || y >= canvas.clientHeight) continue;
        if (api.pickLandmarkAt(x, y) === 'zz-tianyuan-bridge') return { x, y };
      }
    }
    return null;
  });
  expect(bridgeHit).not.toBeNull();
  console.log('[smoke] M6 全景点桥', bridgeHit);
  await page.mouse.move(bridgeHit!.x, bridgeHit!.y);
  await page.waitForFunction(
    () => window.__PERF_API__!.getReport().display.hover === 'zz-tianyuan-bridge',
    undefined,
    { timeout: 20_000 },
  );
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'focused',
    undefined,
    { timeout: 30_000 },
  );
  const bridgeFocused = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(bridgeFocused.display.focus.id).toBe('zz-tianyuan-bridge');
  expect(bridgeFocused.camera.distance).toBeCloseTo(600, 0);
  await expect(page.locator('#display-focus')).toBeVisible();
  await page.screenshot({ path: resolve(OUT_DIR, 'm6-bridge-focus-600m.png') });
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'idle',
    undefined,
    { timeout: 30_000 },
  );

  // 点空白不聚焦
  await page.mouse.click(150, 800);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__PERF_API__!.getReport().display.focus.phase)).toBe(
    'idle',
  );

  // 聚焦中退出展示：状态 / 控制区间 / 胶囊 / 光标全部清理
  await page.evaluate(() => window.__PERF_API__!.focusLandmark('zz-shennong-tower'));
  await page.waitForFunction(
    () => window.__PERF_API__!.getLandmarkFocus().phase === 'focused',
    undefined,
    { timeout: 30_000 },
  );
  await page.evaluate(() => window.__PERF_API__!.setDisplayMode(false));
  await page.waitForTimeout(500);
  const exited = await page.evaluate(() => ({
    display: window.__PERF_API__!.isDisplayMode(),
    focus: window.__PERF_API__!.getLandmarkFocus(),
    capsuleHidden: document.querySelector('#display-focus')?.hasAttribute('hidden') ?? null,
    cursor: document.querySelector<HTMLCanvasElement>('#scene-canvas')!.style.cursor,
  }));
  console.log('[smoke] M6 退出清理', exited);
  expect(exited.display).toBe(false);
  expect(exited.focus.phase).toBe('idle');
  expect(exited.capsuleHidden).toBe(true);
  expect(exited.cursor).toBe('');
  // 标准模式不受影响：聚焦入口直接拒绝
  expect(
    await page.evaluate(() => window.__PERF_API__!.focusLandmark('zz-shennong-tower')),
  ).toBe(false);

  expect(consoleErrors).toEqual([]);
});

test('M7 公园景观：草坪分层 / 园路 / 乔木 / 广场 / 驳岸，预算与确定性', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  const waitFrames = async (count: number): Promise<void> => {
    const start = await page.evaluate(() => window.__PERF_API__!.getReport().frames);
    await page
      .waitForFunction(
        ([frames, need]) => window.__PERF_API__!.getReport().frames >= frames + need,
        [start, count],
        { timeout: 60_000 },
      )
      .catch(() => undefined);
  };

  const displayStats: Record<string, { panorama: number; close: number; triangles: number }> = {};
  const signatures: Record<string, string> = {};

  for (const city of ['zhuzhou', 'changsha'] as const) {
    await page.goto(`/?view=display&city=${city}&quality=high`);
    await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
      timeout: 120_000,
    });
    await page.waitForTimeout(700);
    const panorama = await page.evaluate(() => window.__PERF_API__!.getReport());
    // 全景整体隐藏乔木：不提交任何树木实例，公园地面细节仍保留
    expect(panorama.parks.visible).toBe(false);
    expect(panorama.parks.trees).toBeGreaterThanOrEqual(650);
    expect(panorama.parks.trees).toBeLessThanOrEqual(2300);
    expect(panorama.parks.treeDrawCalls).toBe(4);
    expect(panorama.parks.shrubDrawCalls).toBe(1);
    expect(panorama.parks.treeSpecies).toBe(5);
    expect(panorama.parks.speciesCounts).toHaveLength(5);
    expect(panorama.parks.speciesCounts.every((count) => count > 0)).toBe(true);
    expect(panorama.parks.shrubs).toBeGreaterThan(100);
    expect(panorama.parks.paths).toBeGreaterThanOrEqual(20);
    expect(panorama.parks.plazas).toBeGreaterThanOrEqual(10);
    expect(panorama.parks.revetments).toBeGreaterThan(0);
    expect(panorama.parks.walkwayMeters).toBeGreaterThan(80);
    expect(panorama.parks.platforms).toBeGreaterThanOrEqual(1);
    expect(panorama.parks.reeds).toBeGreaterThan(0);
    expect(panorama.parks.connectors).toBeGreaterThanOrEqual(1);
    // M10 水岸细节：江岸驳岸 + 栏杆 + 桥头铺装全部并入公园地面合并网格，draw call 不变
    expect(panorama.parks.railings).toBeGreaterThan(0);
    expect(panorama.parks.railingMeters).toBeGreaterThan(200);
    expect(panorama.parks.bridgeHeads).toBeGreaterThanOrEqual(2);
    // M10 起公园地面多了江岸驳岸 / 江岸栏杆（约 +20k 三角形），上限从 130k 提到 165k
    expect(panorama.parks.triangles).toBeLessThanOrEqual(165_000);
    signatures[city] = panorama.parks.signature;

    await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(500));
    await waitFrames(4);
    const close = await page.evaluate(() => window.__PERF_API__!.getReport());
    expect(close.parks.visible).toBe(true);
    expect(close.display.detail).toBeGreaterThan(0.99);
    // M8 起 500m 还会出现屋顶设备 2 个批次（女儿墙并入近档几何，不增 DC）
    // M9 起 500m 多 1 个道路标线批次（1000m 内可见）
    // 全景隐藏 → 500m：+4 乔木 +1 灌木 +2 设备 +1 标线 = +8
    expect(close.drawCalls - panorama.drawCalls).toBeLessThanOrEqual(8);
    expect(close.triangles).toBeLessThanOrEqual(500_000);
    expect(close.parks.triangles).toBeLessThanOrEqual(165_000);
    expect(close.roofDetail.visible).toBe(true);
    expect(close.roofDetail.equipmentDrawCalls).toBe(2);
    expect(close.roofDetail.parapetTriangles).toBeGreaterThan(0);
    expect(close.roofDetail.items).toBeGreaterThan(0);
    expect(panorama.roofDetail.visible).toBe(false);
    expect(panorama.roofDetail.equipmentDrawCalls).toBe(0);
    expect(close.parks.flatTriangles + close.parks.treeTriangles + close.parks.shrubTriangles).toBe(
      close.parks.triangles,
    );
    expect(close.parks.walkways).toBeGreaterThanOrEqual(1);
    await page.screenshot({ path: resolve(OUT_DIR, `m7-display-500m-${city}.png`) });
    displayStats[city] = {
      panorama: panorama.drawCalls,
      close: close.drawCalls,
      triangles: close.parks.triangles,
    };
    console.log(`[smoke] M7 ${city}`, {
      panorama: panorama.drawCalls,
      close: close.drawCalls,
      treeTriangles: close.parks.treeTriangles,
      flatTriangles: close.parks.flatTriangles,
      trees: close.parks.trees,
      paths: close.parks.paths,
      plazas: close.parks.plazas,
      patches: close.parks.patches,
      revetments: close.parks.revetments,
    });
  }
  // M9 起 500m 多 1 个道路标线批次：相对全景 +8
  expect(displayStats.zhuzhou.close - displayStats.zhuzhou.panorama).toBeLessThanOrEqual(8);
  expect(displayStats.changsha.close - displayStats.changsha.panorama).toBeLessThanOrEqual(8);
  // 绝对值仍不超过 28 / 27（M8 屋顶设备 +2、M9 标线 +1，道路带单面省 1）
  expect(displayStats.zhuzhou.close).toBeLessThanOrEqual(28);
  expect(displayStats.changsha.close).toBeLessThanOrEqual(27);

  // 代表性公园 500m 前后对比：株洲 P01 / P02，长沙 P07 / P04
  const parkShots = {
    zhuzhou: [
      { id: 'P01', east: -4, north: 422 },
      { id: 'P02', east: -1492, north: 1787 },
    ],
    changsha: [
      { id: 'P07', east: 1239, north: 945 },
      { id: 'P04', east: 1520, north: 1365 },
    ],
  };
  for (const [city, parks] of Object.entries(parkShots)) {
    await page.goto(`/?city=${city}&quality=high`);
    await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
      timeout: 120_000,
    });
    await page.waitForTimeout(600);
    await page.addStyleTag({ content: '#hud,#label-layer,#detail-card{display:none!important}' });
    for (const park of parks) {
      await page.evaluate(
        ({ east, north }) => window.__PERF_API__!.setView(east, north, 500),
        park,
      );
      await waitFrames(3);
      const report = await page.evaluate(() => window.__PERF_API__!.getReport());
      expect(report.parks.trees).toBeGreaterThanOrEqual(400);
      expect(report.parks.visible).toBe(true);
      await page.screenshot({
        path: resolve(OUT_DIR, `m7-after-${city}-${park.id}-500m.png`),
      });
    }
  }

  // 固定种子：同城重载后布局签名不变
  await page.goto('/?city=zhuzhou&quality=high');
  await page.waitForFunction(
    () => (window.__PERF_API__?.getReport().parks.signature ?? '').length > 0,
    undefined,
    { timeout: 120_000 },
  );
  const reloaded = await page.evaluate(() => window.__PERF_API__!.getReport().parks.signature);
  expect(reloaded).toBe(signatures.zhuzhou);

  // 神农湖驳岸：岸线跟随水面多边形（不是矩形切边）
  await page.evaluate(() => window.__PERF_API__!.setView(-1709, 238, 500));
  await waitFrames(3);
  await page.screenshot({ path: resolve(OUT_DIR, 'm7-after-shennonghu-500m.png') });

  expect(consoleErrors).toEqual([]);
});

test('M8 屋顶细节：女儿墙 / 设备 / 1200m 显隐 / 预算与确定性', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  const waitFrames = async (count: number): Promise<void> => {
    const start = await page.evaluate(() => window.__PERF_API__!.getReport().frames);
    await page
      .waitForFunction(
        ([frames, need]) => window.__PERF_API__!.getReport().frames >= frames + need,
        [start, count],
        { timeout: 90_000 },
      )
      .catch(() => undefined);
  };

  // M8 前（02f7525）两城展示模式 500m 的场景三角形基线
  const BASELINE_TRIANGLES: Record<string, number> = {
    zhuzhou: 236_798,
    changsha: 278_032,
  };
  const MAX_DRAW_CALLS: Record<string, number> = { zhuzhou: 28, changsha: 27 };
  const signatures: Record<string, string> = {};

  for (const city of ['zhuzhou', 'changsha'] as const) {
    await page.goto(`/?view=display&city=${city}&quality=high`);
    await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
      timeout: 120_000,
    });
    await page.waitForTimeout(700);
    const panorama = await page.evaluate(() => window.__PERF_API__!.getReport());
    // 全景 >1200m：设备整组隐藏，不产生设备 draw call
    expect(panorama.roofDetail.visible).toBe(false);
    expect(panorama.roofDetail.equipmentDrawCalls).toBe(0);
    expect(panorama.roofDetail.parapetTriangles).toBeGreaterThan(0);
    signatures[city] = panorama.roofDetail.signature;
    expect(signatures[city].length).toBeGreaterThan(0);

    await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(500));
    await waitFrames(8);
    const close = await page.evaluate(() => window.__PERF_API__!.getReport());
    expect(close.roofDetail.visible).toBe(true);
    expect(close.roofDetail.equipmentDrawCalls).toBe(2);
    expect(close.roofDetail.items).toBeGreaterThan(0);
    expect(close.roofDetail.buildings).toBeGreaterThan(0);
    expect(close.roofDetail.items).toBeGreaterThanOrEqual(close.roofDetail.buildings);
    expect(close.roofDetail.items).toBeLessThanOrEqual(close.roofDetail.buildings * 3);
    // 设备三角形 = 方体 10 × n + 圆柱 18 × n
    expect(close.roofDetail.triangles).toBe(
      close.roofDetail.boxItems * 10 + close.roofDetail.cylinderItems * 18,
    );
    // 女儿墙只在近档参与绘制：500m 的 nearTriangles 小于全量近档几何
    expect(close.lod.building.nearTriangles).toBeGreaterThan(0);
    expect(close.lod.building.nearTriangles).toBeLessThan(close.footprints.triangles);
    expect(close.lod.building.nearTriangles).toBeGreaterThan(close.footprints.triangles * 0.1);
    // 预算：500m 处 +2 设备 +1 标线（≤ +8），新增三角形 ≤40k，整体 ≤500k
    expect(close.drawCalls).toBeLessThanOrEqual(MAX_DRAW_CALLS[city]);
    expect(close.drawCalls - panorama.drawCalls).toBeLessThanOrEqual(8);
    // M10 水岸细节：江岸驳岸 / 步道 / 栏杆 / 桥头都并入公园地面网格，长沙展示口径 +约 2.9 万三角形，
    // 设备增量预算从 40k 放到 70k（draw call 上限不变）
    expect(close.triangles - BASELINE_TRIANGLES[city]).toBeLessThanOrEqual(70_000);
    expect(close.triangles).toBeLessThanOrEqual(500_000);
    await page.screenshot({ path: resolve(OUT_DIR, `m8-display-500m-${city}.png`) });
  }

  // mid 档：屋顶设备整组隐藏（省 2 DC），女儿墙仍随近档几何存在
  await page.goto('/?city=zhuzhou&quality=mid');
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 120_000,
  });
  await page.evaluate(() => window.__PERF_API__!.setView(0, 0, 500));
  await waitFrames(3);
  const mid = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(mid.roofDetail.visible).toBe(false);
  expect(mid.roofDetail.equipmentDrawCalls).toBe(0);
  expect(mid.roofDetail.parapetTriangles).toBeGreaterThan(0);

  // 固定种子：同城重载后设备布局签名不变
  await page.goto('/?view=display&city=zhuzhou&quality=high');
  await page.waitForFunction(
    () => (window.__PERF_API__?.getReport().roofDetail.signature ?? '').length > 0,
    undefined,
    { timeout: 120_000 },
  );
  const reloaded = await page.evaluate(() => window.__PERF_API__!.getReport().roofDetail.signature);
  expect(reloaded).toBe(signatures.zhuzhou);

  // 130m 屋顶近景（株洲 36×36 塔楼，固定 3 件设备）
  await page.evaluate(() => {
    const api = window.__PERF_API__!;
    const record = api.getBuildingRecord(1169);
    if (!record) return;
    api.setView(record.x, -record.z, 130, api.heightAt(record.x, -record.z) + record.height);
  });
  await waitFrames(5);
  await page.addStyleTag({ content: '#hud,#label-layer,#detail-card{display:none!important}' });
  await page.screenshot({ path: resolve(OUT_DIR, 'm8-roof-130m.png') });

  expect(consoleErrors).toEqual([]);
});

test('M9 道路标线：每城 1 个合并网格 / 1 DC、≤30k 三角形、1500m 后隐藏、重载确定', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  const waitFrames = async (count: number): Promise<void> => {
    const start = await page.evaluate(() => window.__PERF_API__!.getReport().frames);
    await page
      .waitForFunction(
        ([frames, need]) => window.__PERF_API__!.getReport().frames >= frames + need,
        [start, count],
        { timeout: 120_000 },
      )
      .catch(() => undefined);
  };

  const signatures: Record<string, string> = {};
  for (const [city, limit] of [
    ['zhuzhou', 28],
    ['changsha', 27],
  ] as const) {
    await page.goto(`/?view=display&city=${city}&quality=high`);
    await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
      timeout: 120_000,
    });
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(500));
    await waitFrames(6);
    const closeup = await page.evaluate(() => window.__PERF_API__!.getReport());
    const markings = closeup.display.markings;

    // 500m 预算口径：相对 M8 基线 +1 DC，绝对值不超过 28 / 27
    expect(closeup.drawCalls).toBeLessThanOrEqual(limit);
    expect(markings.drawCalls).toBe(1);
    expect(markings.visible).toBe(true);
    expect(markings.opacity).toBe(1);
    expect(markings.triangles).toBeGreaterThan(0);
    expect(markings.triangles).toBeLessThanOrEqual(30_000);
    expect(markings.crosswalks).toBeGreaterThan(0);
    expect(markings.stopLines).toBeGreaterThan(0);
    expect(markings.laneLines).toBeGreaterThan(0);
    signatures[city] = JSON.stringify(markings);

    // 1500m 后淡出隐藏，标线 draw call 归零
    await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(1500));
    await waitFrames(6);
    const far = await page.evaluate(() => window.__PERF_API__!.getReport());
    expect(far.display.markings.visible).toBe(false);
    expect(far.display.markings.opacity).toBe(0);
    expect(far.display.markings.drawCalls).toBe(0);

    // 重载后标线统计完全一致（确定性）
    await page.goto(`/?view=display&city=${city}&quality=high`);
    await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
      timeout: 120_000,
    });
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__PERF_API__!.setDisplayDistance(500));
    await waitFrames(4);
    const reloaded = await page.evaluate(
      () => window.__PERF_API__!.getReport().display.markings,
    );
    expect(JSON.stringify(reloaded)).toBe(signatures[city]);
  }

  // 300m QA 机位：展示模式可低于 500m 取景，标线仍可见
  await page.evaluate(() => window.__PERF_API__!.setDisplayView(505, 419, 300));
  await waitFrames(4);
  const near = await page.evaluate(() => window.__PERF_API__!.getReport());
  expect(near.camera.distance).toBeLessThan(360);
  expect(near.display.markings.visible).toBe(true);

  expect(consoleErrors).toEqual([]);
});
