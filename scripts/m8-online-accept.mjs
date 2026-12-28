#!/usr/bin/env node
/**
 * M8 线上验收（GitHub Pages）：同机位复拍 + draw call / 三角形 + 回归。
 * 输出：handoff/m8-online-*.png 与 JSON 行。
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const LIVE = 'https://stanc0402-hub.github.io/webGL-3D-demo/';
const OUT = resolve(process.cwd(), 'handoff');
mkdirSync(OUT, { recursive: true });

const SHOTS = [
  { id: 'zhuzhou-cbd', city: 'zhuzhou', east: -187, north: -650, distance: 300, expectDc: 24 },
  { id: 'zhuzhou-oldtown', city: 'zhuzhou', east: 285, north: -1011, distance: 300, expectDc: 25 },
  { id: 'changsha-cbd', city: 'changsha', east: 1198, north: 74, distance: 300, expectDc: 22 },
  {
    id: 'zhuzhou-roof-130',
    city: 'zhuzhou',
    east: 75,
    north: -239,
    distance: 130,
    buildingId: 1169,
    expectDc: 26,
  },
];

const browser = await chromium.launch({
  executablePath: '/opt/google/chrome/chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
let errors = [];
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

const waitReady = async (query) => {
  errors = [];
  await page.goto(`${LIVE}${query}`, { waitUntil: 'load', timeout: 120_000 });
  await page.waitForFunction(() => window.__PERF_API__?.ready === true, undefined, {
    timeout: 180_000,
  });
  await page.waitForTimeout(900);
  await page.addStyleTag({ content: '#hud,#label-layer,#detail-card{display:none!important}' });
};

const report = () => page.evaluate(() => window.__PERF_API__.getReport());
const summarize = (r) => ({
  city: r.city.id,
  tier: r.tier,
  drawCalls: r.drawCalls,
  triangles: r.triangles,
  nearTriangles: r.lod.building.nearTriangles,
  farTriangles: r.lod.building.farTriangles,
  footprintTriangles: r.footprints.triangles,
  roofVisible: r.roofDetail.visible,
  roofEquipmentDrawCalls: r.roofDetail.equipmentDrawCalls,
  parapetBuildings: r.roofDetail.parapetBuildings,
  parapetTriangles: r.roofDetail.parapetTriangles,
  equipmentItems: r.roofDetail.items,
  equipmentBuildings: r.roofDetail.buildings,
  equipmentTriangles: r.roofDetail.triangles,
  signature: r.roofDetail.signature,
});

for (const shot of SHOTS) {
  await waitReady(`?city=${shot.city}&quality=high`);
  let targetHeight;
  if (shot.buildingId !== undefined) {
    targetHeight = await page.evaluate((id) => {
      const api = window.__PERF_API__;
      const record = api.getBuildingRecord(id);
      return api.heightAt(record.x, -record.z) + record.height;
    }, shot.buildingId);
  }
  await page.evaluate(
    ({ east, north, distance, targetHeight }) =>
      window.__PERF_API__.setView(east, north, distance, targetHeight),
    { east: shot.east, north: shot.north, distance: shot.distance, targetHeight },
  );
  await page.waitForTimeout(800);
  await waitFrames(6);
  const path = resolve(OUT, `m8-online-${shot.id}.png`);
  await page.screenshot({ path });
  const r = await report();
  console.log(
    JSON.stringify({
      kind: 'shot',
      id: shot.id,
      expectDc: shot.expectDc,
      dcMatch: r.drawCalls === shot.expectDc,
      ...summarize(r),
      consoleErrors: errors.length,
      path,
    }),
  );
}

for (const city of ['zhuzhou', 'changsha']) {
  await waitReady(`?view=display&city=${city}&quality=high`);
  const panorama = await report();
  console.log(
    JSON.stringify({
      kind: 'display-panorama',
      city,
      expectDc: city === 'zhuzhou' ? 21 : 20,
      dcMatch: panorama.drawCalls === (city === 'zhuzhou' ? 21 : 20),
      ...summarize(panorama),
      consoleErrors: errors.length,
    }),
  );

  await page.evaluate(() => window.__PERF_API__.setDisplayDistance(500));
  await waitFrames(8);
  const close = await report();
  await page.screenshot({ path: resolve(OUT, `m8-online-display-500m-${city}.png`) });
  console.log(
    JSON.stringify({
      kind: 'display-500m',
      city,
      expectDc: city === 'zhuzhou' ? 28 : 27,
      dcMatch: close.drawCalls === (city === 'zhuzhou' ? 28 : 27),
      ...summarize(close),
      consoleErrors: errors.length,
    }),
  );
}

// 回归 1：?lod=0（全部近档）
await waitReady('?city=zhuzhou&quality=high&lod=0');
await page.evaluate(() => window.__PERF_API__.setView(-187, -650, 300));
await waitFrames(4);
let r = await report();
console.log(
  JSON.stringify({
    kind: 'regression-lod0',
    nearEqualsAll: r.lod.building.nearTriangles === r.footprints.triangles,
    ...summarize(r),
    consoleErrors: errors.length,
  }),
);
await page.screenshot({ path: resolve(OUT, 'm8-online-lod0-300m.png') });

// 回归 2：500m 特写
await page.evaluate(() => window.__PERF_API__.setView(0, 0, 500));
await waitFrames(4);
r = await report();
console.log(
  JSON.stringify({
    kind: 'regression-close-500m',
    ...summarize(r),
    consoleErrors: errors.length,
  }),
);
await page.screenshot({ path: resolve(OUT, 'm8-online-close-500m.png') });

// 回归 3：切城（长沙 → 株洲）
const switchMs = await page.evaluate(() => window.__PERF_API__.setCity('changsha'));
await page.waitForFunction(
  () => window.__PERF_API__.getReport().city.id === 'changsha',
  undefined,
  { timeout: 120_000 },
);
await page.waitForTimeout(1200);
const toChangsha = await report();
const backMs = await page.evaluate(() => window.__PERF_API__.setCity('zhuzhou'));
await page.waitForFunction(
  () => window.__PERF_API__.getReport().city.id === 'zhuzhou',
  undefined,
  { timeout: 120_000 },
);
await page.waitForTimeout(1200);
const back = await report();
console.log(
  JSON.stringify({
    kind: 'regression-city-switch',
    toChangshaMs: switchMs,
    backMs,
    changsha: summarize(toChangsha),
    zhuzhou: summarize(back),
    consoleErrors: errors.length,
  }),
);

console.log(
  JSON.stringify({ kind: 'console-errors', count: errors.length, errors: errors.slice(0, 10) }),
);
await browser.close();
