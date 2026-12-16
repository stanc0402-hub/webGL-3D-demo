import type {
  AssetManifest,
  BuildingChunk,
  DemLevel,
  GeoJsonLayer,
  ParkFeature,
  RoadFeature,
  WaterLayer,
} from './schema';
import { parseBuildings, parseDemTile } from './readers';
import { TerrainField, type TerrainTile } from './terrain';

export interface LoadedAssets {
  manifest: AssetManifest;
  buildings: BuildingChunk;
  terrain: Record<DemLevel, TerrainField>;
  parks: GeoJsonLayer<ParkFeature>;
  roads: GeoJsonLayer<RoadFeature>;
  water: WaterLayer;
  totalBytes: number;
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`资产加载失败 ${url}：HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`资产加载失败 ${url}：HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

async function loadTerrainLevel(
  base: string,
  manifest: AssetManifest,
  level: DemLevel,
): Promise<TerrainField> {
  const metas = manifest.terrain.tiles.filter((tile) => tile.level === level);
  if (metas.length === 0) {
    throw new Error(`manifest 缺少 ${level} 档 DEM 瓦片`);
  }

  const tiles: TerrainTile[] = await Promise.all(
    metas.map(async (meta) => {
      const buffer = await fetchBuffer(`${base}${meta.file}`);
      const parsed = parseDemTile(buffer);
      return { ...parsed, id: meta.id, row: meta.row, col: meta.col };
    }),
  );

  return new TerrainField(tiles);
}

/**
 * 真实资产加载：manifest → 建筑二进制 + 64×2 块 DEM 瓦片 + 公园/道路/水系 JSON。
 * 真实数据替换时只需要改 public/assets 内容，加载与渲染代码不动。
 */
export async function loadAssets(base = '/assets/'): Promise<LoadedAssets> {
  const manifest = await fetchJson<AssetManifest>(`${base}manifest.json`);

  const [buildings, near, far, parks, roads, water] = await Promise.all([
    fetchBuffer(`${base}buildings.bin`).then(parseBuildings),
    loadTerrainLevel(base, manifest, 'near'),
    loadTerrainLevel(base, manifest, 'far'),
    fetchJson<GeoJsonLayer<ParkFeature>>(`${base}parks.json`),
    fetchJson<GeoJsonLayer<RoadFeature>>(`${base}roads.json`),
    fetchJson<WaterLayer>(`${base}water.json`),
  ]);

  return {
    manifest,
    buildings,
    terrain: { near, far },
    parks,
    roads,
    water,
    totalBytes: manifest.totals.bytes,
  };
}
