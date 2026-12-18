import roadWidths from '../../road-widths.json';

/**
 * 道路等级 → 路面总宽（米）。
 *
 * 构建期（scripts/fix-road-overlaps.mjs）与运行期展示模式道路带共用
 * `road-widths.json`，保证「建筑/公园是否压路」的判定与画面上的路宽一致。
 */
export const ROAD_WIDTH_DEFAULT: number = roadWidths.default;

const WIDTH_BY_CLASS: Readonly<Record<string, number>> = roadWidths.widths;

export function roadWidthForClass(roadClass: string | null | undefined): number {
  if (!roadClass) return ROAD_WIDTH_DEFAULT;
  return WIDTH_BY_CLASS[roadClass] ?? ROAD_WIDTH_DEFAULT;
}

/** 路面半宽（米），与道路中心线配合用于避让判定 */
export function roadHalfWidthForClass(roadClass: string | null | undefined): number {
  return roadWidthForClass(roadClass) / 2;
}
