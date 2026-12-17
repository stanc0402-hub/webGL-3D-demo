import * as THREE from 'three';
import type { RoadNameAtlas } from './roadNameAtlas';
import {
  ROAD_NAME_HEIGHT_M,
  ROAD_NAME_LIFT_M,
  ROAD_NAME_SCREEN_CAP,
  buildRoadNameGeometry,
  rankRoadNames,
  roadNameAlpha,
  roadNameWorldSize,
  type ProjectedRoadName,
  type RoadNameLabel,
} from './roadNames';

/**
 * 贴地路名图层：1 个合并网格 + 1 张图集 = 1 个 draw call。
 *
 * 每帧只做「投影中点 → 优先级排序 / 重叠剔除 → 写顶点 alpha」，
 * 从不重建几何、不创建 DOM，因此切档 / 缩放时不会产生额外分配。
 */
export interface RoadNameViewport {
  width: number;
  height: number;
  pixelsPerMeter: number;
  cameraEast: number;
  cameraNorth: number;
}

export interface RoadNameLayerOptions {
  labels: readonly RoadNameLabel[];
  atlas: RoadNameAtlas;
  /** 场景坐标（x=东，z=南）的地形高程 */
  heightAt: (x: number, z: number) => number;
  project: (east: number, north: number, height: number) => { x: number; y: number; visible: boolean };
  lift?: number;
  height?: number;
}

export interface RoadNameLayerStats {
  total: number;
  visible: number;
  meshes: number;
  /** 本帧真实提交的 draw call（合并网格固定 1） */
  drawCalls: number;
  vertexCount: number;
  triangleCount: number;
  /** 当前可见的路名 id（≤60） */
  visibleIds: string[];
}

export class RoadNameLayer {
  readonly mesh: THREE.Mesh;
  private readonly labels: readonly RoadNameLabel[];
  private readonly ranges: Map<string, { vertexStart: number; vertexCount: number }>;
  private readonly colorAttribute: THREE.BufferAttribute;
  /** 每个路名的世界文字宽度 = 字高 × 图集长宽比 */
  private readonly textWidths = new Map<string, number>();
  private readonly heightAt: (x: number, z: number) => number;
  private readonly project: RoadNameLayerOptions['project'];
  private readonly lift: number;
  private readonly height: number;
  private readonly alphas = new Map<string, number>();
  private visibleCount = 0;
  private visibleIds: string[] = [];

  constructor(options: RoadNameLayerOptions) {
    this.labels = options.labels;
    this.heightAt = options.heightAt;
    this.project = options.project;
    this.lift = options.lift ?? ROAD_NAME_LIFT_M;
    this.height = options.height ?? ROAD_NAME_HEIGHT_M;

    for (const label of options.labels) {
      const slot = options.atlas.slots.get(label.id);
      if (!slot) continue;
      const size = roadNameWorldSize(slot.width / Math.max(1, slot.height), this.height);
      this.textWidths.set(label.id, size.width);
    }

    const built = buildRoadNameGeometry(options.labels, options.atlas.slots, options.heightAt, {
      lift: this.lift,
      height: this.height,
    });
    this.ranges = built.ranges;
    this.colorAttribute = built.geometry.getAttribute('color') as THREE.BufferAttribute;

    const material = new THREE.MeshBasicMaterial({
      map: options.atlas.texture,
      transparent: true,
      // 贴地文字不参与建筑 / 地形深度遮挡：从街道视角看，文字始终压在地面之上，
      // 否则 20m 宽的地面文字会被沿街建筑整块挡住。
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexColors: true,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    this.mesh = new THREE.Mesh(built.geometry, material);
    this.mesh.name = 'road-names';
    this.mesh.matrixAutoUpdate = false;
    this.mesh.frustumCulled = false;
  }

  getStats(): RoadNameLayerStats {
    const geometry = this.mesh.geometry;
    return {
      total: this.labels.length,
      visible: this.visibleCount,
      meshes: 1,
      drawCalls: this.mesh.visible ? 1 : 0,
      vertexCount: geometry.getAttribute('position').count,
      triangleCount: geometry.index ? geometry.index.count / 3 : 0,
      visibleIds: this.visibleIds,
    };
  }

  update(viewport: RoadNameViewport, fadeScale = 1): void {
    const scale = Number.isFinite(fadeScale) ? Math.min(1, Math.max(0, fadeScale)) : 1;
    const alpha = roadNameAlpha(viewport.pixelsPerMeter) * scale;
    if (alpha <= 0) {
      this.setAllAlpha(0);
      this.visibleCount = 0;
      this.visibleIds = [];
      return;
    }

    const projected = new Map<string, ProjectedRoadName>();
    for (const label of this.labels) {
      const height = this.heightAt(label.east, -label.north) + this.lift;
      const point = this.project(label.east, label.north, height);
      projected.set(label.id, {
        x: point.x,
        y: point.y,
        visible: point.visible,
        width: (this.textWidths.get(label.id) ?? this.height) * viewport.pixelsPerMeter,
        height: this.height * viewport.pixelsPerMeter,
      });
    }

    const ranked = rankRoadNames(this.labels, projected, viewport, ROAD_NAME_SCREEN_CAP);
    const visibleIds = new Set(ranked.map((label) => label.id));
    let visible = 0;
    for (const label of this.labels) {
      const isVisible = visibleIds.has(label.id);
      this.setLabelAlpha(label.id, isVisible ? alpha : 0);
      if (isVisible) visible += 1;
    }
    this.visibleCount = visible;
    this.visibleIds = ranked.map((label) => label.id);
  }

  private setLabelAlpha(id: string, value: number): void {
    const current = this.alphas.get(id) ?? 0;
    if (Math.abs(current - value) < 0.01) return;
    const range = this.ranges.get(id);
    if (!range) return;
    this.alphas.set(id, value);
    const colors = this.colorAttribute.array as Float32Array;
    for (let i = 0; i < range.vertexCount; i += 1) {
      colors[(range.vertexStart + i) * 4 + 3] = value;
    }
    this.colorAttribute.needsUpdate = true;
  }

  private setAllAlpha(value: number): void {
    let changed = false;
    const colors = this.colorAttribute.array as Float32Array;
    for (const [id, current] of this.alphas) {
      if (Math.abs(current - value) < 0.01) continue;
      const range = this.ranges.get(id);
      if (!range) continue;
      for (let i = 0; i < range.vertexCount; i += 1) {
        colors[(range.vertexStart + i) * 4 + 3] = value;
      }
      this.alphas.set(id, value);
      changed = true;
    }
    if (changed) this.colorAttribute.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
