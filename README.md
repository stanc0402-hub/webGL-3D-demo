# webGL-3D-demo · M0 最小可运行脚手架

Three.js 原生（不使用 react-three-fiber）的城市三维演示底座：最小 3D 场景、ENU 坐标、资产二进制 schema、性能基线、Playwright 冒烟。

## 1. 仓库原本状态

接手时仓库只有一个 `Initial commit` 和一个 2 行 `README.md`：**没有构建工具、没有依赖、没有源码**。因此本轮按空仓库处理，用 Vite + TypeScript + three 从零搭建，依赖全部精确锁版本（`package.json` 无 `^`，`package-lock.json` 一并提交）。

| 依赖 | 版本 |
| --- | --- |
| three | 0.187.0 |
| vite | 8.4.3 |
| typescript | 5.9.3 |
| vitest | 5.1.2 |
| @playwright/test | 1.66.0 |

## 2. 常用命令

```bash
npm install         # 安装依赖（按 lockfile 锁定版本）
npm run dev         # 开发服务器 http://127.0.0.1:5173
npm run build       # tsc --noEmit + vite build → dist/
npm run preview     # 预览构建产物 http://127.0.0.1:4173
npm run typecheck   # 只做类型检查
npm test            # 单元测试（vitest）
npm run smoke       # Playwright 冒烟（自动拉起 dev server）
```

## 3. 目录结构

```
.
├── index.html                  页面骨架：canvas + HUD + 档位按钮
├── src/
│   ├── main.ts                 入口
│   ├── app.ts                  渲染循环、档位切换、性能基线装配、window.__PERF_API__
│   ├── styles.css
│   ├── scene/createScene.ts    相机 / OrbitControls / 半球光+方向光 / PCFSoft 阴影 / 500m 网格 / 实例化建筑
│   ├── quality/quality.ts      三档 tier 定义与读取入口
│   ├── quality/quality.test.ts
│   ├── geo/enu.ts              WGS84 ↔ ECEF ↔ ENU 正反算
│   ├── geo/enu.test.ts
│   ├── assets/schema.ts        二进制 schema（建筑 32B 定长、DEM 头 + 网格）
│   ├── assets/readers.ts       DataView 解析与校验
│   ├── assets/mock.ts          假数据生成（走同一 reader）
│   ├── assets/readers.test.ts
│   ├── perf/perfMonitor.ts     60s 滚动窗口：P95 / >100ms 卡顿 / draw call / 三角形 / 首屏可交互
│   ├── perf/api.ts             window.__PERF_API__ 类型定义
│   └── ui/hud.ts               HUD 渲染 + 档位按钮
├── tests/smoke.spec.ts         Playwright 冒烟
├── playwright.config.ts
├── vite.config.ts
└── tsconfig.json
```

## 4. 场景内容（M0 范围）

- `OrbitControls`：阻尼开启，限制俯仰角不低于地平线、距离 25–1400m。
- 光照：`HemisphereLight` 环境色 + 单个 `DirectionalLight` 投影，`PCFSoftShadowMap`。
- 阴影：**单张阴影贴图**，正交相机 ±500m（覆盖半径 500m）。
- 地面占位：1000m × 1000m 网格（10m 一格）+ 接收阴影的底板平面。
- 建筑：解析后的记录写入**单个 `InstancedMesh`**（1 次 draw call），盒体占位，4 色材质桶。
- 窗口 resize：`ResizeObserver` 驱动 renderer / camera 更新，DPR 变化同步重建尺寸。
- 本轮不做：水面反射、后处理、DOM 标签（后续单独实现）、移动端适配；桌面三端为目标。

## 5. 质量档位

| tier | DPR 上限 | 阴影贴图 | 阴影 | 标签上限 | DEM 分辨率 | 建筑实例上限 |
| --- | --- | --- | --- | --- | --- | --- |
| high | 2 | 2048² | PCFSoft | 120 | 33×33 | 800 |
| mid | 1.5 | 1024² | PCFSoft | 48 | 33×33 | 480 |
| low | 1 | 512² | 关闭 | 12 | 17×17 | 240 |

- DPR 硬上限 2（`MAX_DEVICE_PIXEL_RATIO`），实际取 `min(devicePixelRatio, 档位上限, 2)`。
- 读取入口优先级：URL `?quality=high|mid|low` > `localStorage["webgl-3d-demo:quality"]` > 设备探测（`hardwareConcurrency` / `deviceMemory`）。
- 切换即时生效（不刷新）：重建 DPR、阴影贴图尺寸、实例上限、DEM 档位选择。
- 三种触发方式：HUD 按钮、URL 参数、脚本 `window.__PERF_API__.setQuality('low')`。

## 6. 坐标系统

默认原点 **27.8213698N / 113.1284767E**，可在 `src/geo/enu.ts` 用 `createEnuFrame({ lat, lon, height })` 换任意原点。

- 正算 `LocalEnuFrame.toEnu({lat, lon, height})` → `{ east, north, up }`（米）。
- 反算 `LocalEnuFrame.toGeo({east, north, up})` → 经纬度 + 椭球高。
- 场景坐标 `toScene()` / `fromScene()`：x = 东，y = 天，z = 南（北为 -Z），与 three.js 右手系一致。
- 计算路径：WGS84 大地坐标 → ECEF → 以原点旋转平移；ECEF 反解用迭代法。
- **禁止把 EPSG:3857 的 x/y 直接当米用**：该投影在纬度 27.8° 的出图比例约 1.127，1000m 实测会偏 113m，且误差随纬度变化。单测里专门有一条用例守住这个底线。
- 精度：`enu.test.ts` 覆盖城市范围（±0.05°）与 ±0.5° 范围各数十个随机点，**往返误差 < 1cm**（实测约 1e-6 m 量级，测试断言 0.01m）。

## 7. 资产 schema

全部小端序（little-endian），长度单位米、角度单位弧度。

### 建筑：定长 32 字节 / 条

| 偏移 | 字节 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- | --- |
| 0 | 4 | f32 | x | ENU 东向偏移 |
| 4 | 4 | f32 | z | -ENU 北向偏移（场景 z 轴朝南） |
| 8 | 4 | f32 | w | 东西向宽度 |
| 12 | 4 | f32 | d | 南北向进深 |
| 16 | 4 | f32 | h | 建筑高度（从地面起算） |
| 20 | 4 | f32 | rotation | 绕 +Y 偏航角 |
| 24 | 2 | u16 | materialId | 材质/配色索引 |
| 26 | 2 | u16 | flags | bit0 投阴影 / bit1 收阴影 / bit2 地标 / bit3 地下 |
| 28 | 4 | u32 | reserved | 预留，写 0 |

`flags.bit3`（地下）目前直接跳过不渲染；实例化网格的投影开关是整体属性，单栋 flags 暂只能影响是否参与渲染。

### DEM：32 字节头 + gridSize² 个 f32

| 偏移 | 字节 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- | --- |
| 0 | 4 | u32 | magic | `'DEM1'` = 0x44454d31 |
| 4 | 2 | u16 | version | 当前 1 |
| 6 | 2 | u16 | gridSize | 33（近档）/ 17（远档） |
| 8 | 4 | f32 | originEast | 首采样点 ENU 东向 |
| 12 | 4 | f32 | originNorth | 首采样点 ENU 北向 |
| 16 | 4 | f32 | spacing | 采样间距（近档 30m / 远档 60m） |
| 20 | 2 | u16 | level | 0 = 近档，1 = 远档 |
| 22 | 2 | u16 | flags | 预留 |
| 24 | 4 | u32 | sampleCount | gridSize² |
| 28 | 4 | u32 | reserved | 预留 |

高程按行主序存放：行从北到南、列从西到东；两档都覆盖 ±480m 同一区域，便于切换对齐。

读取入口：`parseBuildings(buffer)`、`parseDemTile(buffer)`，都做长度/魔数/版本/gridSize/sampleCount/NaN 校验，出错直接抛异常而不是静默错位。

M0 用 `createMockBuildings()` / `createMockDem()` 生成 ArrayBuffer，再走**同一套 reader**，链路已通；真实数据接入时只替换数据来源，解析与渲染代码不动。

## 8. 性能基线

60 秒滚动窗口，统计口径：

- 帧时间 P50 / P95 / Max
- 单帧 > 100ms 的卡顿帧数
- draw call、三角形数（`renderer.info.render`）
- 首屏可交互时间（首帧渲染完成的 `performance.now()`）

三个出口：

1. **HUD**：左上角面板，每 400ms 刷新；
2. **console**：窗口采满时 `console.info('[perf] 60s baseline window filled', snapshot)`；
3. **脚本**：`window.__PERF_API__.getReport()` 返回 `PerfSnapshot`（帧统计 + tier + dpr + shadowMapSize + labelMax + renderedBuildings + assets + ready），另有 `reset()` / `setQuality()` / `getQualityProfile()`。

冒烟运行会把快照写到 `test-results/perf-report.json`，截图在 `test-results/smoke-scene.png`。

> 注意：当前沙箱无 GPU，Chromium 走 SwiftShader 软件光栅（`WEBGL_debug_renderer_info` 显示 SwiftShader），帧时间是软件渲染指标，不代表目标机表现。真实 GPU 上 480 个实例盒体只有 4 个 draw call、约 1.2 万三角形，属于很轻的负载。

## 9. 冒烟测试

```bash
npm run smoke
```

流程：`?quality=high` 打开页面 → 等 `__PERF_API__.ready` → 画布中心画圈拖拽 10 秒 → 切到 `mid` 档 → 等待 2 秒 → 断言无 `console.error` / `pageerror`、帧统计有效、阴影贴图降到 1024、实例数不超过 480、两档 DEM 均已解析 → 输出帧时间统计并落盘 JSON + 截图。

`playwright.config.ts` 会优先使用真实 Chrome 二进制（`/opt/google/chrome/chrome` 等），可用 `CHROMIUM_PATH` 覆盖；找不到时回退 Playwright 自带浏览器。无 GPU 环境默认加 `--use-angle=swiftshader` 保证 WebGL2 可用。

## 10. 下一步：接真实数据要补什么

1. **数据源**：`src/assets/mock.ts` 的 `loadMockAssets()` 换成 `fetch('/data/buildings.bin')` / DEM 分块请求，补缓存、失败重试、资产版本号（schema 版本不一致直接拒绝）。
2. **建筑几何**：现在是盒体占位 + 4 色；需要真实轮廓（挤出/GLTF）、贴图、按材质合并批次，并补 LOD 与视锥剔除。
3. **DEM 渲染**：现在只解析、未建网格；需要 `heightAt(east, north)` 双线性插值、近远档切换与接缝处理、建筑基座贴地。
4. **标签**：DOM 覆盖层，按 `profile.labelMax` 截断，用 `enu.toScene()` + 投影矩阵算屏幕坐标并做遮挡剔除。
5. **阴影**：单张 500m 贴图已定；接入真实高差后需要重调 `bias` / `normalBias`，并确认远处建筑是否需要第二级阴影。
6. **性能**：真实数据量级下需要分块流式加载 + 实例批次合并；验收基线建议 P95 帧时间 < 16.7ms、draw call < 50（目前 HUD 已能直接读）。
