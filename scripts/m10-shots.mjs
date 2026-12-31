#!/usr/bin/env node
/**
 * M10 水岸细节截图（前后对比通用）。
 *
 * 机位固定：同一条命令跑两遍（`--phase before` 在改动前、`--phase after` 在改动后），
 * 两侧画面除代码版本外完全一致，报告里的 draw call / 三角形也来自同一次采样。
 *
 * 用法：
 *   node scripts/m10-shots.mjs --base http://127.0.0.1:5173 --phase before
 *   node scripts/m10-shots.mjs --base http://127.0.0.1:5173 --phase after
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

const base = arg('base', 'http://127.0.0.1:5173');
const phase = arg('phase', 'after');
const outDir = resolve(process.cwd(), arg('out', 'docs/m10-waterfront'));
mkdirSync(outDir, { recursive: true });

/** 近景机位：东, 北, 距离（米） */
const SHOTS = [
  {
    city: 'zhuzhou',
    id: 'zhuzhou-shennonghu-platform-130',
    label: '株洲 神农湖 亲水平台 130m',
    east: -1789,
    north: 37,
    distance: 130,
  },
  {
    city: 'zhuzhou',
    id: 'zhuzhou-tianyuan-bridge-240',
    label: '株洲 天元大桥 西桥头 × 江岸 240m',
    east: 1250,
    north: 430,
    distance: 240,
  },
  {
    city: 'changsha',
    id: 'changsha-juzizhou-bridge-280',
    label: '长沙 橘子洲大桥 西桥头 × 湘江 280m',
    east: -1400,
    north: 372,
    distance: 280,
  },
  {
    city: 'changsha',
    id: 'changsha-xiangjiang-platform-200',
    label: '长沙 湘江 亲水平台 200m',
    east: -1466,
    north: -300,
    distance: 200,
  },
];

/** 展示模式全景：默认机位（4.5km 沙盘全景），不调用 setDisplayDistance */
const PANORAMAS = [
  { city: 'zhuzhou', id: 'zhuzhou-display-panorama' },
  { city: 'changsha', id: 'changsha-display-panorama' },
];

const browser = await chromium.launch({
  executablePath: '/opt/google/chrome/chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));

const waitFrames = async (count) => {
  const start = await page.evaluate(() => window.__PERF_API__.getReport().frames);
  await page
    .waitForFunction(
      ([frames, need]) => window.__PERF_API__.getReport().frames >= frames + need,
      [start, count],
      { timeout: 180_000 },
    )
    .catch(() => undefined);
};

const hideUi = async () => {
  await page.addStyleTag({
    content:
      '#hud,#label-layer,#detail-card,#display-ui,#bench-panel,#boot-mask{display:none!important}',
  });
};

const openCity = async (city) => {
  await page.goto(`${base}/?view=display&city=${city}&quality=high`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 240_000,
  });
  await page.waitForTimeout(900);
  await hideUi();
};

const summarize = (report) => ({
  drawCalls: report.drawCalls,
  triangles: report.triangles,
  parks: {
    revetments: report.parks?.revetments,
    walkways: report.parks?.walkways,
    walkwayMeters: report.parks?.walkwayMeters,
    platforms: report.parks?.platforms,
    reeds: report.parks?.reeds,
    connectors: report.parks?.connectors,
    railings: report.parks?.railings,
    railingMeters: report.parks?.railingMeters,
    bridgeHeads: report.parks?.bridgeHeads,
    flatTriangles: report.parks?.flatTriangles,
  },
});

const results = [];
for (const shot of SHOTS) {
  await openCity(shot.city);
  const actual = await page.evaluate(
    ({ east, north, distance }) => window.__PERF_API__.setDisplayView(east, north, distance),
    shot,
  );
  await page.waitForTimeout(500);
  await waitFrames(5);
  const file = `m10-${phase}-${shot.id}.png`;
  await page.screenshot({ path: resolve(outDir, file) });
  const report = await page.evaluate(() => window.__PERF_API__.getReport());
  results.push({ shot: shot.id, label: shot.label, actualDistance: Math.round(actual), file, ...summarize(report) });
}

for (const panorama of PANORAMAS) {
  await openCity(panorama.city);
  await waitFrames(5);
  const file = `m10-${phase}-${panorama.id}.png`;
  await page.screenshot({ path: resolve(outDir, file) });
  const report = await page.evaluate(() => window.__PERF_API__.getReport());
  results.push({
    shot: panorama.id,
    label: `${panorama.city} 展示模式全景 ${Math.round(report.camera.distance)}m`,
    file,
    ...summarize(report),
  });
}

// 500m 展示口径的 draw call 预算（M10 前后必须一致：只往已有合并网格里加几何）
const budget = [];
for (const city of ['zhuzhou', 'changsha']) {
  await openCity(city);
  const samples = [];
  for (const distance of [500, 1300]) {
    await page.evaluate((value) => window.__PERF_API__.setDisplayDistance(value), distance);
    await waitFrames(5);
    const report = await page.evaluate(() => window.__PERF_API__.getReport());
    samples.push({
      distance: Math.round(report.camera.distance),
      drawCalls: report.drawCalls,
      triangles: report.triangles,
    });
  }
  budget.push({ city, samples });
}

console.log(JSON.stringify({ phase, results, budget }, null, 2));

await browser.close();
if (errors.length > 0) {
  console.error('控制台报错：', errors);
  process.exitCode = 1;
}
