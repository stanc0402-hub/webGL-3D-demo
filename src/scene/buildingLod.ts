import { BUILDING_FLAGS, type BuildingRecord } from '../assets/schema';

/**
 * 建筑级远近两档 LOD 决策（纯逻辑，不依赖 three，可直接单测）。
 *
 * 规则（与需求一一对应）：
 * - 按 500m 瓦片分档（与地形 LOD 同一套 8×8 网格，原点 -2000m）：
 *   相机到瓦片中心 < 500m 用近档，> 500×1.12 = 560m 退回远档（12% 滞回）。
 * - 过渡带 150m（410–560m）：近档 alpha 从 410m 的 1 线性降到 560m 的 0，
 *   远档取 1-alpha，两层同时绘制、透明度互补，因此任何距离都不会整城跳变。
 *   alpha 按瓦片写入每个顶点；近档用逐顶点 alpha 控制淡出（只做裁切，见下），
 *   远档用顶点色 alpha 做真正的交叉淡入。
 * - 每帧切换量受两条预算约束：索引写入估算 ≤ 1.5MB 或主线程 ≤ 6ms，先到先停；
 *   每帧至少放行 1 次切换，避免预算过小时永远切不动（饥饿保护）。
 * - 连续变化的 alpha 与离散的成员切换分开：alpha 每帧按 1/64 量化增量上传，
 *   也走同一份字节预算，超出预算的部分留到下一帧。
 */

export const BUILDING_LOD = {
  /** 瓦片边长，米 */
  tileSizeMeters: 500,
  /** 每边瓦片数（4km 数据集 = 8×8） */
  tilesPerSide: 8,
  /** 瓦片网格西边界 / 北边界（ENU 米） */
  originEast: -2000,
  originNorth: 2000,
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
  /** 参与绘制的 alpha 下限，低于该值的档位整片裁掉 */
  minAlpha: 0.005,
  /** alpha 量化档数（64 → 过渡带内每档约 2.3m，滚动时看不出台阶） */
  alphaSteps: 64,
} as const;

/** 退出近档的距离阈值（560m） */
export const BUILDING_NEAR_EXIT_M =
  BUILDING_LOD.nearDistanceMeters * (1 + BUILDING_LOD.hysteresisRatio);

/** 近档开始淡出的距离（410m = 560 - 150） */
export const BUILDING_FADE_NEAR_M = BUILDING_NEAR_EXIT_M - BUILDING_LOD.fadeMeters;

export type BuildingLevel = 'near' | 'far';

export interface BuildingLodTile {
  /** row * tilesPerSide + col */
  slot: number;
  row: number;
  col: number;
  /** 瓦片中心 ENU 东向，米 */
  centerEast: number;
  /** 瓦片中心 ENU 北向，米 */
  centerNorth: number;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampTileIndex(value: number): number {
  const max = BUILDING_LOD.tilesPerSide - 1;
  if (value < 0) return 0;
  if (value > max) return max;
  return value;
}

/** 场景 x（东向）→ 瓦片列号，越界夹到 0..7 */
export function buildingTileCol(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return clampTileIndex(
    Math.floor((x - BUILDING_LOD.originEast) / BUILDING_LOD.tileSizeMeters),
  );
}

/** 场景 z（南向）→ 瓦片行号，越界夹到 0..7 */
export function buildingTileRow(z: number): number {
  if (!Number.isFinite(z)) return 0;
  // 行号从北往南：row = floor((originNorth - north) / 500)，north = -z
  return clampTileIndex(
    Math.floor((BUILDING_LOD.originNorth + z) / BUILDING_LOD.tileSizeMeters),
  );
}

/** 场景 (x, z) → 瓦片槽位（row * 8 + col） */
export function buildingTileSlotAt(x: number, z: number): number {
  return buildingTileRow(z) * BUILDING_LOD.tilesPerSide + buildingTileCol(x);
}

/** 全部 8×8 瓦片（与地形 LOD 完全对齐） */
export function createBuildingLodTiles(): BuildingLodTile[] {
  const tiles: BuildingLodTile[] = [];
  const half = BUILDING_LOD.tileSizeMeters / 2;
  for (let row = 0; row < BUILDING_LOD.tilesPerSide; row += 1) {
    for (let col = 0; col < BUILDING_LOD.tilesPerSide; col += 1) {
      tiles.push({
        slot: row * BUILDING_LOD.tilesPerSide + col,
        row,
        col,
        centerEast:
          BUILDING_LOD.originEast + col * BUILDING_LOD.tileSizeMeters + half,
        centerNorth:
          BUILDING_LOD.originNorth - row * BUILDING_LOD.tileSizeMeters - half,
      });
    }
  }
  return tiles;
}

/**
 * 带滞回的层级判定。
 * - 当前是近档：只有距离超过 560m 才退回远档；
 * - 当前是远档：只有距离小于 500m 才升级到近档。
 * `nearDistanceMeters` 可由展示模式按视距放大（近景需要更大范围走近档）。
 */
export function resolveBuildingLevel(
  distance: number,
  current: BuildingLevel,
  nearDistanceMeters: number = BUILDING_LOD.nearDistanceMeters,
): BuildingLevel {
  if (!Number.isFinite(distance)) return 'far';
  const near = Math.max(1, nearDistanceMeters);
  const exit = near * (1 + BUILDING_LOD.hysteresisRatio);
  if (current === 'near') {
    return distance > exit ? 'far' : 'near';
  }
  return distance < near ? 'near' : 'far';
}

/** 近档不透明度：≤410m 为 1，≥560m 为 0，中间线性过渡；随近档半径同步平移 */
export function buildingNearAlpha(
  distance: number,
  nearDistanceMeters: number = BUILDING_LOD.nearDistanceMeters,
): number {
  if (!Number.isFinite(distance)) return 0;
  const exit = Math.max(1, nearDistanceMeters) * (1 + BUILDING_LOD.hysteresisRatio);
  return clamp01((exit - distance) / BUILDING_LOD.fadeMeters);
}

/** alpha 量化（默认 64 档），让逐帧顶点上传只发生在跨越档位时 */
export function quantizeBuildingAlpha(
  alpha: number,
  steps = BUILDING_LOD.alphaSteps,
): number {
  const safeSteps = Math.max(1, Math.round(steps));
  return Math.round(clamp01(alpha) * safeSteps) / safeSteps;
}

/**
 * 按瓦片（先槽位、后记录下标）排序记录下标；地下结构不参与建筑 LOD。
 * 近 / 远两套几何都按这个顺序生成，索引块才能按瓦片连续切分。
 */
export function sortBuildingRecordIds(
  records: readonly BuildingRecord[],
): number[] {
  const ids: number[] = [];
  records.forEach((record, id) => {
    if ((record.flags & BUILDING_FLAGS.UNDERGROUND) !== 0) return;
    ids.push(id);
  });
  ids.sort((a, b) => {
    const ra = records[a];
    const rb = records[b];
    const slotDiff = buildingTileSlotAt(ra.x, ra.z) - buildingTileSlotAt(rb.x, rb.z);
    return slotDiff !== 0 ? slotDiff : a - b;
  });
  return ids;
}

export interface BuildingLodCosts {
  /** 某瓦片切档需要重写的索引字节（近 + 远，按实际几何估算） */
  indexBytes?: (slot: number, level: BuildingLevel) => number;
  /** 某瓦片两层 alpha 写入字节（近档逐顶点 + 远档逐顶点） */
  alphaBytes?: (slot: number) => number;
}

export interface BuildingLodTick {
  enabled: boolean;
  /** 当前处于近档 / 远档的瓦片数（带滞回，合计 64） */
  nearTiles: number;
  farTiles: number;
  /** 本帧参与绘制的瓦片槽位（升序） */
  activeNear: readonly number[];
  activeFar: readonly number[];
  /** 本帧实际写入 alpha 的瓦片槽位 */
  alphaSlots: readonly number[];
  /** 本帧是否发生成员切换（需要重建索引 / 标脏阴影） */
  membershipChanged: boolean;
  toggled: number;
  deferred: number;
  /** 本帧切档的索引写入估算字节 */
  bytes: number;
  /** 本帧 alpha 写入估算字节 */
  alphaBytes: number;
  elapsedMs: number;
}

export interface BuildingLodOptions {
  now?: () => number;
  maxBytesPerFrame?: number;
  maxMsPerFrame?: number;
}

interface TileState extends BuildingLodTile {
  level: BuildingLevel;
  activeNear: boolean;
  activeFar: boolean;
  distance: number;
  targetAlpha: number;
  appliedAlpha: number;
}

/**
 * 带预算的建筑 LOD 调度器：维护每块瓦片的层级、参与绘制的档位与 alpha。
 * 场景层只负责按 `activeNear/activeFar` 重建索引、按 `alphaSlots` 写顶点 alpha。
 */
export class BuildingLod {
  private readonly states: TileState[];
  private enabledFlag = true;
  private readonly indexBytesOf: (slot: number, level: BuildingLevel) => number;
  private readonly alphaBytesOf: (slot: number) => number;
  /** 已提交的 alpha（按槽位），供场景读取 */
  readonly alphas: Float32Array;
  private activeNearSlots: number[] = [];
  private activeFarSlots: number[] = [];
  private readonly alphaSlots: number[] = [];
  private nearTileCount = 0;
  private farTileCount = 0;
  /** 近档半径（米），展示模式近景会按视距放大 */
  private nearDistanceMeters: number = BUILDING_LOD.nearDistanceMeters;

  constructor(tiles: readonly BuildingLodTile[], costs: BuildingLodCosts = {}) {
    const slotCount = BUILDING_LOD.tilesPerSide * BUILDING_LOD.tilesPerSide;
    this.states = new Array<TileState>(slotCount);
    for (const tile of tiles) {
      if (tile.slot < 0 || tile.slot >= slotCount) continue;
      this.states[tile.slot] = {
        ...tile,
        level: 'far',
        // 初始两侧都参与绘制：近档不透明、远档 alpha 0，第一帧不会出现空洞
        activeNear: true,
        activeFar: true,
        distance: Number.POSITIVE_INFINITY,
        targetAlpha: 0,
        // 初始按「远档全透明 + 近档全不透明」对齐，避免第一帧出现两套几何同时可见
        appliedAlpha: 1,
      };
    }
    this.alphas = new Float32Array(slotCount).fill(1);
    this.indexBytesOf = costs.indexBytes ?? (() => 0);
    this.alphaBytesOf = costs.alphaBytes ?? (() => 0);
    this.recountLevels();
    this.refreshActiveSlots();
  }

  get enabled(): boolean {
    return this.enabledFlag;
  }

  /** 关闭建筑 LOD：全部瓦片锁近档（?lod=0 对照用） */
  setEnabled(enabled: boolean): void {
    this.enabledFlag = enabled;
  }

  /**
   * 调整近档半径（默认 500m）。展示模式推近时按 1.5× 视距放大，
   * 让画面内（近景约 370m 宽）全部落在近档，避免近 / 远档叠影。
   */
  setNearDistanceMeters(meters: number): void {
    if (!Number.isFinite(meters)) return;
    this.nearDistanceMeters = Math.max(1, meters);
  }

  get nearDistance(): number {
    return this.nearDistanceMeters;
  }

  getActiveNear(): readonly number[] {
    return this.activeNearSlots;
  }

  getActiveFar(): readonly number[] {
    return this.activeFarSlots;
  }

  getAlpha(slot: number): number {
    return this.alphas[slot] ?? 0;
  }

  /**
   * 每帧推进：先算目标 alpha / 带滞回的层级，再把成员切换按预算提交，
   * 最后在剩余预算内写 alpha。每帧至少放行 1 次切换（饥饿保护）。
   */
  tick(
    cameraEast: number,
    cameraNorth: number,
    options: BuildingLodOptions = {},
  ): BuildingLodTick {
    const now = options.now ?? (() => performance.now());
    const maxBytes = options.maxBytesPerFrame ?? BUILDING_LOD.maxBytesPerFrame;
    const maxMs = options.maxMsPerFrame ?? BUILDING_LOD.maxMsPerFrame;
    const startedAt = now();
    this.alphaSlots.length = 0;

    interface PendingSwitch {
      slot: number;
      near: boolean;
      far: boolean;
      distance: number;
      cost: number;
    }
    const pending: PendingSwitch[] = [];
    const alphaPending: Array<{ slot: number; alpha: number; distance: number; cost: number }> = [];

    for (const state of this.states) {
      if (!state) continue;
      const distance = Math.hypot(
        cameraEast - state.centerEast,
        cameraNorth - state.centerNorth,
      );
      state.distance = distance;
      state.level = this.enabledFlag
        ? resolveBuildingLevel(distance, state.level, this.nearDistanceMeters)
        : 'near';
      const target = this.enabledFlag
        ? quantizeBuildingAlpha(buildingNearAlpha(distance, this.nearDistanceMeters))
        : 1;
      state.targetAlpha = target;

      const wantNear = target > BUILDING_LOD.minAlpha;
      const wantFar = 1 - target > BUILDING_LOD.minAlpha;
      if (wantNear !== state.activeNear || wantFar !== state.activeFar) {
        pending.push({
          slot: state.slot,
          near: wantNear,
          far: wantFar,
          distance,
          cost: this.indexBytesOf(state.slot, 'near') + this.indexBytesOf(state.slot, 'far'),
        });
      }

      if (Math.abs(target - state.appliedAlpha) > 1e-6) {
        alphaPending.push({
          slot: state.slot,
          alpha: target,
          distance,
          cost: this.alphaBytesOf(state.slot),
        });
      }
    }

    // 切档：离相机近的优先提交；同瓦片近 / 远两侧一起提交，避免单侧缺档出现空洞
    pending.sort((a, b) => a.distance - b.distance || a.slot - b.slot);
    let toggled = 0;
    let bytes = 0;
    for (const change of pending) {
      const elapsed = now() - startedAt;
      if (toggled > 0 && (bytes + change.cost > maxBytes || elapsed > maxMs)) break;
      const state = this.states[change.slot];
      if (!state) continue;
      state.activeNear = change.near;
      state.activeFar = change.far;
      bytes += change.cost;
      toggled += 1;
    }

    const membershipChanged = toggled > 0;
    if (membershipChanged) {
      this.refreshActiveSlots();
    }

    // alpha：同样受字节 / 时间预算约束，超出的留到下一帧（量化后不会累积误差）
    alphaPending.sort((a, b) => a.distance - b.distance || a.slot - b.slot);
    let alphaBytes = 0;
    let alphaCount = 0;
    for (const change of alphaPending) {
      const elapsed = now() - startedAt;
      if (alphaCount > 0 && (bytes + alphaBytes + change.cost > maxBytes || elapsed > maxMs)) {
        break;
      }
      const state = this.states[change.slot];
      if (!state) continue;
      state.appliedAlpha = change.alpha;
      this.alphas[change.slot] = change.alpha;
      this.alphaSlots.push(change.slot);
      alphaBytes += change.cost;
      alphaCount += 1;
    }

    // 层级计数每帧重算：滞回状态只在本帧更新，重算成本可忽略（64 项）
    this.recountLevels();

    return {
      enabled: this.enabledFlag,
      nearTiles: this.nearTileCount,
      farTiles: this.farTileCount,
      activeNear: this.activeNearSlots,
      activeFar: this.activeFarSlots,
      alphaSlots: this.alphaSlots,
      membershipChanged,
      toggled,
      deferred: pending.length - toggled,
      bytes,
      alphaBytes,
      elapsedMs: now() - startedAt,
    };
  }

  /** 清空上一帧的 alpha 槽位列表前先取走引用（调用方在 tick 内同步消费） */
  private refreshActiveSlots(): void {
    this.activeNearSlots.length = 0;
    this.activeFarSlots.length = 0;
    for (const state of this.states) {
      if (!state) continue;
      if (state.activeNear) this.activeNearSlots.push(state.slot);
      if (state.activeFar) this.activeFarSlots.push(state.slot);
    }
  }

  private recountLevels(): void {
    let near = 0;
    for (const state of this.states) {
      if (!state) continue;
      if (state.level === 'near') near += 1;
    }
    this.nearTileCount = near;
    this.farTileCount = this.states.filter(Boolean).length - near;
  }
}
