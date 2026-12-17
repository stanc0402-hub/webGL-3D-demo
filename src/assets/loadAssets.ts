import type {
  AssetManifest,
  BuildingChunk,
  DemLevel,
  FootprintChunk,
  GeoJsonLayer,
  ParkFeature,
  RoadFeature,
  WaterLayer,
} from './schema';
import { cityAssetBase, DEFAULT_CITY_ID, type CityId } from '../cities';
import type { PoiFileEntry } from '../poi/poiFile';
import { parseBakedAO, type BakedAO } from './ao';
import { parseBuildings, parseDemTile, parseFootprints } from './readers';
import { TerrainField, type TerrainTile } from './terrain';

export interface LoadedAssets {
  cityId: CityId;
  manifest: AssetManifest;
  buildings: BuildingChunk;
  /** OSM 锚点的真实多边形（其余建筑仍是程序化盒体） */
  footprints: FootprintChunk;
  /** 烘焙 AO（ao.bin）；旧资产目录没有该文件时为 null，展示模式自动关闭 AO */
  ao: BakedAO | null;
  /** 文件驱动 POI；null 表示该城市沿用运行时派生（株洲） */
  poiFile: PoiFileEntry[] | null;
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
export async function loadAssets(
  cityId: CityId = DEFAULT_CITY_ID,
  base = cityAssetBase(cityId),
): Promise<LoadedAssets> {
  const manifest = await fetchJson<AssetManifest>(`${base}manifest.json`);
  if (manifest.city && manifest.city.id !== cityId) {
    throw new Error(`manifest 城市 ${manifest.city.id} 与请求的 ${cityId} 不一致`);
  }

  const [buildings, footprints, near, far, parks, roads, water, poiFile] = await Promise.all([
    fetchBuffer(`${base}buildings.bin`).then(parseBuildings),
    fetchBuffer(`${base}footprints.bin`).then(parseFootprints),
    loadTerrainLevel(base, manifest, 'near'),
    loadTerrainLevel(base, manifest, 'far'),
    fetchJson<GeoJsonLayer<ParkFeature>>(`${base}parks.json`),
    fetchJson<GeoJsonLayer<RoadFeature>>(`${base}roads.json`),
    fetchJson<WaterLayer>(`${base}water.json`),
    manifest.city?.poiFile
      ? fetchJson<PoiFileEntry[]>(`${base}${manifest.city.poiFile}`)
      : Promise.resolve(null),
  ]);

  // 烘焙 AO 是可选的：老资产 / 未重建的城市没有 ao.bin 时保持旧观感
  const aoMeta = manifest.assets.find((item) => item.kind === 'ao');
  const ao = aoMeta
    ? await fetchBuffer(`${base}${aoMeta.path}`).then(parseBakedAO)
    : null;

  if (footprints.count !== buildings.osmCount) {
    throw new Error(
      `footprints ${footprints.count} 条与 buildings.bin 的 OSM 记录 ${buildings.osmCount} 条不一致`,
    );
  }
  if (ao && ao.buildingAO.length !== buildings.count) {
    throw new Error(
      `AO 立面条数 ${ao.buildingAO.length} 与 buildings.bin 记录 ${buildings.count} 条不一致`,
    );
  }

  return {
    cityId,
    manifest,
    buildings,
    footprints,
    ao,
    poiFile,
    terrain: { near, far },
    parks,
    roads,
    water,
    totalBytes: manifest.totals.bytes,
  };
}
