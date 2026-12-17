import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CITY_IDS,
  CITY_OPTIONS,
  DEFAULT_CITY_ID,
  cityAssetBase,
  cityAssetBaseWith,
  cityOption,
  isCityId,
  resolveCityId,
} from './cities';

function cityConfig(id: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`../cities/${id}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
}

describe('城市配置解析', () => {
  it('株洲 / 长沙配置字段齐全，资产目录不重复', () => {
    const required = [
      'id',
      'nameZh',
      'nameEn',
      'center',
      'edgeMeters',
      'tile',
      'density',
      'rules',
      'poiFile',
      'assetDir',
      'dataDir',
      'crs',
      'attribution',
    ];
    for (const id of CITY_IDS) {
      const config = cityConfig(id);
      expect(config.id).toBe(id);
      for (const key of required) {
        expect(config).toHaveProperty(key);
      }
      expect((config.center as { lon: number }).lon).toBeGreaterThan(70);
      expect((config.tile as { tilesPerSide: number }).tilesPerSide).toBe(8);
      expect((config.rules as { cluster: string }).cluster.length).toBeGreaterThan(10);
      expect(String(config.crs)).toContain('WGS84');
      expect(String(config.attribution)).toContain('OpenStreetMap');
    }
    expect(new Set(CITY_IDS).size).toBe(2);
  });

  it('长沙 POI 文件 14 条且字段完整', () => {
    const pois = JSON.parse(
      readFileSync(new URL('../cities/changsha-pois.json', import.meta.url), 'utf8'),
    ) as Array<Record<string, unknown>>;
    expect(pois).toHaveLength(14);
    for (const poi of pois) {
      expect(typeof poi.id).toBe('string');
      expect(['landmark', 'park', 'bridge']).toContain(poi.kind);
      expect(typeof poi.titleZh).toBe('string');
      expect(Number(poi.lon)).toBeGreaterThan(70);
      expect(Number(poi.lat)).toBeGreaterThan(20);
    }
    expect(pois.filter((poi) => poi.kind === 'bridge')).toHaveLength(3);
    expect(pois.filter((poi) => poi.kind === 'park')).toHaveLength(3);
  });
});

describe('城市路径解析', () => {
  it('未知 / 空值回落到株洲，合法值原样返回', () => {
    expect(resolveCityId('changsha')).toBe('changsha');
    expect(resolveCityId('zhuzhou')).toBe('zhuzhou');
    expect(resolveCityId(null)).toBe(DEFAULT_CITY_ID);
    expect(resolveCityId('beijing')).toBe('zhuzhou');
    expect(isCityId('changsha')).toBe(true);
    expect(isCityId('cs')).toBe(false);
  });

  it('资产基路径为 <BASE_URL>assets/<assetDir>/，支持 Pages 子路径', () => {
    expect(cityAssetBase('zhuzhou')).toBe('/assets/zhuzhou/');
    expect(cityAssetBase('changsha')).toBe('/assets/changsha/');
    expect(cityAssetBaseWith('/webGL-3D-demo/', 'zhuzhou')).toBe(
      '/webGL-3D-demo/assets/zhuzhou/',
    );
    expect(cityAssetBaseWith('/webGL-3D-demo', 'changsha')).toBe(
      '/webGL-3D-demo/assets/changsha/',
    );
    expect(cityAssetBaseWith('/', 'changsha')).toBe('/assets/changsha/');
    for (const city of CITY_OPTIONS) {
      expect(cityOption(city.id)).toBe(city);
      expect(city.assetDir).toBe(city.id);
    }
  });
});
