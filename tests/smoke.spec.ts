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
