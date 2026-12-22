#!/usr/bin/env node
/**
 * M7 第三轮（曲线园路 / 加密乔木 / 水岸步道）截图脚本。
 *
 * 用法：
 *   node scripts/m7r2-shots.mjs --base http://127.0.0.1:4173 --out handoff --tag before
 *
 * 机位与冒烟一致：标准模式，setView(east, north, distance)；
 * 神农湖水岸近景用 180m，便于看清步道 / 芦苇 / 亲水平台。
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

const base = arg('base', 'http://127.0.0.1:4173');
const outDir = resolve(process.cwd(), arg('out', 'handoff'));
const tag = arg('tag', 'after');
const city = arg('city', 'both');
mkdirSync(outDir, { recursive: true });

const SHOTS = [
  { city: 'zhuzhou', id: 'zhuzhou-P01', east: -4, north: 422, distance: 300 },
  { city: 'zhuzhou', id: 'zhuzhou-P02', east: -1492, north: 1787, distance: 300 },
  { city: 'changsha', id: 'changsha-P07', east: 1239, north: 945, distance: 300 },
  { city: 'zhuzhou', id: 'shennonghu-waterfront', east: -1789, north: 60, distance: 130 },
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

for (const shot of SHOTS) {
  if (city !== 'both' && city !== shot.city) continue;
  await page.goto(`${base}/?city=${shot.city}&quality=high`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, { timeout: 180_000 });
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: '#hud,#label-layer,#detail-card{display:none!important}' });
  await page.evaluate(
    ({ east, north, distance }) => window.__PERF_API__.setView(east, north, distance),
    shot,
  );
  await page.waitForTimeout(700);
  const path = resolve(outDir, `m7r2-${tag}-${shot.id}.png`);
  await page.screenshot({ path });
  const report = await page.evaluate(() => window.__PERF_API__.getReport());
  console.log(
    JSON.stringify({
      shot: shot.id,
      drawCalls: report.drawCalls,
      triangles: report.triangles,
      parks: {
        trees: report.parks.trees,
        triangles: report.parks.triangles,
        flatTriangles: report.parks.flatTriangles,
        treeTriangles: report.parks.treeTriangles,
        paths: report.parks.paths,
        visible: report.parks.visible,
        walkwayMeters: report.parks.walkwayMeters,
        platforms: report.parks.platforms,
        reeds: report.parks.reeds,
      },
      path,
    }),
  );
}

await browser.close();
if (errors.length > 0) {
  console.error('控制台报错：', errors);
  process.exitCode = 1;
}
