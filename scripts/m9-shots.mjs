#!/usr/bin/env node
/**
 * M9 道路标线截图与预算指标。
 *
 * 300m / 130m 机位用展示模式的 QA 入口 setDisplayView，保证前后两张图机位完全一致：
 * 前 = 隐藏标线材质（等价于 M8 基线），后 = 标线开启。
 *
 * 用法：
 *   node scripts/m9-shots.mjs --base http://127.0.0.1:5173 --out docs/m9-road-markings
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
const outDir = resolve(process.cwd(), arg('out', 'docs/m9-road-markings'));
mkdirSync(outDir, { recursive: true });

const SHOTS = [
  {
    city: 'zhuzhou',
    id: 'zhuzhou-arterial-300',
    label: '株洲 长江南路 × 泰山路 300m',
    east: 505,
    north: 419,
    distance: 300,
  },
  {
    city: 'changsha',
    id: 'changsha-arterial-300',
    label: '长沙 五一大道 × 黄兴中路 300m',
    east: 472,
    north: 293,
    distance: 300,
  },
  {
    city: 'changsha',
    id: 'changsha-junction-130',
    label: '长沙 人民西路 × 福胜路 130m',
    east: 21,
    north: -453,
    distance: 130,
  },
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
      { timeout: 120_000 },
    )
    .catch(() => undefined);
};

const hideUi = async () => {
  await page.addStyleTag({
    content:
      '#hud,#label-layer,#detail-card,#display-ui,#bench-panel,#boot-mask{display:none!important}',
  });
};

const setMarkingsVisible = (visible) =>
  page.evaluate((show) => {
    const found = window.__M9_SCENE__?.scene?.getObjectByName('display-road-markings');
    if (found?.material) found.material.visible = show;
    return Boolean(found);
  }, visible);

for (const shot of SHOTS) {
  await page.goto(`${base}/?view=display&city=${shot.city}&quality=high`, {
    waitUntil: 'load',
  });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 180_000,
  });
  await page.waitForTimeout(900);
  await hideUi();
  const actual = await page.evaluate(
    ({ east, north, distance }) => window.__PERF_API__.setDisplayView(east, north, distance),
    shot,
  );
  await page.waitForTimeout(500);
  await waitFrames(5);

  await setMarkingsVisible(true);
  await waitFrames(2);
  await page.screenshot({ path: resolve(outDir, `m9-after-${shot.id}.png`) });
  const after = await page.evaluate(() => window.__PERF_API__.getReport());

  await setMarkingsVisible(false);
  await waitFrames(2);
  await page.screenshot({ path: resolve(outDir, `m9-before-${shot.id}.png`) });
  const before = await page.evaluate(() => window.__PERF_API__.getReport());
  await setMarkingsVisible(true);

  console.log(
    JSON.stringify({
      shot: shot.id,
      label: shot.label,
      actualDistance: Math.round(actual),
      before: { drawCalls: before.drawCalls, triangles: before.triangles },
      after: { drawCalls: after.drawCalls, triangles: after.triangles },
      markings: after.display.markings,
    }),
  );
}

// 500m 预算口径 + 距离淡出验证（两城）
const budget = [];
for (const city of ['zhuzhou', 'changsha']) {
  await page.goto(`${base}/?view=display&city=${city}&quality=high`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 180_000,
  });
  await page.waitForTimeout(700);
  const samples = [];
  for (const distance of [500, 1250, 1600]) {
    await page.evaluate((value) => window.__PERF_API__.setDisplayDistance(value), distance);
    await waitFrames(5);
    const report = await page.evaluate(() => window.__PERF_API__.getReport());
    samples.push({
      distance: Math.round(report.camera.distance),
      drawCalls: report.drawCalls,
      triangles: report.triangles,
      markings: {
        visible: report.display.markings.visible,
        opacity: Number(report.display.markings.opacity.toFixed(3)),
        drawCalls: report.display.markings.drawCalls,
        triangles: report.display.markings.triangles,
      },
    });
  }
  budget.push({ city, samples });
}
console.log(JSON.stringify({ budget }, null, 2));

await browser.close();
if (errors.length > 0) {
  console.error('控制台报错：', errors);
  process.exitCode = 1;
}
