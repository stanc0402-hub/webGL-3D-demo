import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORIGIN,
  LocalEnuFrame,
  createEnuFrame,
  ecefToGeodetic,
  geodeticToEcef,
} from './enu';

const ORIGIN = DEFAULT_ORIGIN;
const DEG2RAD = Math.PI / 180;
/** 1 度纬度对应的子午线弧长（米），用于把经纬度误差换算成米 */
const METERS_PER_DEG_LAT = 111320;
const metersPerDegLon = (lat: number) => METERS_PER_DEG_LAT * Math.cos(lat * DEG2RAD);

/** 把经纬度差换算为米制误差 */
function geoErrorMeters(
  actual: { lat: number; lon: number },
  expected: { lat: number; lon: number },
  atLat: number,
): number {
  const dLat = (actual.lat - expected.lat) * METERS_PER_DEG_LAT;
  const dLon = (actual.lon - expected.lon) * metersPerDegLon(atLat);
  return Math.hypot(dLat, dLon);
}

describe('ENU 局部坐标', () => {
  it('原点落在 (0, 0, 0)', () => {
    const frame = createEnuFrame();
    const enu = frame.toEnu(ORIGIN);
    expect(Math.abs(enu.east)).toBeLessThan(1e-9);
    expect(Math.abs(enu.north)).toBeLessThan(1e-9);
    expect(Math.abs(enu.up)).toBeLessThan(1e-9);
  });

  it('原点可配置，默认原点是 27.8213698N / 113.1284767E', () => {
    expect(DEFAULT_ORIGIN.lat).toBeCloseTo(27.8213698, 10);
    expect(DEFAULT_ORIGIN.lon).toBeCloseTo(113.1284767, 10);

    const custom = new LocalEnuFrame({ lat: 31.2304, lon: 121.4737 });
    const customOriginEnu = custom.toEnu({ lat: 31.2304, lon: 121.4737 });
    expect(Math.hypot(customOriginEnu.east, customOriginEnu.north)).toBeLessThan(1e-9);
    // 上海原点相对默认原点的距离应为数十万米量级，而不是 0
    const defaultFrame = createEnuFrame();
    const shanghaiInDefault = defaultFrame.toEnu({ lat: 31.2304, lon: 121.4737 });
    expect(Math.hypot(shanghaiInDefault.east, shanghaiInDefault.north)).toBeGreaterThan(800_000);
  });

  it('方向符号正确：东向偏移 → east>0，北向偏移 → north>0', () => {
    const frame = createEnuFrame();
    const eastPoint = frame.toEnu({ lat: ORIGIN.lat, lon: ORIGIN.lon + 0.001 });
    expect(eastPoint.east).toBeGreaterThan(90);
    expect(Math.abs(eastPoint.north)).toBeLessThan(0.05);

    const northPoint = frame.toEnu({ lat: ORIGIN.lat + 0.001, lon: ORIGIN.lon });
    // 该纬度子午线 0.001° 约 110.8m（球面近似 111.3m，椭球比球面略短）
    expect(northPoint.north).toBeGreaterThan(110);
    expect(northPoint.north).toBeLessThan(111.5);
    expect(Math.abs(northPoint.east)).toBeLessThan(1e-6);
  });

  it('经纬度按米制换算，而不是把度数当米、也不是 EPSG:3857 的 x/y', () => {
    const frame = createEnuFrame();
    const dLon = 0.01; // 约 984 m（纬度 27.82°）
    const point = frame.toEnu({ lat: ORIGIN.lat, lon: ORIGIN.lon + dLon });

    // 球面近似 111320·cos(lat)，与 WGS84 卯酉圈半径有约 0.7m/1km 的差异，允许 3m 容差
    const expectedEast = dLon * metersPerDegLon(ORIGIN.lat);
    expect(Math.abs(point.east - expectedEast)).toBeLessThan(3);

    // 若误用 EPSG:3857，同样 0.01° 会得到 ~1113 m，偏差超过 100 m
    const mercatorEast = dLon * 111319.49079327358;
    expect(Math.abs(mercatorEast - point.east)).toBeGreaterThan(100);

    // 蒙特卡洛底线：0.01° 不是 0.01 米
    expect(point.east).toBeGreaterThan(900);
  });

  it('正反算往返误差 < 1cm（城市范围内 ±0.05°）', () => {
    const frame = createEnuFrame();
    let worst = 0;

    for (let i = 0; i < 200; i += 1) {
      const lat = ORIGIN.lat + ((i % 20) - 10) * 0.005;
      const lon = ORIGIN.lon + (Math.floor(i / 20) - 5) * 0.005;
      const height = ((i % 7) - 3) * 12.5;

      const source = { lat, lon, height };
      const enu = frame.toEnu(source);
      const back = frame.toGeo(enu);

      expect(Math.abs(back.height - height)).toBeLessThan(0.01);
      const error = geoErrorMeters(back, source, lat);
      worst = Math.max(worst, error);
    }

    expect(worst).toBeLessThan(0.01);
  });

  it('远距离（±0.5°）往返误差仍 < 1cm', () => {
    const frame = createEnuFrame();
    let worst = 0;

    for (let i = 0; i < 50; i += 1) {
      const lat = ORIGIN.lat + ((i % 10) - 5) * 0.1;
      const lon = ORIGIN.lon + (Math.floor(i / 10) - 2.5) * 0.1;
      const height = (i % 5) * 40;

      const source = { lat, lon, height };
      const back = frame.toGeo(frame.toEnu(source));

      worst = Math.max(worst, geoErrorMeters(back, source, lat));
      expect(Math.abs(back.height - height)).toBeLessThan(0.01);
    }

    expect(worst).toBeLessThan(0.01);
  });

  it('场景坐标：x=东、y=天、z=南（北为 -Z）', () => {
    const frame = createEnuFrame();
    const north = frame.toScene({ lat: ORIGIN.lat + 0.001, lon: ORIGIN.lon });
    expect(north.z).toBeLessThan(-110);
    expect(Math.abs(north.x)).toBeLessThan(1e-6);

    const back = frame.fromScene(north);
    expect(geoErrorMeters(back, { lat: ORIGIN.lat + 0.001, lon: ORIGIN.lon }, ORIGIN.lat)).toBeLessThan(
      0.01,
    );
  });

  it('ECEF 反算在极点附近不发散', () => {
    const northPole = geodeticToEcef({ lat: 89.9999, lon: 42, height: 10 });
    const back = ecefToGeodetic(northPole.x, northPole.y, northPole.z);
    expect(back.lat).toBeCloseTo(89.9999, 3);
    expect(back.height).toBeCloseTo(10, 1);
  });

  it('非法原点参数直接报错', () => {
    expect(() => new LocalEnuFrame({ lat: Number.NaN, lon: 0 })).toThrow();
    expect(() => new LocalEnuFrame({ lat: 91, lon: 0 })).toThrow();
  });
});
