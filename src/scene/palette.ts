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
  background: 0xeef2f1,
  backgroundCss: '#eef2f1',
  /** 建筑米白主调（按原型 × 冷暖分成 8 个批次，见 BUILDING_STYLES） */
  building: [0xf3ead9, 0xece3d0, 0xf0e6d3, 0xe6ddcb, 0xe7e3d8, 0xdcd8cc, 0xf4ede1, 0xe9e0cd] as const,
  /** 屋顶（柔和的灰米色，避免整块和立面同色） */
  roof: 0xd6d1c6,
  /** 地标单独材质 */
  buildingLandmark: 0xefe2ca,
  /** 青蓝玻璃（只作点缀） */
  glass: 0x5b819b,
  /** 亮灯窗（暖白） */
  windowLit: 0xffe6b8,
  /** 水面 */
  water: 0x4c9bc8,
  waterDeep: 0x3179ad,
  foam: 0xeef3f5,
  /** 地形三档绿：取参照图草地采样值（#b1cb74 / #b8d078 / #c0d889 一带） */
  terrainLow: 0xb4cf78,
  terrainMid: 0xc2d985,
  terrainHigh: 0xd2e2a0,
  /** 公园稍暖一档，和地形区分但不抢眼 */
  park: 0xb7d079,
  /** 道路 / 桥 */
  road: 0x9aa0a6,
  roadBridge: 0xc0503f,
  waterLine: 0x4f8fb4,
  /** POI 红环 */
  poi: 0xd0473d,
  /** 圆角厚板侧壁地质层：草皮 / 棕色土层 / 深色岩层 */
  strataGrass: 0x94bf62,
  strataSoil: 0xae7b4c,
  strataSoilDeep: 0x8c5f3c,
  strataRock: 0x7b6756,
  strataRockDeep: 0x55463b,
  wallTop: 0x8b9a76,
} as const;

/**
 * 展示模式（悬浮插画沙盘）专用色板与光照参数。
 *
 * 目标是把 4km 真实沙盘做成参考图那种手绘插画气质：
 * 地形亮绿、道路暖橙带奶油描边、水系浅蓝深岸线、建筑米白低对比，
 * 背景奶油色、弱化方向光阴影，只保留柔和环境光。
 */
export const DISPLAY = {
  /** 页面背景（CSS 同步；canvas 透明，直接透出 body 底色） */
  backgroundCss: '#f7f0e1',
  background: 0xf7f0e1,
  /** 手绘绿：比标准模式更亮、更暖 */
  terrainLow: 0xa9cf6b,
  terrainMid: 0xbdd97b,
  terrainHigh: 0xd3e59a,
  /** 公园比地形再深一点，保证能读出来 */
  park: 0x9ec864,
  /** 水系：浅蓝水体 + 深色岸线 */
  water: 0x93cde8,
  waterDeep: 0x5ea9d3,
  foam: 0x2f6f92,
  /** 道路：暖橙核心 + 奶油描边（两层合并成 1 个 draw call） */
  roadCasing: 0xfff4de,
  roadCore: 0xe59a59,
  /** 道路标线：偏暖的米白 / 低饱和黄，避免纯白在插画里发亮 */
  roadMarkingWhite: 0xf7edd8,
  roadMarkingYellow: 0xe6b23f,
  roadBridge: 0xc75f47,
  waterLine: 0x3c7f9e,
  /** 光照：压低方向光、抬高环境光，避免硬投影破坏插画感 */
  sunIntensity: 0.62,
  hemiIntensity: 2.05,
  hemiSky: 0xfff7e8,
  hemiGround: 0xe9dcc2,
  /** 板下接触阴影颜色（canvas 径向渐变） */
  contactShadow: 'rgba(92, 74, 52, 0.5)',
  /** 云朵：柔软白、略暖 */
  cloud: 0xfffdf8,
  /**
   * 烘焙 AO 强度（仅展示模式）：0 = 完全关闭，1 = 按烘焙值全额压暗。
   * 标准模式恒为 0，既有观感不变。
   */
  aoStrength: 0.8,
} as const;

/** 水面固定高程（米）：高于三块水面多边形的最低点，低于绝大多数岸线 */
export const WATER_LEVEL_M = 58.6;

/**
 * 公园景观细化（M7）配色。
 *
 * 公园不再是单色平铺：底层草地 / 主草坪 / 深浅斑块 / 园路 / 入口铺装 / 驳岸
 * 各有一档颜色，全部写进合并网格的顶点色，draw call 不增加。
 * standard 用于常规视图，display 用于 `?view=display` 插画沙盘。
 */
export const PARK_DETAIL = {
  standard: {
    lawnEdge: 0xa1bf63,
    lawn: 0xbad383,
    patchLight: 0xd1e398,
    patchDark: 0x90ab58,
    path: 0xc09a5f,
    pathEdge: 0x94794b,
    plaza: 0xe7dcc4,
    plazaEdge: 0xc4b698,
    revetment: 0xc5bda9,
    revetmentWet: 0x8f8a7e,
    /** M10 驳岸压顶（顶部收边）与石缝暗色 */
    revetmentCoping: 0xdcd4c0,
    revetmentJoint: 0xa79e8c,
    /** 栏杆：扶手 / 立柱 */
    railing: 0x7d6a58,
    railingPost: 0x64523f,
    walkway: 0xe8cd97,
    walkwayEdge: 0xa9865a,
    platform: 0xcbb894,
    platformEdge: 0x8f7f61,
    reed: 0xa9b06a,
    reedDark: 0x7d8a4c,
    trunk: 0x6b563f,
    leaves: [0x668f42, 0x557f3b, 0x7da253, 0x6f9a4a] as const,
    shrub: 0x5c8a3e,
  },
  display: {
    lawnEdge: 0x87b054,
    lawn: 0xa7cd72,
    patchLight: 0xc4e393,
    patchDark: 0x86b354,
    path: 0xf0c477,
    pathEdge: 0xb8894f,
    plaza: 0xfdf1d8,
    plazaEdge: 0xe0cdac,
    revetment: 0xd7cfb8,
    revetmentWet: 0x9d9688,
    revetmentCoping: 0xefe7d2,
    revetmentJoint: 0xb4ab97,
    railing: 0x8a7059,
    railingPost: 0x705741,
    walkway: 0xf6d79b,
    walkwayEdge: 0xb08a55,
    platform: 0xe4d0a6,
    platformEdge: 0xa68f6d,
    reed: 0xc2c97a,
    reedDark: 0x93a05a,
    trunk: 0x7a6044,
    leaves: [0x79a94e, 0x629345, 0x8fb965, 0x86ad57] as const,
    shrub: 0x6b9a45,
  },
} as const;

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
  /** 侧壁底部高程（展示模式要求板深 -180～-220m） */
  baseY: -200,
  /** 地质层条纹间距（米） */
  strataSpacing: 11,
  /** 顶面与侧壁颜色过渡高度（米） */
  topBlendMeters: 6,
} as const;

/**
 * 光照现状（诊断用，改色后再看这里的值）。
 * 半球光负责提亮背光面与地面反弹，方向光只负责形体和阴影。
 */
export const LIGHTING = {
  hemiSky: 0xe8eff8,
  hemiGround: 0xded7c6,
  /** 半球光强度：从 0.9 提到 1.35，抬升背光面，避免整片发灰发暗 */
  hemiIntensity: 1.5,
  sunColor: 0xfff4e2,
  /** 方向光强度：从 2.1 降到 1.8，压一点明暗反差 */
  sunIntensity: 1.8,
} as const;

export type BuildingArchetype = 'slab' | 'tower' | 'industrial' | 'block';

/** 一档立面风格 = 一个材质批次（材质上限 8，正好 4 原型 × 2 冷暖） */
export interface BuildingStyle {
  id: string;
  archetype: BuildingArchetype;
  color: number;
  /** 层高（米） */
  floorHeight: number;
  windowWidth: number;
  pierWidth: number;
  windowHeightRatio: number;
  windowMargin: number;
  litRatio: number;
  /** 裙房层数（0 = 无裙房） */
  podiumFloors: number;
  /** 裙房窗洞内缩（更小 = 更宽的店面玻璃） */
  podiumMargin: number;
  /** 裙房窗高比 */
  podiumHeightRatio: number;
  /** 楼层线强度 0..1 */
  floorLine: number;
  /** 逐窗明暗层次强度 0..1 */
  windowVariation: number;
  /** 玻璃基色（冷暖微差） */
  glass: number;
}

/**
 * 6 个建筑批次：板楼 / 塔楼 / 厂房 × 冷暖两档（矩阵上限 8，留 2 个余量给后续风格）。
 * 目的不是换皮，而是让近景的层高、窗宽、裙房、亮灯比例有真实差异；
 * 街区类归入板楼批次，避免为了色差再拆批次把 draw call 顶到 30。
 */
export const BUILDING_STYLES: readonly BuildingStyle[] = [
  {
    id: 'slab-warm', archetype: 'slab', color: 0xf3ead9,
    floorHeight: 3.3, windowWidth: 2.1, pierWidth: 2.0, windowHeightRatio: 0.46, windowMargin: 0.2,
    litRatio: 0.18, podiumFloors: 2, podiumMargin: 0.06, podiumHeightRatio: 0.74,
    floorLine: 0.34, windowVariation: 0.5, glass: 0x5f7f96,
  },
  {
    id: 'slab-cool', archetype: 'slab', color: 0xece3d0,
    floorHeight: 3.3, windowWidth: 2.0, pierWidth: 2.1, windowHeightRatio: 0.44, windowMargin: 0.22,
    litRatio: 0.14, podiumFloors: 2, podiumMargin: 0.1, podiumHeightRatio: 0.7,
    floorLine: 0.3, windowVariation: 0.44, glass: 0x557a92,
  },
  {
    id: 'tower-warm', archetype: 'tower', color: 0xf0e6d3,
    floorHeight: 3.9, windowWidth: 1.7, pierWidth: 1.5, windowHeightRatio: 0.52, windowMargin: 0.22,
    litRatio: 0.26, podiumFloors: 3, podiumMargin: 0.08, podiumHeightRatio: 0.78,
    floorLine: 0.2, windowVariation: 0.72, glass: 0x4f7893,
  },
  {
    id: 'tower-cool', archetype: 'tower', color: 0xe6ddcb,
    floorHeight: 3.9, windowWidth: 1.6, pierWidth: 1.4, windowHeightRatio: 0.54, windowMargin: 0.24,
    litRatio: 0.3, podiumFloors: 3, podiumMargin: 0.06, podiumHeightRatio: 0.8,
    floorLine: 0.16, windowVariation: 0.8, glass: 0x4a7390,
  },
  {
    id: 'industrial-warm', archetype: 'industrial', color: 0xe7e3d8,
    floorHeight: 6.2, windowWidth: 3.2, pierWidth: 1.3, windowHeightRatio: 0.55, windowMargin: 0.14,
    litRatio: 0.08, podiumFloors: 0, podiumMargin: 0.1, podiumHeightRatio: 0.62,
    floorLine: 0.28, windowVariation: 0.22, glass: 0x6d8798,
  },
  {
    id: 'industrial-cool', archetype: 'industrial', color: 0xdcd8cc,
    floorHeight: 5.8, windowWidth: 2.9, pierWidth: 1.5, windowHeightRatio: 0.52, windowMargin: 0.16,
    litRatio: 0.06, podiumFloors: 0, podiumMargin: 0.12, podiumHeightRatio: 0.6,
    floorLine: 0.24, windowVariation: 0.18, glass: 0x66818f,
  },
] as const;

/** 裙房基座压暗系数 / 楼层线宽度（格内归一化） */
export const FACADE_EXTRAS = {
  /** 裙房基座压暗系数（0.5 = 墙面亮度减半） */
  podiumDarken: 0.52,
  podiumLineWidth: 0.03,
  /** 楼层线宽度（格内归一化，约 3.3m 层高的 15cm） */
  floorLineWidth: 0.05,
  /** 逐窗明暗的下限与幅度：拉大层次，近景能看出来 */
  windowDarkest: 0.78,
  windowBrightest: 1.3,
} as const;

/** 地形坡度明暗：从 0.78 提到 0.92，弱化坡面压暗 */
export const TERRAIN_SHADING = { slopeFloor: 0.94 } as const;

/* ------------------------------------------------------------------ *
 * 建筑材质层（M4）：三类立面 + 三类屋顶
 * ------------------------------------------------------------------ */

/**
 * 立面材质三类：
 * - glass 玻璃幕墙：密竖梃、窗洞高、冷色玻璃、边缘菲涅尔；
 * - stone 石材 / 涂料：窗洞规整、墙面暖而哑，弱竖向分缝；
 * - brick 砖混：小窗洞、砖红色墙、明显横向砖缝。
 *
 * 参数全部在这里集中，`facadeMaterial.ts` 只负责按建筑上的 aFacadeType 取值。
 * 顺序即 shader 里的材质编号（0/1/2），改动顺序会改变已烘焙的分配结果。
 */
export const FACADE_TYPE_IDS = ['glass', 'stone', 'brick'] as const;
export type FacadeType = (typeof FACADE_TYPE_IDS)[number];

export interface FacadeTypeSpec {
  id: FacadeType;
  /** 墙面基色乘子（乘在批次米白底上，线性空间；1 = 保持原色） */
  wallTint: readonly [number, number, number];
  /** 窗玻璃基色 */
  glass: number;
  /** 窗洞宽 / 窗间墙宽（米） */
  windowWidth: number;
  pierWidth: number;
  /** 窗高占层高比例 */
  windowHeightRatio: number;
  /** 窗洞左右内缩占格宽比例 */
  windowMargin: number;
  /** 墙面粗糙度 / 金属度（写入 standard 材质的 roughness / metalness） */
  roughness: number;
  metalness: number;
  /** 边缘菲涅尔强度（0 = 无；玻璃幕墙最强） */
  fresnel: number;
  /** 竖梃暗线强度（格内边缘） */
  mullion: number;
  /** 横向砖缝 / 石材缝强度与间距（米） */
  course: number;
  courseSpacing: number;
}

export const FACADE_TYPES: readonly FacadeTypeSpec[] = [
  {
    id: 'glass',
    // 深冷色竖梃 / 窗间墙，让亮玻璃与竖梃拉开对比
    wallTint: [0.32, 0.44, 0.62],
    glass: 0xb3d2e4,
    // 1.05 + 0.55 = 1.6m 一个竖梃，比石材 / 砖混密一档
    windowWidth: 1.05,
    pierWidth: 0.55,
    windowHeightRatio: 0.78,
    windowMargin: 0.04,
    roughness: 0.22,
    metalness: 0.16,
    fresnel: 1,
    mullion: 0.4,
    course: 0,
    courseSpacing: 1,
  },
  {
    id: 'stone',
    wallTint: [1, 0.975, 0.94],
    glass: 0x60798a,
    windowWidth: 1.8,
    pierWidth: 1.9,
    windowHeightRatio: 0.42,
    windowMargin: 0.24,
    roughness: 0.9,
    metalness: 0.01,
    fresnel: 0.08,
    mullion: 0.06,
    // 石材分缝：1.1m 一道很轻的水平线
    course: 0.05,
    courseSpacing: 1.1,
  },
  {
    id: 'brick',
    wallTint: [0.52, 0.2, 0.15],
    glass: 0x4e6673,
    windowWidth: 1.5,
    pierWidth: 2.3,
    windowHeightRatio: 0.34,
    windowMargin: 0.3,
    roughness: 0.96,
    metalness: 0,
    fresnel: 0.05,
    mullion: 0.05,
    // 0.5m 一道砖缝，近景才看得见，远景随像素足迹淡出
    course: 0.2,
    courseSpacing: 0.5,
  },
] as const;

/** 屋顶材质：混凝土 / 屋面绿化 / 金属屋面（至少两类，绿化只给低层少量分配） */
export const ROOF_TYPE_IDS = ['concrete', 'green', 'metal'] as const;
export type RoofType = (typeof ROOF_TYPE_IDS)[number];

export interface RoofTypeSpec {
  id: RoofType;
  color: number;
  roughness: number;
  /** 屋面色斑强度（绿化最大，混凝土很轻） */
  patch: number;
}

export const ROOF_TYPES: readonly RoofTypeSpec[] = [
  { id: 'concrete', color: 0xd6d1c6, roughness: 0.94, patch: 0.12 },
  { id: 'green', color: 0x8fae74, roughness: 0.98, patch: 0.36 },
  { id: 'metal', color: 0x97a3a8, roughness: 0.55, patch: 0.08 },
] as const;
