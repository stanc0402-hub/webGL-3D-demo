/**
 * 展示模式道路带（暖橙核心 + 奶油描边）。
 *
 * 逐段生成四边形，把「描边」和「核心」两次绘制合并到同一个几何里，
 * 用顶点色区分、核心抬高 0.3m 保证描边不会被盖住，最终 1 个 draw call。
 */

export interface RibbonPass {
  /** 带宽（米） */
  width: number;
  /** 相对地面的抬高（米） */
  yOffset: number;
  /** 线色（线性空间 RGB 0..1） */
  color: readonly [number, number, number];
}

export interface RibbonGeometryData {
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  triangles: number;
}

/**
 * @param paths 道路折线（ENU：x 东、y 北，扁平数组）
 * @param heightAt 场景坐标高程采样（x 东、z 南）
 * @param passes 先画的宽描边在前，核心在后
 */
export function buildRoadRibbonGeometry(
  paths: readonly (readonly number[])[],
  heightAt: (x: number, z: number) => number,
  passes: readonly RibbonPass[],
): RibbonGeometryData {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const pass of passes) {
    const half = pass.width / 2;
    for (const path of paths) {
      for (let i = 0; i + 3 < path.length; i += 2) {
        const ax = path[i];
        const az = path[i + 1];
        const bx = path[i + 2];
        const bz = path[i + 3];
        const dx = bx - ax;
        const dz = bz - az;
        const length = Math.hypot(dx, dz);
        if (length < 1e-3) continue;

        const nx = (-dz / length) * half;
        const nz = (dx / length) * half;
        const base = positions.length / 3;

        const corners: readonly [number, number][] = [
          [ax + nx, az + nz],
          [ax - nx, az - nz],
          [bx + nx, bz + nz],
          [bx - nx, bz - nz],
        ];
        for (const [east, north] of corners) {
          positions.push(east, heightAt(east, -north) + pass.yOffset, -north);
          colors.push(pass.color[0], pass.color[1], pass.color[2]);
        }
        indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
    triangles: indices.length / 3,
  };
}
