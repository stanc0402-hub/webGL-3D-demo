# webGL-3D-demo · M0 真实数据版

Three.js 原生（不使用 react-three-fiber）的城市三维演示：4km 真实地形 + 1800 栋建筑 + 公园/道路/水系图层，带 quality tier、ENU 坐标、性能基线与冒烟测试。

## 1. 仓库演进

- 接手时仓库只有一个 `Initial commit` 和一个 2 行 README：没有构建工具、没有依赖、没有源码。
- M0 第一阶段（main 上 `feat(m0)`）搭了 Vite + TypeScript + three 的最小脚手架、ENU 模块、资产 schema、性能面板与单测/冒烟。
- 当前分支 `m0/data` 把 mock 数据换成共享目录里的真实数据：构建脚本产出 `public/assets`，运行时 fetch 并渲染 4km 地形、建筑、公园、道路、水系。

| 依赖 | 版本 |
| --- | --- |
| three | 0.187.0 |
| vite | 8.4.3 |
| typescript | 5.9.3 |
| vitest | 5.1.2 |
| @playwright/test | 1.66.0 |

## 2. 常用命令

```bash
npm install            # 按 lockfile 装依赖
npm run dev            # 开发服务器 http://127.0.0.1:5173
npm run build          # tsc --noEmit + vite build → dist/
npm run preview        # 预览构建产物 http://127.0.0.1:4173
npm run typecheck
npm test               # 单元测试（vitest）
npm run smoke          # Playwright 冒烟（自动拉起 dev server）

# 从原始数据重建 public/assets（需要 --src 或 M0_DATA_DIR）
npm run assets:build -- --src /path/to/m0-4km
```

> 注意：`assets:build` 会整目录重建 `public/assets`，Vite dev server 会因此失去静态目录映射（`/assets/*` 返回 index.html）。重建资产后请**重启 dev server**。

## 3. 目录结构

```
.
├── index.html                     canvas + HUD
├── scripts/
│   ├── build-assets.mjs           GeoTIFF/GeoJSON → public/assets（可复现构建）
│   └── build-assets.test.mjs      构建确定性 / 切瓦片 / ENU 一致性测试
├── public/assets/                 运行时资产（由脚本生成，已提交）
│   ├── manifest.json              每个文件的字节数 + sha256 + 总量
│   ├── buildings.bin              1800 × 32B 定长记录
│   ├── dem/terrain_r{r}_c{c}_{near|far}.bin   8×8×2 = 128 块瓦片
│   ├── parks.json / roads.json / water.json   ENU 米制矢量图层
├── src/
│   ├── app.ts                     装配：加载资产、渲染循环、档位切换、性能基线
│   ├── scene/createScene.ts       相机/光照/阴影/地形/建筑合批/矢量图层
│   ├── assets/schema.ts           二进制与 manifest schema
│   ├── assets/readers.ts          建筑 32B + DEM2 uint16 解析
│   ├── assets/terrain.ts          瓦片拼合、双线性高程采样、三角网格生成
│   ├── assets/loadAssets.ts       manifest → 并发 fetch 全部资产
│   ├── geo/enu.ts                 WGS84 ↔ ECEF ↔ ENU 正反算
│   ├── quality/quality.ts         三档 tier 与读取入口
│   ├── perf/perfMonitor.ts        60s 窗口：P95 / >100ms / draw call / 三角形 / 首屏
│   ├── perf/api.ts                window.__PERF_API__
│   └── ui/hud.ts                  HUD 与档位按钮
├── tests/smoke.spec.ts            Playwright 冒烟
└── vite.config.ts / playwright.config.ts / tsconfig.json
```

## 4. 场景内容

- `OrbitControls`：阻尼、俯仰角限制、距离 60–3200m。
- 光照：`HemisphereLight` + 单个 `DirectionalLight`，`PCFSoftShadowMap`，**单张阴影贴图覆盖半径 500m**。
- 地形：8×8 块 500m 瓦片拼成 4km × 4km 网格（近档 33×33 → 129×129 节点，远档 17×17 → 65×65）。
- 建筑：1800 栋按「原型 × 冷暖」**合批成 6 个 `InstancedMesh`** + 1 个地标材质，底部按地形高程落地；每栋带 `aBaseY`（裙房从本栋地面起算）与实例色调微差。
- 图层：公园（合并多边形 1 个 draw call）、水面（1 个）、道路 + 拱桥 + 水岸线合并成 1 个顶点色线图层，全部按地形高程重铺。
- 阴影：单张 500m 阴影贴图按需重绘（阴影中心移动 ≥ 1 texel 或几何/档位变化才更新），静止时整帧复用。
- 不做：水面反射、后处理、DOM 标签、移动端适配。

## 5. 质量档位

| tier | DPR 上限 | 阴影贴图 | 阴影 | 标签上限 | DEM | 建筑实例上限 |
| --- | --- | --- | --- | --- | --- | --- |
| high | 2 | 2048² | PCFSoft | 120 | 33×33 | 1800 |
| mid | 1.5 | 1024² | PCFSoft | 48 | 33×33 | 1200 |
| low | 1 | 512² | 关闭 | 12 | 17×17 | 600 |

- 读取入口优先级：`?quality=high|mid|low` > `localStorage` > 设备探测。
- 切换即时生效：DPR、阴影贴图、建筑实例上限、DEM 档位（地形与所有图层按新地形高程重建）。
- 触发方式：HUD 按钮、URL 参数、`window.__PERF_API__.setQuality('low')`。

## 6. 坐标系统

默认原点 27.8213698N / 113.1284767E（即数据集的 4km 方框中心），可在 `src/geo/enu.ts` 用 `createEnuFrame()` 换原点。

- 正算 `toEnu()`、反算 `toGeo()`、场景坐标 `toScene()/fromScene()`：x = 东，y = 天，z = 南（北为 -Z）。
- **禁止把 EPSG:3857 的 x/y 当米**：27.8° 处比例误差约 1.13，1km 会偏 113m；单测有专门用例守住。
- DEM 侧用 UTM 49N → 经纬度（Snyder 反算）→ 同一 ENU 原点，因此不引入格网北/真北的 0.994° 收敛角误差。
- 往返精度：±0.5° 范围内随机点往返误差 < 1cm（实测 ~1e-6 m）。

## 7. 资产 schema（由 `scripts/build-assets.mjs` 产出）

所有二进制小端序，长度米、角度弧度。完整字段偏移见 `src/assets/schema.ts`。

**建筑 32B / 条**

| 偏移 | 类型 | 字段 | 说明 |
| --- | --- | --- | --- |
| 0 | f32 | x | ENU 东向 |
| 4 | f32 | z | -ENU 北向（场景 z 朝南） |
| 8 | f32 | w | 东西向宽度 |
| 12 | f32 | d | 南北向进深 |
| 16 | f32 | h | 高度 |
| 20 | f32 | rotation | 绕 +Y 偏航角（procedural 用；OSM 锚点为 0） |
| 24 | u16 | materialId | 0 core / 1 residential / 2 industrial / 3 其他 |
| 26 | u16 | flags | bit0 投阴影、bit1 收阴影、bit2 地标（h≥80）、bit3 地下、**bit4 来自 OSM** |
| 28 | u32 | reserved | 0 |

**DEM 瓦片（DEM2）**：32B 头 + gridSize² 个 **uint16（0.1m 量化）**

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | u32 | magic `'DEM2'` |
| 4 | u16 | version = 2 |
| 6 | u16 | gridSize（33 / 17） |
| 8 | f32 | originEast（西北角） |
| 12 | f32 | originNorth（西北角） |
| 16 | f32 | spacing（近档 15.625m / 远档 31.25m） |
| 20 | u16 | level（0 近档 / 1 远档） |
| 22 | u16 | flags |
| 24 | u32 | sampleCount |
| 28 | u32 | reserved |

高程 `米 = uint16 / 10`；行主序、行北→南；相邻瓦片共享边节点，拼合无裂缝（有单测覆盖）。

**矢量图层 JSON**：`{version, units:"m", frame:"enu-x-east-y-north", items|areas|lines:[{name, type/class, ring|path:[x0,y0,x1,y1,...]}]}`，坐标 0.1m 取整、Douglas-Peucker 1.5m 简化，路径按 4km 方框裁剪。

**manifest.json**：`dataset`（原点、DEM 参数、高程范围）、`terrain.tiles`（128 条瓦片元信息）、`assets`（每个文件的 bytes + sha256）、`totals`（文件数、总字节、2MB 预算）。构建脚本会回读校验每个文件的字节数与 sha256。

## 8. 性能基线

60 秒滚动窗口：帧时间 P50/P95/Max、>100ms 卡顿帧数、draw call、三角形数、首屏可交互时间。

三个出口：HUD（400ms 刷新）、窗口采满时 `console.info`、脚本 `window.__PERF_API__.getReport()`。

真实数据实测（Chromium 无 GPU，SwiftShader 软件光栅，1440×900）：

| tier | draw call（静止帧） | 三角形（静止帧） | 建筑实例 |
| --- | --- | --- | --- |
| high | 15–16 | 60k（移动/阴影重绘帧 82k） | 1800 |
| mid | 16 | 53k（峰值 68k） | 1200 |
| low | 15 | 41k | 600 |

软件光栅下 P95 帧时间约 2s，**不代表目标机**；真实 GPU 上这一规模的 draw call 与三角形量属于轻负载。冒烟结果落盘 `test-results/perf-report.json` 与 `smoke-scene.png`。

### 基准模式 `?bench=1`

```
http://127.0.0.1:5173/?bench=1&tier=high&seconds=60
```

- 自动按 3 个固定机位巡航：近 340m → 中 1250m → 远 2900m；每个机位先静止（阴影贴图复用），再用 3–4s 平滑移动。
- 采集期间**暂停 DOM 标签重排与 HUD 的 400ms 刷新**，只有基准面板每 0.5s 更新一次进度，避免把测量工具算进帧时间。
- 结果：P50/P95/P99、最长帧、>100ms 卡顿帧、平均 FPS、平均/峰值 draw call、平均三角形、JS heap（Chrome）、GPU vendor/renderer、首屏可交互、降档记录、原始帧序列。
- 两个出口：面板「复制 JSON」（剪贴板）与「下载 JSON」（`m0-bench-<tier>-<ts>.json`）；脚本出口 `window.__PERF_API__.getBenchResult()`。

### 真机基准怎么跑（macOS）

1. 套完补丁后 `npm install && npm run dev`。
2. 打开 `http://localhost:5173/?bench=1&tier=high`（默认 60 秒），窗口保持前台，不要切标签页或改窗口大小。
3. 跑完点「下载 JSON」，把文件发我，并附机器型号 / 芯片 / 浏览器版本。
4. 三档都要：把 `tier=high` 换成 `mid` / `low` 各跑一次。

> sandbox 里没有 GPU（SwiftShader 软件光栅），P95 在 1–2s 量级，只能用于**同环境前后对比**，不能作为真机验收依据。

### 自适应看门狗

滚动 120 帧算 P95，连续 3 个窗口超过本档阈值（high 20ms / mid 25ms / low 33.3ms）自动降一档，**只降不升**；降档事件写入基准 JSON，并在 HUD 状态栏提示一次。已经在 low 时不再降。

## 9. 测试

```bash
npm test        # 122 个单测
npm run smoke   # Chromium：拖拽 10s + 切档 + 标签/卡片/边界 + 基准短跑
```

- `src/geo/enu.test.ts`：ENU 正反算、往返 < 1cm、EPSG:3857 反例。
- `src/assets/readers.test.ts`：32B 建筑记录、DEM2 uint16、魔数/版本/截断报错。
- `src/assets/terrain.test.ts`：4 块拼合、共享边一致、双线性插值、索引数。
- `scripts/build-assets.test.mjs`：同输入两次构建字节一致、manifest sha 校验、切瓦片共享边、脚本 ENU 与运行时 ENU 一致。
- `src/scene/buildingStyles.test.ts`：原型判定阈值、批次上限 8、确定性、逐栋色调范围。
- `src/perf/bench.test.ts`：P50/P95/P99、卡顿计数、固定机位时间线连续性与进度。
- `src/perf/watchdog.test.ts`：滚动窗口、连续 3 窗口降档、只降不升、low 地板、reset。
- `src/perf/budget.test.ts`：draw call ≤30、high/mid ≤500k、low ≤150k、资产 ≤1MB。
- `tests/smoke.spec.ts`：真实资产加载、draw call < 30、1800 栋、两档 DEM 各 64 块、标签/开卡/相机边界、`?bench=1&seconds=3` 短跑 JSON 字段齐全、无 console error。

## 10. 下一步

1. 近档 33×33 的地形目前只在 high/mid 使用，可加按相机距离的瓦片流式加载，避免一次加载 128 块。
2. 建筑几何仍是盒体（procedural 用 w/d/rotation，OSM 用 AABB），后续接真实轮廓 + LOD + 材质分桶。
3. 道路目前在高度图上抬 0.7m 画线，后续可做路宽挤出与交叉口处理。
4. 标签（DOM 覆盖层）按 `profile.labelMax` 截断，用 `toScene()` + 投影矩阵算屏幕坐标。
5. 数据侧：`server` 端缓存与 gzip/brotli，manifest 版本号变更时整体失效重拉。
