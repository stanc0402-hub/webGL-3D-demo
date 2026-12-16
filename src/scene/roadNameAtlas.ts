import * as THREE from 'three';
import {
  ROAD_NAME_ATLAS_HEIGHT,
  ROAD_NAME_ATLAS_WIDTH,
  ROAD_NAME_FONT_PX,
  packAtlasSlots,
  type AtlasSlot,
} from './roadNames';

/**
 * 路名图集的启动期烘焙。
 *
 * 2048×768 单张 RGBA 图集（55 个名称实际用到约 700px 高），所有路名一次画完；
 * 布局由 packAtlasSlots 决定，同样的名称 + 字体永远得到同样的 UV。
 * 图集数据（PNG dataURL + UV 槽位）按内容哈希缓存在 sessionStorage，刷新后优先复用；
 * 内存里再按同一 key 缓存纹理对象。
 */

export interface RoadNameAtlas {
  texture: THREE.Texture;
  slots: Map<string, AtlasSlot>;
  width: number;
  height: number;
  /** PNG 字节数（由 dataURL 反推，不含 base64 膨胀） */
  bytes: number;
  /** 实际占用高度，便于判断图集余量 */
  usedHeight: number;
  buildMs: number;
  cached: boolean;
}

export interface RoadNameAtlasItem {
  id: string;
  text: string;
}

export const ROAD_NAME_FONT_FAMILY =
  "'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC', system-ui, sans-serif";

export const ROAD_NAME_FONT = `600 ${ROAD_NAME_FONT_PX}px ${ROAD_NAME_FONT_FAMILY}`;

const CACHE_PREFIX = 'webgl-3d-demo:roadname-atlas:';
const PADDING = 6;

const memoryCache = new Map<string, RoadNameAtlas>();

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function roadNameAtlasKey(items: readonly RoadNameAtlasItem[]): string {
  const payload = items.map((item) => `${item.id}\u0000${item.text}`).join('\u0001');
  return fnv1a(
    `${ROAD_NAME_ATLAS_WIDTH}x${ROAD_NAME_ATLAS_HEIGHT}|${ROAD_NAME_FONT}|${payload}`,
  );
}

export function estimatePngBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const base64 = dataUrl.slice(comma + 1);
  return Math.ceil((base64.length * 3) / 4);
}

interface CachedAtlas {
  slots: AtlasSlot[];
  dataUrl: string;
  bytes: number;
  usedHeight: number;
}

function readCache(key: string): CachedAtlas | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(`${CACHE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedAtlas;
    if (!Array.isArray(parsed.slots) || typeof parsed.dataUrl !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: CachedAtlas): void {
  try {
    globalThis.sessionStorage?.setItem(`${CACHE_PREFIX}${key}`, JSON.stringify(value));
  } catch {
    /* 隐私模式 / 配额不足时只影响跨刷新缓存，不影响本次渲染 */
  }
}

function slotMap(slots: readonly AtlasSlot[]): Map<string, AtlasSlot> {
  return new Map(slots.map((slot) => [slot.id, slot]));
}

function decodeImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('路名图集 PNG 解码失败'));
    image.src = dataUrl;
  });
}

function makeTexture(source: HTMLCanvasElement | HTMLImageElement): THREE.Texture {
  const texture = new THREE.Texture(source as unknown as HTMLCanvasElement);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function bakeAtlas(items: readonly RoadNameAtlasItem[]): {
  canvas: HTMLCanvasElement;
  slots: AtlasSlot[];
  dataUrl: string;
  bytes: number;
  usedHeight: number;
} {
  const canvas = document.createElement('canvas');
  canvas.width = ROAD_NAME_ATLAS_WIDTH;
  canvas.height = ROAD_NAME_ATLAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('路名图集：无法创建 2D canvas');

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = ROAD_NAME_FONT;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  // 先量宽高，再交给纯函数做确定性打包
  const measured = items.map((item) => {
    const metrics = ctx.measureText(item.text);
    return {
      id: item.id,
      width: Math.max(1, Math.ceil(metrics.width)),
      height: Math.ceil(ROAD_NAME_FONT_PX * 1.2),
    };
  });
  const layout = packAtlasSlots(
    measured,
    ROAD_NAME_ATLAS_WIDTH,
    ROAD_NAME_ATLAS_HEIGHT,
    PADDING,
  );
  const slots = slotMap(layout.slots);

  // 深色字直接压在地形上：2048×768 实测 PNG 约 233KB；加白描边会涨到 450KB+，
  // 超出 300KB 预算，所以这里只用单色填充。
  ctx.fillStyle = '#1f2428';
  for (const item of items) {
    const slot = slots.get(item.id);
    if (!slot) continue;
    ctx.fillText(item.text, slot.x, slot.y);
  }

  const dataUrl = canvas.toDataURL('image/png');
  return {
    canvas,
    slots: layout.slots,
    dataUrl,
    bytes: estimatePngBytes(dataUrl),
    usedHeight: layout.usedHeight,
  };
}

/**
 * 优先读内存缓存 → sessionStorage 缓存 → 现场 canvas 烘焙。
 * 失败时也不会阻塞场景：调用方捕获后跳过路名图层。
 */
export async function loadOrBuildRoadNameAtlas(
  items: readonly RoadNameAtlasItem[],
): Promise<RoadNameAtlas> {
  const key = roadNameAtlasKey(items);
  const memory = memoryCache.get(key);
  if (memory) return { ...memory, cached: true };

  const startedAt = performance.now();
  const cached = readCache(key);
  if (cached) {
    const image = await decodeImage(cached.dataUrl);
    const atlas: RoadNameAtlas = {
      texture: makeTexture(image),
      slots: slotMap(cached.slots),
      width: ROAD_NAME_ATLAS_WIDTH,
      height: ROAD_NAME_ATLAS_HEIGHT,
      bytes: cached.bytes,
      usedHeight: cached.usedHeight,
      buildMs: Math.round((performance.now() - startedAt) * 10) / 10,
      cached: true,
    };
    memoryCache.set(key, atlas);
    return atlas;
  }

  const baked = bakeAtlas(items);
  writeCache(key, {
    slots: baked.slots,
    dataUrl: baked.dataUrl,
    bytes: baked.bytes,
    usedHeight: baked.usedHeight,
  });
  const atlas: RoadNameAtlas = {
    texture: makeTexture(baked.canvas),
    slots: slotMap(baked.slots),
    width: ROAD_NAME_ATLAS_WIDTH,
    height: ROAD_NAME_ATLAS_HEIGHT,
    bytes: baked.bytes,
    usedHeight: baked.usedHeight,
    buildMs: Math.round((performance.now() - startedAt) * 10) / 10,
    cached: false,
  };
  memoryCache.set(key, atlas);
  return atlas;
}
