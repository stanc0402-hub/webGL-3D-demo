/**
 * 把折线段裁剪到 ±half 的方形范围内（Liang–Barsky）。
 *
 * 水系数据（湘江、咸嘉湖等）会超出 4km 方框，展示模式全览时若不裁剪，
 * 深色岸线会飘到沙盘外面。这里只在渲染侧裁剪，不改数据。
 */

export interface ClippedSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

export function clipSegmentToBox(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  half: number,
): ClippedSegment | null {
  const dx = bx - ax;
  const dz = bz - az;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dz, dz];
  const q = [ax + half, half - ax, az + half, half - az];

  for (let i = 0; i < 4; i += 1) {
    if (p[i] === 0) {
      // 平行于边界：整段在界外则丢弃
      if (q[i] < 0) return null;
      continue;
    }
    const r = q[i] / p[i];
    if (p[i] < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }

  if (t0 > t1) return null;
  return {
    ax: ax + dx * t0,
    az: az + dz * t0,
    bx: ax + dx * t1,
    bz: az + dz * t1,
  };
}
