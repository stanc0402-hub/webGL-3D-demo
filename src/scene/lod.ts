/**
 * 500m 瓦片地形 LOD 决策（纯逻辑，不依赖 three，可直接单测）。
 *
 * 规则（与需求一一对应）：
 * - 4×4km 数据集切成 8×8 块 500m 瓦片，每块独立在 33×33（近档）与 17×17（远档）之间切换。
 * - 判定依据是相机到瓦片中心的平面距离：< 500m 用近档，> 500×1.12 = 560m 退回远档（12% 滞回）。
 * - 过渡用 150m 距离带做透明度交叉淡入：距离 ≤ 410m 近档完全不透明，≥ 560m 近档完全透明，
 *   中间线性过渡，另一端用 1-α 绘制远档，避免切换瞬间跳变。
 * - 每帧切换量受两条预算约束：写入 ≤ 1.5MB buffer 或主线程 ≤ 6ms，先到先停；
 *   但每帧至少放行 1 次切换，避免预算过小时永远切不动（饥饿保护）。
 */

/** 地形 LOD 常量 */
export const TERRAIN_LOD = {
  /** 瓦片边长，米 */
  tileSizeMeters: 500,
  /** 相机到瓦片中心 ≤ 该距离用近档，米 */
  nearDistanceMeters: 500,
  /** 滞回比例：退出近档的距离 = nearDistanceMeters × (1 + hysteresisRatio) */
  hysteresisRatio: 0.12,
  /** 交叉淡入的距离带宽度，米 */
  fadeMeters: 150,
  /** 每帧索引写入预算，字节 */
  maxBytesPerFrame: 1.5 * 1024 * 1024,
  /** 每帧主线程预算，毫秒 */
  maxMsPerFrame: 6,
} as const;

/** 退出近档的距离阈值（560m） */
export const NEAR_EXIT_DISTANCE_M =
  TERRAIN_LOD.nearDistanceMeters * (1 + TERRAIN_LOD.hysteresisRatio);

/** 近档开始淡入的距离（410m = 560 - 150） */
export const FADE_START_DISTANCE_M = NEAR_EXIT_DISTANCE_M - TERRAIN_LOD.fadeMeters;

/** 单块瓦片索引缓冲字节数：近档 32×32×2 三角形，远档 16×16×2 三角形 */
export const TILE_INDEX_BYTES: Readonly<Record<'near' | 'far', number>> = {
  near: 32 * 32 * 2 * 3 * 4,
  far: 16 * 16 * 2 * 3 * 4,
};

export type TerrainLevel = 'near' | 'far';

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * 带滞回的层级判定。
 * - 当前是近档：只有距离超过退出阈值才退回远档；
 * - 当前是远档：只有距离小于进入阈值才升级到近档。
 */
export function resolveTileLevel(distance: number, current: TerrainLevel): TerrainLevel {
  if (current === 'near') {
    return distance > NEAR_EXIT_DISTANCE_M ? 'far' : 'near';
  }
  return distance < TERRAIN_LOD.nearDistanceMeters ? 'near' : 'far';
}

/** 近档不透明度：410m 起淡入，560m 完全透明 */
export function nearFadeAlpha(distance: number): number {
  return clamp01((NEAR_EXIT_DISTANCE_M - distance) / TERRAIN_LOD.fadeMeters);
}

/** 瓦片静态信息（来自 DEM 瓦片元数据） */
export interface LodTile {
  id: string;
  row: number;
  col: number;
  /** 瓦片中心 ENU 东向，米 */
  centerEast: number;
  /** 瓦片中心 ENU 北向，米 */
  centerNorth: number;
}

export interface LodTileState extends LodTile {
  level: TerrainLevel;
}

export interface LodSwitch {
  id: string;
  row: number;
  col: number;
  level: TerrainLevel;
  /** 触发切换时相机到瓦片中心的距离，米 */
  distance: number;
}

export interface LodTickResult {
  /** 本帧实际提交的切换 */
  switched: LodSwitch[];
  /** 因预算被推迟到下一帧的切换数 */
  deferred: number;
  nearCount: number;
  farCount: number;
  /** 本帧估算写入字节 */
  bytes: number;
  /** 本帧估算耗时 */
  elapsedMs: number;
}

export interface LodTickOptions {
  /** 注入时钟，便于单测 */
  now?: () => number;
  maxBytesPerFrame?: number;
  maxMsPerFrame?: number;
  /** 单次切换的字节成本估算，默认见 estimateLodBytes */
  bytesPerSwitch?: (level: TerrainLevel, nearCount: number, farCount: number) => number;
}

/**
 * 单次切换的成本估算：目标层单块索引 + 两层紧凑索引重建（活跃瓦片数 × 单块索引）。
 * 这是索引缓冲的上界估算，用来给每帧预算兜底。
 */
export function estimateLodBytes(
  level: TerrainLevel,
  nearCount: number,
  farCount: number,
): number {
  return (
    TILE_INDEX_BYTES[level] + nearCount * TILE_INDEX_BYTES.near + farCount * TILE_INDEX_BYTES.far
  );
}

/** 带预算的 LOD 调度器：维护每块瓦片的当前层级，按帧推进切换队列 */
export class TerrainLod {
  private readonly states: LodTileState[];
  private readonly byId = new Map<string, LodTileState>();
  private forced: TerrainLevel | null = null;

  constructor(tiles: readonly LodTile[], initial: TerrainLevel = 'far') {
    this.states = tiles.map((tile) => ({ ...tile, level: initial }));
    for (const state of this.states) this.byId.set(state.id, state);
  }

  get nearCount(): number {
    return this.states.filter((state) => state.level === 'near').length;
  }

  get farCount(): number {
    return this.states.length - this.nearCount;
  }

  getStates(): readonly LodTileState[] {
    return this.states;
  }

  getForcedLevel(): TerrainLevel | null {
    return this.forced;
  }

  /** 强制单档（low 档直接全远档）；传 null 恢复按距离调度 */
  forceLevel(level: TerrainLevel | null): void {
    this.forced = level;
    if (!level) return;
    for (const state of this.states) state.level = level;
  }

  getLevel(id: string): TerrainLevel | undefined {
    return this.byId.get(id)?.level;
  }

  /**
   * 每帧推进：先按滞回算出期望层级并按距离由近到远排队，再在预算内提交。
   * 每帧至少提交 1 次切换，防止预算极小时饿死。
   */
  tick(
    cameraEast: number,
    cameraNorth: number,
    options: LodTickOptions = {},
  ): LodTickResult {
    const now = options.now ?? (() => performance.now());
    const maxBytes = options.maxBytesPerFrame ?? TERRAIN_LOD.maxBytesPerFrame;
    const maxMs = options.maxMsPerFrame ?? TERRAIN_LOD.maxMsPerFrame;
    const costOf = options.bytesPerSwitch ?? estimateLodBytes;
    const start = now();

    const pending: LodSwitch[] = [];
    if (!this.forced) {
      for (const state of this.states) {
        const distance = Math.hypot(cameraEast - state.centerEast, cameraNorth - state.centerNorth);
        const wanted = resolveTileLevel(distance, state.level);
        if (wanted !== state.level) {
          pending.push({
            id: state.id,
            row: state.row,
            col: state.col,
            level: wanted,
            distance,
          });
        }
      }
      pending.sort((a, b) => a.distance - b.distance);
    }

    const switched: LodSwitch[] = [];
    let nearCount = this.nearCount;
    let farCount = this.farCount;
    let bytes = 0;

    for (const change of pending) {
      const cost = costOf(change.level, nearCount, farCount);
      const elapsed = now() - start;
      if (switched.length > 0 && (bytes + cost > maxBytes || elapsed > maxMs)) break;

      const state = this.byId.get(change.id);
      if (!state) continue;
      if (change.level === 'near') {
        state.level = 'near';
        nearCount += 1;
        farCount -= 1;
      } else {
        state.level = 'far';
        nearCount -= 1;
        farCount += 1;
      }
      bytes += cost;
      switched.push(change);
    }

    return {
      switched,
      deferred: pending.length - switched.length,
      nearCount,
      farCount,
      bytes,
      elapsedMs: now() - start,
    };
  }
}
