/**
 * 视觉层统一色板与参数（M0 visual）。
 *
 * 原则：
 * - 底色低饱和，红色只出现在拱桥、POI 红环这类强调处；
 * - 窗格参数集中在这里，shader 里不再写死任何数值；
 * - 水面固定一个高程，避免逐顶点贴合地形带来的穿模与闪烁。
 */

export const PALETTE = {
  /** 背景（与 CSS 渐变保持一致） */
  background: 0xf2f1ee,
  backgroundCss: '#f2f1ee',
  /** 建筑米白主调 4 个批次（略有色差，避免死板） */
  building: [0xf1e9da, 0xe9e0cf, 0xf4ede1, 0xe3dac8] as const,
  /** 地标单独材质 */
  buildingLandmark: 0xefe2ca,
  /** 青蓝玻璃（只作点缀） */
  glass: 0x5b819b,
  /** 亮灯窗（暖白） */
  windowLit: 0xffe6b8,
  /** 水面 */
  water: 0x3f86bd,
  waterDeep: 0x2b6a9c,
  foam: 0xeef3f5,
  /** 地形三档低饱和绿 */
  terrainLow: 0x7c8a66,
  terrainMid: 0x74845d,
  terrainHigh: 0x93a07c,
  /** 公园 / 道路 */
  park: 0x6f8a5e,
  road: 0x9aa0a6,
  roadBridge: 0xc0503f,
  waterLine: 0x4d86a8,
  /** POI 红环 */
  poi: 0xd0473d,
  /** 圆角厚板侧壁地质层 */
  rockA: 0xb3a691,
  rockB: 0x998c76,
  wallTop: 0x8b9a76,
} as const;

/** 水面固定高程（米）：高于三块水面多边形的最低点，低于绝大多数岸线 */
export const WATER_LEVEL_M = 58.6;

/**
 * 建筑立面窗格参数。
 * 单位统一为米，只有这里是唯一真源；shader 通过 uniform 读取。
 */
export const FACADE = {
  /** 标准层高 */
  floorHeight: 3.4,
  /** 地标层高（更高大） */
  floorHeightLandmark: 4.6,
  /** 窗洞宽 */
  windowWidth: 2.0,
  /** 窗间墙宽（横向周期 = 窗宽 + 窗间墙） */
  pierWidth: 2.2,
  /** 窗高 / 层高 */
  windowHeightRatio: 0.5,
  /** 窗洞左右内缩占格宽比例（0.18 → 窗占 0.64 格宽） */
  windowMargin: 0.18,
  /** 亮灯比例 */
  litRatio: 0.2,
  litRatioLandmark: 0.34,
  /** 远景淡出起止距离（米），超出后窗格完全变成纯色 */
  fadeStartMeters: 700,
  fadeEndMeters: 1700,
  /** 摩尔纹抑制：像素足迹（窗格单位）超过该值开始淡出，完全淡出阈值 */
  footprintStart: 0.28,
  footprintEnd: 0.62,
  /** low 档单层暗窗带的起止（层内归一化高度） */
  lowBandStart: 0.22,
  lowBandEnd: 0.6,
} as const;

/** 地形色阶分位（相对 min/max 高程） */
export const TERRAIN_BANDS = { midFraction: 0.42, highFraction: 0.72 } as const;

/** 圆角厚板参数 */
export const DIORAMA = {
  /** 地形半宽（4×4km） */
  halfExtent: 2000,
  /** 厚板外沿半宽（比地形外扩 250m，形成可读的板沿） */
  outerHalfExtent: 2250,
  /** 圆角半径 */
  cornerRadius: 260,
  /** 板沿比地形边界低多少米（形成一圈缓坡台面） */
  apronDrop: 1.5,
  /** 侧壁底部高程（厚板总厚约 220m，保证在俯视轮廓上能读到侧壁） */
  baseY: -170,
  /** 地质层条纹间距（米） */
  strataSpacing: 11,
  /** 顶面与侧壁颜色过渡高度（米） */
  topBlendMeters: 6,
} as const;
