#!/usr/bin/env node
/**
 * M8 建筑屋顶细节（女儿墙 + 屋顶设备）截图与指标脚本。
 *
 * 用法：
 *   node scripts/m8-shots.mjs --base http://127.0.0.1:4173 --out handoff --tag before
 *   node scripts/m8-shots.mjs --base http://127.0.0.1:4173 --out handoff --tag after
 *
 * 300m 标准视图：株洲 CBD / 株洲老城 / 长沙 CBD；
 * 130m 标准视图：株洲 CBD 大屋顶近景（目标高程取该栋屋顶）。
 * 另外输出展示模式 500m 的 draw call / 三角形（预算口径）。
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
mkdirSync(outDir, { recursive: true });

const SHOTS = [
  { city: 'zhuzhou', id: 'zhuzhou-cbd', east: -187, north: -650, distance: 300 },
  { city: 'zhuzhou', id: 'zhuzhou-oldtown', east: 285, north: -1011, distance: 300 },
  { city: 'changsha', id: 'changsha-cbd', east: 1198, north: 74, distance: 300 },
  {
    city: 'zhuzhou',
    id: 'zhuzhou-roof-130',
    east: 75,
    north: -239,
    distance: 130,
    buildingId: 1169,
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

const waitReady = async (city) => {
  await page.goto(`${base}/?city=${city}&quality=high`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 180_000,
  });
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: '#hud,#label-layer,#detail-card{display:none!important}' });
};

for (const shot of SHOTS) {
  await waitReady(shot.city);
  let targetHeight;
  if (shot.buildingId !== undefined) {
    targetHeight = await page.evaluate((id) => {
      const record = window.__PERF_API__.getBuildingRecord(id);
      if (!record) return undefined;
      return window.__PERF_API__.heightAt(record.x, -record.z) + record.height;
    }, shot.buildingId);
  }
  await page.evaluate(
    ({ east, north, distance, targetHeight }) =>
      window.__PERF_API__.setView(east, north, distance, targetHeight),
    { east: shot.east, north: shot.north, distance: shot.distance, targetHeight },
  );
  await page.waitForTimeout(800);
  await waitFrames(6);
  const path = resolve(outDir, `m8-${tag}-${shot.id}.png`);
  await page.screenshot({ path });
  const report = await page.evaluate(() => window.__PERF_API__.getReport());
  console.log(
    JSON.stringify({
      shot: shot.id,
      tag,
      drawCalls: report.drawCalls,
      triangles: report.triangles,
      footprints: report.footprints.triangles,
      nearTriangles: report.lod.building.nearTriangles,
      farTriangles: report.lod.building.farTriangles,
      roof: report.roofDetail,
      path,
    }),
  );
}

// 展示模式 500m：预算口径（与 M7 基线 26 / 25 对齐）
for (const city of ['zhuzhou', 'changsha']) {
  await page.goto(`${base}/?view=display&city=${city}&quality=high`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 180_000,
  });
  await page.waitForTimeout(700);
  await page.evaluate(() => window.__PERF_API__.setDisplayDistance(500));
  await waitFrames(8);
  const report = await page.evaluate(() => window.__PERF_API__.getReport());
  console.log(
    JSON.stringify({
      shot: `${city}-display-500m`,
      tag,
      drawCalls: report.drawCalls,
      triangles: report.triangles,
      nearTriangles: report.lod.building.nearTriangles,
      farTriangles: report.lod.building.farTriangles,
      roof: report.roofDetail,
    }),
  );
}

await browser.close();
if (errors.length > 0) {
  console.error('控制台报错：', errors);
  process.exitCode = 1;
}
