/**
 * 展示模式道路带（暖橙核心 + 奶油描边）。
 *
 * 逐段生成四边形，把「描边」和「核心」两次绘制合并到同一个几何里，
 * 用顶点色区分；核心与描边共用同一张地形横断面（按宽度比例插值），
 * 只靠 yOffset 保证核心始终压在描边之上，避免在起伏地形上描边穿到核心前面。
 *
 * 顶点顺序按「先所有描边、后所有核心」排列：即使两段道路在路口共面，
 * 后绘制的核心也能稳定覆盖描边。
 */

export interface RibbonPass {
  /** 带宽（米） */
  width: number;
  /** 相对地面的抬高（米），必须随 pass 递增 */
  yOffset: number;
  /** 线色（线性空间 RGB 0..1） */
  color: readonly [number, number, number];
  /**
   * 只画两侧描边（内空宽度，米）。展示模式用它把奶油描边做成空心轮廓：
   * 核心下方不再压着整条描边，路口 / 坡地不会出现大面积奶油色穿透。
   */
  innerWidth?: number;
}

export interface RibbonGeometryData {
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  triangles: number;
}

interface RibbonSegment {
  /** 中心线端点（ENU）与横断面单位法线 */
  ax: number;
  az: number;
  bx: number;
  bz: number;
  nx: number;
  nz: number;
  /** 最宽 pass 的四个角高程（地形）与横断面中心高程 */
  centerA: number;
  centerB: number;
  slopeA: number;
  slopeB: number;
  /** 本路段按道路等级缩放后的半宽（米） */
  halfWidth: number;
}

export interface RibbonOptions {
  /** 自适应细分的最大递归深度（默认 4，即最长路段最多切 16 段） */
  maxSubdivisions?: number;
  /** 允许的路面与地形高差（米，默认 0.35）：超过才继续细分 */
  heightToleranceMeters?: number;
  /**
   * 逐条道路的总宽（米，与 paths 一一对应）。缺省或非正数时沿用 passes[0] 的宽度。
   * 构建期按同一张 `road-widths.json` 做建筑 / 公园避让，渲染必须使用同样的宽度，
   * 否则数据层判 0 相交但画面上仍会压路。
   */
  widths?: readonly number[];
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
  options: RibbonOptions = {},
): RibbonGeometryData {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  if (passes.length === 0) {
    return {
      positions: new Float32Array(),
      colors: new Float32Array(),
      indices: new Uint32Array(),
      triangles: 0,
    };
  }

  // 最宽的 pass 是地形贴合基准；后续 pass 的顶点都落在同一张横断面上
  const base = passes[0];
  const baseHalf = base.width / 2;
  const maxDepth =
    options.maxSubdivisions !== undefined && options.maxSubdivisions >= 0
      ? Math.floor(options.maxSubdivisions)
      : 4;
  const tolerance =
    options.heightToleranceMeters !== undefined && options.heightToleranceMeters > 0
      ? options.heightToleranceMeters
      : 0.35;
  const segments: RibbonSegment[] = [];

  paths.forEach((path, pathIndex) => {
    const declaredWidth = options.widths?.[pathIndex];
    const pathHalf =
      declaredWidth !== undefined && declaredWidth > 0 ? declaredWidth / 2 : baseHalf;
    // 横断面高程按本路段的半宽采样；宽度不超过基准 pass（26m 主干道）时
    // 后续 pass 按 halfWidth / baseHalf 等比缩放，观感与原实现一致。
    const sampleHalf = Math.min(pathHalf, baseHalf);

    for (let i = 0; i + 3 < path.length; i += 2) {
      const ax = path[i];
      const az = path[i + 1];
      const bx = path[i + 2];
      const bz = path[i + 3];
      const dx = bx - ax;
      const dz = bz - az;
      const length = Math.hypot(dx, dz);
      if (length < 1e-3) continue;

      const nx = -dz / length;
      const nz = dx / length;

      /** 横断面中心高程（左右两角平均），用于判断路面是否需要继续细分 */
      const centerHeight = (t: number): number => {
        const east = ax + dx * t;
        const north = az + dz * t;
        return (
          (heightAt(east + nx * sampleHalf, -(north + nz * sampleHalf)) +
            heightAt(east - nx * sampleHalf, -(north - nz * sampleHalf))) /
          2
        );
      };

      /** 在 t0 / t1 处采样一整段横断面并登记 */
      const pushSegment = (t0: number, t1: number): void => {
        const sax = ax + dx * t0;
        const saz = az + dz * t0;
        const sbx = ax + dx * t1;
        const sbz = az + dz * t1;
        const hA = heightAt(sax + nx * sampleHalf, -(saz + nz * sampleHalf));
        const hA2 = heightAt(sax - nx * sampleHalf, -(saz - nz * sampleHalf));
        const hB = heightAt(sbx + nx * sampleHalf, -(sbz + nz * sampleHalf));
        const hB2 = heightAt(sbx - nx * sampleHalf, -(sbz - nz * sampleHalf));
        const centerA = (hA + hA2) / 2;
        const centerB = (hB + hB2) / 2;
        segments.push({
          ax: sax,
          az: saz,
          bx: sbx,
          bz: sbz,
          nx,
          nz,
          centerA,
          centerB,
          slopeA: (hA - hA2) / 2,
          slopeB: (hB - hB2) / 2,
          halfWidth: pathHalf,
        });
      };

      /**
       * 自适应细分：地形起伏平缓的路段保持一整段（不增加三角形），
       * 只有中点相对两端明显起伏时才二分，直到误差 < 0.35m 或达到深度上限。
       */
      const subdivide = (t0: number, t1: number, h0: number, h1: number, depth: number): void => {
        if (depth < maxDepth) {
          const tm = (t0 + t1) / 2;
          const hm = centerHeight(tm);
          if (Math.abs(hm - (h0 + h1) / 2) > tolerance) {
            subdivide(t0, tm, h0, hm, depth + 1);
            subdivide(tm, t1, hm, h1, depth + 1);
            return;
          }
        }
        pushSegment(t0, t1);
      };

      subdivide(0, 1, centerHeight(0), centerHeight(1), 0);
    }
  });

  for (const pass of passes) {
    const passHalf = pass.width / 2;
    const passInnerHalf =
      pass.innerWidth !== undefined ? Math.min(passHalf, Math.max(0, pass.innerWidth / 2)) : 0;
    const baseFraction = baseHalf > 1e-6 ? Math.min(1, passHalf / baseHalf) : 0;
    const baseInnerFraction = baseHalf > 1e-6 ? passInnerHalf / baseHalf : 0;

    for (const segment of segments) {
      const {
        ax,
        az,
        bx,
        bz,
        nx,
        nz,
        centerA,
        centerB,
        slopeA,
        slopeB,
        halfWidth,
      } = segment;
      // 按道路等级缩放整条横断面（描边 / 内空 / 核心同步缩放）
      const widthScale = baseHalf > 1e-6 ? Math.min(1, halfWidth / baseHalf) : 1;
      const fraction = baseFraction * widthScale;
      const half = passHalf * widthScale;
      const innerHalf = passInnerHalf * widthScale;
      const innerFraction = baseInnerFraction * widthScale;

      /** 以横断面中心为基准，按侧向偏移 + 宽度比例生成一个四边形 */
      const pushQuad = (
        outerOffset: number,
        innerOffset: number,
        outerFraction: number,
        innerFractionOfQuad: number,
      ): void => {
        const baseVertex = positions.length / 3;
        const corners: readonly [number, number, number][] = [
          // a 外 / a 内 / b 外 / b 内
          [ax + nx * outerOffset, az + nz * outerOffset, centerA + slopeA * outerFraction],
          [ax + nx * innerOffset, az + nz * innerOffset, centerA + slopeA * innerFractionOfQuad],
          [bx + nx * outerOffset, bz + nz * outerOffset, centerB + slopeB * outerFraction],
          [bx + nx * innerOffset, bz + nz * innerOffset, centerB + slopeB * innerFractionOfQuad],
        ];
        for (const [east, north, height] of corners) {
          positions.push(east, height + pass.yOffset, -north);
          colors.push(pass.color[0], pass.color[1], pass.color[2]);
        }
        indices.push(
          baseVertex,
          baseVertex + 1,
          baseVertex + 2,
          baseVertex + 2,
          baseVertex + 1,
          baseVertex + 3,
        );
      };

      if (innerHalf > 0) {
        // 空心描边：左右两条，核心下方不再压着奶油色
        pushQuad(half, innerHalf, fraction, innerFraction);
        pushQuad(-innerHalf, -half, -innerFraction, -fraction);
      } else {
        pushQuad(half, -half, fraction, -fraction);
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
