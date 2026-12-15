/**
 * ENU（East / North / Up）局部米制坐标。
 *
 * 约定：
 * - 经纬度用「度」，高程用「米」，内部计算一律用米 + 弧度。
 * - 流程：WGS84 大地坐标 → ECEF（地心地固）→ 以城市中心为原点的 ENU 旋转平移。
 * - 禁止把 EPSG:3857（Web Mercator）的 x/y 直接当米用：其在纬度 27.8° 处的比例误差约 1.13 倍，
 *   且随纬度变化，用来做 500m 尺度的建筑/地形对齐会直接错位。
 */

/** WGS84 椭球参数 */
export const WGS84 = {
  a: 6378137.0,
  f: 1 / 298.257223563,
} as const;

/** WGS84 短半轴（米） */
export const WGS84_B = WGS84.a * (1 - WGS84.f);
/** WGS84 第一偏心率平方 */
export const WGS84_E2 = WGS84.f * (2 - WGS84.f);

/** 城市中心默认原点：27.8213698N / 113.1284767E（湖南株洲一带） */
export const DEFAULT_ORIGIN: Readonly<Required<GeoPoint>> = {
  lat: 27.8213698,
  lon: 113.1284767,
  height: 0,
};

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/** 大地坐标（度 + 米） */
export interface GeoPoint {
  lat: number;
  lon: number;
  /** 椭球高，缺省 0 */
  height?: number;
}

/** 局部 ENU 坐标（米） */
export interface EnuPoint {
  /** 东向，+E */
  east: number;
  /** 北向，+N */
  north: number;
  /** 天向，+U */
  up: number;
}

/** 三维笛卡尔坐标（ECEF 或场景坐标复用） */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 角度规范化到 [-180, 180) */
export function normalizeLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/** WGS84 大地坐标 → ECEF（米） */
export function geodeticToEcef(point: GeoPoint): Vec3 {
  const lat = point.lat * DEG2RAD;
  const lon = point.lon * DEG2RAD;
  const height = point.height ?? 0;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);

  const n = WGS84.a / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);

  return {
    x: (n + height) * cosLat * cosLon,
    y: (n + height) * cosLat * sinLon,
    z: (n * (1 - WGS84_E2) + height) * sinLat,
  };
}

/** ECEF → WGS84 大地坐标（迭代法，高度误差 < 1e-6 m，满足 < 1cm 的往返要求） */
export function ecefToGeodetic(x: number, y: number, z: number): Required<GeoPoint> {
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);

  if (p < 1e-9) {
    // 极点附近：经度无定义，直接由 z 判断南北极
    return {
      lat: z >= 0 ? 90 : -90,
      lon: 0,
      height: Math.abs(z) - WGS84_B,
    };
  }

  let lat = Math.atan2(z, p * (1 - WGS84_E2));
  let height = 0;

  for (let i = 0; i < 12; i += 1) {
    const sinLat = Math.sin(lat);
    const n = WGS84.a / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    height = p / Math.cos(lat) - n;

    const next = Math.atan2(z, p * (1 - (WGS84_E2 * n) / (n + height)));
    const delta = Math.abs(next - lat);
    lat = next;
    if (delta < 1e-14) break;
  }

  const sinLat = Math.sin(lat);
  const n = WGS84.a / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  height = p / Math.cos(lat) - n;

  return { lat: lat * RAD2DEG, lon: normalizeLon(lon * RAD2DEG), height };
}

/**
 * 以某个经纬度为原点的局部 ENU 坐标系。
 * 正算 toEnu：经纬度 → 米；反算 toGeo：米 → 经纬度。二者互为逆运算。
 */
export class LocalEnuFrame {
  readonly origin: Required<GeoPoint>;
  private readonly originEcef: Vec3;
  private readonly sinLat: number;
  private readonly cosLat: number;
  private readonly sinLon: number;
  private readonly cosLon: number;

  constructor(origin: GeoPoint = DEFAULT_ORIGIN) {
    if (!Number.isFinite(origin.lat) || !Number.isFinite(origin.lon)) {
      throw new Error('LocalEnuFrame: 原点 lat/lon 必须是有限数值');
    }
    if (Math.abs(origin.lat) > 90) {
      throw new Error('LocalEnuFrame: 原点纬度必须在 [-90, 90] 内');
    }

    this.origin = { lat: origin.lat, lon: origin.lon, height: origin.height ?? 0 };
    this.originEcef = geodeticToEcef(this.origin);

    const lat = this.origin.lat * DEG2RAD;
    const lon = this.origin.lon * DEG2RAD;
    this.sinLat = Math.sin(lat);
    this.cosLat = Math.cos(lat);
    this.sinLon = Math.sin(lon);
    this.cosLon = Math.cos(lon);
  }

  /** 经纬度 → 局部 ENU 米制坐标 */
  toEnu(point: GeoPoint): EnuPoint {
    const ecef = geodeticToEcef(point);
    const dx = ecef.x - this.originEcef.x;
    const dy = ecef.y - this.originEcef.y;
    const dz = ecef.z - this.originEcef.z;

    return {
      east: -this.sinLon * dx + this.cosLon * dy,
      north: -this.sinLat * this.cosLon * dx - this.sinLat * this.sinLon * dy + this.cosLat * dz,
      up: this.cosLat * this.cosLon * dx + this.cosLat * this.sinLon * dy + this.sinLat * dz,
    };
  }

  /** 局部 ENU 米制坐标 → 经纬度 */
  toGeo(point: EnuPoint): Required<GeoPoint> {
    const { east, north, up } = point;

    const dx =
      -this.sinLon * east - this.sinLat * this.cosLon * north + this.cosLat * this.cosLon * up;
    const dy =
      this.cosLon * east - this.sinLat * this.sinLon * north + this.cosLat * this.sinLon * up;
    const dz = this.cosLat * north + this.sinLat * up;

    return ecefToGeodetic(this.originEcef.x + dx, this.originEcef.y + dy, this.originEcef.z + dz);
  }

  /** 经纬度 → 场景坐标（x=东, y=天, z=南，即 three.js 右手系：北为 -Z） */
  toScene(point: GeoPoint): Vec3 {
    const enu = this.toEnu(point);
    return enuToScene(enu);
  }

  /** 场景坐标 → 经纬度 */
  fromScene(point: Vec3): Required<GeoPoint> {
    return this.toGeo({ east: point.x, north: -point.z, up: point.y });
  }
}

/** ENU → 场景坐标（three.js 右手系，z 轴朝南，因此 north 取负） */
export function enuToScene(enu: EnuPoint): Vec3 {
  return { x: enu.east, y: enu.up, z: -enu.north };
}

/** 场景坐标 → ENU */
export function sceneToEnu(point: Vec3): EnuPoint {
  return { east: point.x, north: -point.z, up: point.y };
}

/** 默认城市中心的 ENU 坐标系（原点可配置） */
export function createEnuFrame(origin: GeoPoint = DEFAULT_ORIGIN): LocalEnuFrame {
  return new LocalEnuFrame(origin);
}
