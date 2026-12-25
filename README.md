# webGL-3D-demo · M0 真实数据版

Three.js 原生（不使用 react-three-fiber）的双城三维演示：株洲 1800 栋 / 长沙 5519 栋，4km 真实地形 + 公园/道路/水系图层，支持 `?city=` 运行时切换，带 quality tier、ENU 坐标、性能基线与冒烟测试。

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

# 从原始数据重建 public/assets/<city>（两城数据父目录需包含 m0-4km/ 与 changsha-4km/）
npm run assets:build -- --city all --data-root /path/to/shared
# 只重建单城：--city zhuzhou | changsha
```

> 注意：`--city all` 会整目录重建 `public/assets`，Vite dev server 会因此失去静态目录映射（`/assets/*` 返回 index.html）。重建资产后请**重启 dev server**。城市参数：`?city=zhuzhou`（默认）/ `?city=changsha`，HUD 顶部下拉可运行时切换。

## 3. 目录结构

```
.
├── index.html                     canvas + HUD
├── scripts/
│   ├── build-assets.mjs           GeoTIFF/GeoJSON → public/assets（可复现构建）
│   └── build-assets.test.mjs      构建确定性 / 切瓦片 / ENU 一致性测试
├── cities/                        城市配置（构建脚本唯一事实来源）
│   ├── zhuzhou.json               株洲：中心 / 4km / 瓦片 / 密度 / 规则 / POI 文件 / 署名
│   ├── changsha.json              长沙：同上，14 POI 指向 changsha-pois.json
│   └── changsha-pois.json         14 条 OSM name POI（构建时复制为 assets/changsha/pois.json）
├── public/assets/                 运行时资产（由脚本生成，已提交）
│   ├── zhuzhou/                   株洲 1800 栋（100 OSM footprint）
│   └── changsha/                  长沙 5519 栋（5342 OSM footprint + 14 POI）
│       ├── manifest.json          城市元数据 + 每个文件的字节数 / sha256 + 总量
│       ├── buildings.bin          定长 32B 记录
│       ├── footprints.bin         OSM 真实多边形（局部 ENU 顶点）
│       ├── pois.json              文件驱动 POI（仅长沙）
│       ├── dem/terrain_r{r}_c{c}_{near|far}.bin   8×8×2 = 128 块瓦片
│       └── parks.json / roads.json / water.json   ENU 米制矢量图层
├── src/
│   ├── app.ts                     装配：加载资产、渲染循环、档位切换、性能基线
│   ├── scene/createScene.ts       相机/光照/阴影/地形/建筑合批/矢量图层
│   ├── scene/roadNames.ts         贴地路名纯逻辑：选路/方向角/优先级/图集 UV/贴地几何
│   ├── scene/roadNameAtlas.ts     启动期 canvas 烘焙 2048×768 图集 + 会话缓存
│   ├── scene/roadNameLayer.ts     贴地路名图层：1 个合并网格 / 1 个 draw call
│   ├── scene/parkLayout.ts        公园布局纯逻辑：草坪分层 / 环路支路 / 广场 / 乔木 / 驳岸
│   ├── scene/parkDetail.ts        公园合并顶点色几何 + 3 树种 InstancedMesh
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
- 建筑：株洲 1800 栋（100 个 OSM 锚点用源数据真实多边形）与长沙 5519 栋（5342 个 OSM 锚点）分别把 OSM 部分合并成 **1 个 Mesh / 1 个 draw call**，其余程序化建筑按「原型 × 冷暖」合批成 6 个 `InstancedMesh` + 1 个地标材质；两类建筑都按 footprint 顶点（程序化为四角）+ 中心采样 DEM，基座取最低点、墙体向下延伸裙边（`max(2m, 3×高差)`，封顶 12m），每栋带 `aBaseY`（窗格从本栋地面起算）与色调微差。GLO-30 是 DSM，统一按 **3m 经验值**折回地面（见 §7 假设）。
- 图层：公园（合并多边形 1 个 draw call）、水面（1 个）、道路 + 拱桥 + 水岸线合并成 1 个顶点色线图层，全部按地形高程重铺。
- 路名（M1 第二批）：140 条带名记录去重成 57 个名称，剔除 2 个桥名（由 POI 卡承担）后烘焙 **55 条**，启动期用 canvas 烘焙成 **2048×768 图集（实测 PNG 233KB）+ 1 个合并网格 = 1 个 draw call**；文字沿道路方向角旋转、逐顶点贴地形抬高 1.6m，单屏 ≤60 / 总量 ≤200，按等级权重 → 距离排序、屏幕 AABB 重叠时丢低优先级；相机像素/米 < 0.6 全隐、> 0.85 全显。DOM 标签层不再出现道路名，只保留 POI / 公园 / 桥梁 / 片区，开关标签层不影响路名。
- 真实 footprint（M2 第一批）：`source=osm` 的要素从 `buildings_filled.geojson` 提取真实多边形，构建期写成 `public/assets/<city>/footprints.bin`（32B 头 + 16B 记录 + 局部 ENU 顶点，sha256 进 manifest）；运行时耳切三角化 + 墙体/屋顶/裙边合并成 1 个 Mesh，复用立面窗格材质（世界坐标算 UV），三角形 → `buildingId` 映射用于拾取；程序化建筑仍是矩形 InstancedMesh。株洲 100 锚点 / 648 源顶点 / 6,816B，长沙 5342 锚点 / 37,127 源顶点 / 382,520B；合并网格不参与实例裁剪。
- 多城市（M2 第二批）：`cities/<id>.json` 提供名称、中心、边长、瓦片网格、密度、簇/公园规则、POI 文件、资产子目录、CRS 与署名；`npm run assets:build -- --city all` 分别产出 `public/assets/zhuzhou|changsha/`，manifest 带城市元数据。运行时 `?city=` + HUD 下拉切换：重新加载 manifest、重建地形/建筑/图层/POI/标签，清空旧 DOM 与场景对象并复位相机；切城核心路径（不含路名异步烘焙）实测 345ms / 181ms，路名图集在后台烘焙完成后自动挂回（长沙 70 条 / 286,806B，图集放不下时按优先级降档重选）。
- 交互（M1）：13 个 POI（神农城 + 10 个程序化公园 + 2 座有名字的桥），近层标签开卡、远层只聚焦；canvas 点击走「500m 瓦片 AABB 粗筛 → InstancedMesh raycast」，命中建筑用 instanceColor 提亮，普通建筑开通用卡；POI 卡打开时 600ms 缓动飞到目标点。
- 阴影：单张 500m 阴影贴图按需重绘（阴影中心移动 ≥ 1 texel 或几何/档位变化才更新），静止时整帧复用。
- 不做：水面反射、后处理、移动端适配。

### 展示模式（HUD 按钮 / `?view=display`）

把 4km 真实沙盘临时切成「悬浮插画沙盘」视图，**不改数据管线**（AO 为构建期预烘焙资产）：

- 入口：HUD「展示模式」按钮或 `?view=display`，与 `?city=zhuzhou|changsha` 兼容；切城后保持展示模式，退出后恢复完整 HUD / 标签 / 相机。`?bench=1` 优先，二者同时出现时忽略展示。
- 镜头：FOV 26°、方位 -30°、俯角 42°；按画幅二分数值求出「整块 4.5km 外沿（含圆角）入画」的距离并垂直居中。**缩放区间 500m–默认机位 ×1.24**：远景端构图不变，近景端在 26° FOV 下画面约 370m 宽，能看清单体建筑的体块 / 窗格 / AO；推近时构图目标点从板下（垂直居中需要）连续抬到地表（`detail` 相位驱动），否则 500m 机位会看向地下。旋转限制俯角 32–52°，相机始终高于板底。
- 悬浮台：复用 `dioramaBase`，板深 -200m、四角 R=260m，侧壁改为无光照三层水平条纹（草皮 / 棕色土层 / 深色岩层）；板下 1 个 canvas 径向渐变接触阴影，页面背景换奶油色，不开天空。
- 云：canvas 程序化生成云朵贴图，10 组 billboard 绕板缘缓慢漂移，合并成 1 个 `InstancedMesh`（1 draw call），仅展示模式创建；推近时按 `detail` 淡出（0.08–0.55），近景完全消失，不会挡在建筑前。
- 配色：地形亮手绘绿、公园深一档、道路暖橙 + 奶油描边（描边为空心轮廓，核心最后绘制，合并 1 draw call）、水系浅蓝 + 深色岸线、建筑米白。方向光阴影全景关闭、只留板下接触阴影；推近到 ≤1600m 自动接回 PCF 阴影并把阴影相机扩到 900m，方向光 0.62→0.95、半球光 2.05→1.95 随 `detail` 渐变。窗格 shader 按 700–1700m 距离淡入，全景不可见、近景自动出现。
- 标签：圆形内联 SVG 图标（地标 / 公园 / 桥梁 / 广场 / 水系）+ 胶囊 + 引线 + 圆点，三层引线错层避让，每城 10–14 个；左上角中文 + 英文标题卡，右下角「退出展示」。推近时 DOM 标签与贴地路名按同一 `detail` 相位淡出（近景归零），避免固定像素标签和 30m 字高路名糊住建筑细节。
- 水面越界：长沙 `water.json` 的湘江 / 咸嘉湖多边形超出 4km 方框，展示模式在 shader 里按高度图 UV 裁掉方框外的水面（标准视图同样生效）。
- 烘焙 AO：构建期从仓库已有建筑 / DEM / 公园离线烘焙 `ao.bin`（AOB1：32B 头 + 逐栋立面 u8 + 256² 地面天空可见度 u8），展示模式在地形 / 公园 / 展示道路 / 建筑材质里按世界坐标采样，逐栋立面再叠 0–16m 的垂直渐变；不新增 draw call、不做后处理。株洲 67,368B / 烘焙 130ms，长沙 71,132B / 81ms；`npm run assets:ao` 可单独重建。标准模式 `uAOStrength` 恒为 0（乘 1 不变），`?ao=0` 可关闭。实测两城加 AO 前后展示模式 draw call / 三角形完全一致。
- 公园景观（M7）：公园地面仍是原来那 1 个合并网格，草坪底色 / 主草坪 / 深浅斑块 / 曲线主环路 + 支路 / 1–2 处入口铺装 / 水系驳岸 / 水岸步道与亲水平台全部写进顶点色。主环路从公园多边形内缩后按 7m 重采样 + 4 轮大窗口平滑（无直角折返）；支路用三次 Hermite 从主环切线切出、沿「边界 → 道路」方向接到 50m 内最近的外部道路中心线，最长支路再分叉一次；渲染时每条园路分块取 3–5m 变宽。乔木每园 60–230 棵（面积 / 430），5 类树型（阔叶球冠 / 塔形针叶 / 伞状 / 柱形 / 矮灌木，树冠 2–3 层、带分枝）按 4 个乔木 + 1 个灌木 `InstancedMesh` 渲染（相对上一轮 +2 draw call），簇心按网格分层且区分林荫密簇 / 草坪孤植；边界内缩 6.5m 并避开建筑 OBB / 道路 / 园路 / 广场 / 水面。沿园路两侧与水岸步道靠陆一侧另铺灌木带（草坪留空），与矮灌木共用 1 个实例化批次。水岸沿驳岸外缘再加 2.5m 步道环（道路 / 建筑处自动断开）、每约 90m 一组芦苇、1–2 处外挑亲水平台，并接入园路或外部道路；全部合进公园地面网格，0 新增 draw call。固定 `mulberry32(city|park|name)` 种子，重载签名一致。展示模式 >5200m、标准 high / mid >3000m 时整组隐藏乔木与灌木；low 档阈值收到 1000m 并直接收起灌木批次，保证低配全景预算（12% 滞回），每帧只切一次 `group.visible`，不遍历实例。实测株洲公园 126,460 三角形（地面 39,788 + 树 62,112 + 灌木 24,560，2,120 棵 / 1,535 丛灌木）、长沙 45,691（15,209 + 21,570 + 8,912，744 棵 / 557 丛），均 < 130k；展示模式全景 / 500m draw call 株洲 21 / 26、长沙 20 / 25。当前资产没有公园多边形包含水面（神农湖距最近公园 736m），驳岸与水岸步道因此沿水系多边形生成，跨出 4km 边界的湘江面主动跳过。
- 实测（SwiftShader 1440×900，high，全景 / 2600m 中间 / 500m 近景）：株洲 **20 / 21 / 19 draw call、95.5k / 101.2k / 101.1k 三角形**，长沙 **19 / 21 / 19 draw call、200.3k / 242.2k / 221.7k 三角形**；展示模式切换 9–14ms，两城切城仍 ≤1s。道路按地形自适应细分（最大 3 层二分，高差阈值 0.4m），平路不增加三角形。
- 脚本出口：`window.__PERF_API__.setDisplayDistance(d)` 可沿当前视线直接推拉到指定距离（夹在 500m–默认机位×1.24），用于截图 / 录屏与冒烟断言。


## 5. 质量档位

| tier | DPR 上限 | 阴影贴图 | 阴影 | DOM 标签上限 | DEM | 建筑实例上限 |
| --- | --- | --- | --- | --- | --- | --- |
| high | 2 | 2048² | PCFSoft | 32 | 33×33 | 1800 |
| mid | 1.5 | 1024² | PCFSoft | 32 | 33×33 | 1200 |
| low | 1 | 512² | 关闭 | 16 | 17×17 | 600 |

- 读取入口优先级：`?quality=high|mid|low` > `localStorage` > 设备探测。
- 切换即时生效：DPR、阴影贴图、建筑实例上限、DEM 档位（地形与所有图层按新地形高程重建）。
- **贴地路名不随档位变化**：三档共用同一份图集与几何，切档只改顶点 alpha，不重建、不改变路名总量。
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

**OSM footprint（FPT1）**：32B 头 + `count×16B` 记录 + `vertexTotal×8B` 局部顶点

| 偏移 | 类型 | 字段 |
| --- | --- | --- |
| 0 | u32 | magic `'FPT1'` |
| 4 | u16 | version = 1 |
| 6 | u16 | count（100） |
| 8 | u32 | vertexTotal（648） |
| 12 | u32 | recordOffset = 32 |
| 16 | u32 | vertexOffset = 32 + count×16 |
| 20–31 | u32×3 | reserved |

记录 16B：`buildingId u32 | vertexCount u16 | materialId u16 | height f32 | flags u16 | reserved u16`；顶点为相对同下标 `buildings.bin` 记录 (x,z) 的局部 ENU `(x,z) f32`，环已归一化为「俯视顺时针 + 最小坐标起点」，运行时耳切三角化。当前 **100 个 OSM 锚点 / 648 个源顶点 / 6,816B**，sha256 写入 manifest，构建两次字节一致（`scripts/build-assets.test.mjs` 覆盖）。

**DSM 3m 修正假设**：GLO-30 是 DSM，建成区屋顶/树冠会把地面高程抬高。本批对所有建筑采样值统一减去 **3m** 后再取最小值作为基座；假设 4km 研究区全部属于建成区。屋顶高度仍按记录 `height` 从修正后的地面起算，因此建筑不会被整体抬高；裙边向下 `max(2m, 3×局部高差)`（封顶 12m）主要作为 DEM 低估 / 插值误差的安全垫。后续若接入 landcover 掩膜，应只在 urban 类做该修正。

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

**资产体积与瓦片流式（结论：仍不做）**：株洲全套 **289,052B（≈282.3KiB）**、长沙 **938,557B（≈916.6KiB）**，两城分别落在 2MB manifest 预算的 14.4% / 45.8%；近档 DEM 单瓦片 **2210B**、远档 **610B**，距「单瓦片 120KB」上限差两个数量级。虽然已经多城市，但单城资产仍不到 1MB，切城全量加载实测 181–345ms，因此**不做瓦片流式**；等到城市数继续增加、或单城资产接近 120KB/瓦片时再引入按相机距离的瓦片调度。当前瓶颈仍是 draw call 与几何量，不在网络。

## 8. 性能基线

60 秒滚动窗口：帧时间 P50/P95/Max、>100ms 卡顿帧数、draw call、三角形数、首屏可交互时间。

三个出口：HUD（400ms 刷新）、窗口采满时 `console.info`、脚本 `window.__PERF_API__.getReport()`。

真实数据实测（Chromium 无 GPU，SwiftShader 软件光栅，1440×900）：

| 城市 | tier | draw call（静止帧） | 三角形（静止帧） | 建筑 |
| --- | --- | --- | --- | --- |
| 株洲 | high | 17 | 60k | 1800（OSM 合并 100 + 实例 1700） |
| 株洲 | mid | 17 | 53k | 1200（OSM 100 + 实例 1100） |
| 株洲 | low | 16 | 42k | 600（OSM 100 + 实例 500） |
| 长沙 | high | 16 | 145k | 5519（OSM 合并 5342 + 实例 177） |
| 长沙 | low | 13 | 141k | 5519（OSM 固定成本已超档位预算，177 栋程序化建筑全部保留） |

两城的 OSM 真实 footprint 各 1 个合并 draw call（株洲 1,744 / 长沙 100,697 三角形），贴地路名另固定 1 个 draw call。长沙 low 档全览 141–145k ≤ 150k 预算；切城（本地资产、不含异步路名烘焙）实测 **长沙 234–345ms / 回株洲 181–234ms**，均 ≤1s。

软件光栅下 P95 帧时间约 2s，**不代表目标机**；真实 GPU 上这一规模的 draw call 与三角形量属于轻负载。冒烟结果落盘 `test-results/perf-report.json`、`smoke-scene.png`、贴地路名截图 `m1-roadnames.png` / `m1-roadnames-zoom.png`、坡地贴合截图 `m2-slope-building.png`、长沙切换截图 `m2-changsha.png` / `m2-changsha-low.png`（同图与 before/after 对比归档在 `handoff/`）。

### 基准模式 `?bench=1`

七种模式共用同一套面板与 JSON 导出（`version: m0-bench-4`）：

```
# pose（默认）：三固定机位，M0 baseline
http://127.0.0.1:5173/?bench=1&tier=high&seconds=60

# cycle：high → mid → low → high，每段约 45s，段首 2s 稳定
http://127.0.0.1:5173/?bench=1&mode=cycle&seconds=180

# long：固定机位 + 固定档位长跑，10 分钟
http://127.0.0.1:5173/?bench=1&mode=long&seconds=600&tier=high

# entry：URL 直进 high / mid / low，固定机位 60s
http://127.0.0.1:5173/?bench=1&mode=entry&tier=high&seconds=60

# manual：固定机位，采集期间手动点 HUD 切档，按事件切段
http://127.0.0.1:5173/?bench=1&mode=manual&tier=high&seconds=75

# switch：固定机位，low ↔ high 反复切档，6 段 × 15s
http://127.0.0.1:5173/?bench=1&mode=switch&tier=low&seconds=90

# display：标准 → 展示全景 → 500m → 全景 → 标准，5 段 × 15s
http://127.0.0.1:5173/?bench=1&mode=display&tier=high&seconds=75
```

- **pose**：自动按 3 个固定机位巡航：近 340m → 中 1250m → 远 2900m；每个机位先静止（阴影贴图复用），再用 3–4s 平滑移动。
- **cycle**：总时长均分 4 段（180s → 每段 45s），档位固定 high → mid → low → high；每段重跑一遍「近 → 中 → 远」机位，段首 2s 为切档稳定窗口（`settleMs`），切档当帧也算 warmup。每段单独输出 steady P50/P95/P99/max、>100ms 帧、平均 draw call / 三角形，以及该段切档的 `applyMs`（`quality.set` 同步耗时）与 `firstFrameMs`（切档后首帧）。**cycle 期间关闭看门狗**，档位只由分段计划控制。
- **long**：固定中距离机位（1250m）与固定档位，测 10 分钟内是否漂移。每 10s 采一次 `performance.memory.usedJSHeapSize` 形成 `heapSeries`，结束时给出首尾差与线性斜率（MB/min）；每 60s 一个 P95 桶（`buckets`），并比较首尾桶得到 `drift`（末桶 P95 超首桶 15% 且 >2ms 判漂移）。桶内同时记录最长帧与 >100ms 帧数。
- **entry**：固定中距离机位，`tier` 直接从 URL 生效（high / mid / low 各跑一次），60s；用来复核 `firstInteractiveMs` 新口径 —— 导航开始 → 资产加载 + 三档预热后的第一帧，数值应 ≥ `prewarmMs`。看门狗保持开启。
- **manual**：固定中距离机位，采集期间由操作者点 HUD 的 high / mid / low（或 `__PERF_API__.setQuality`）；按实际切档事件切段，每段带 `switch.applyMs` / `firstFrameMs`，`tierEvents` 全部为 `manual`。看门狗关闭。
- **switch**：固定机位，脚本按 low → high → low → high → low → high 六段自动切档（90s → 每段 15s，段首 2s 稳定）；专门量低档 ↔ 高档反复切换。看门狗关闭。
- **display**：脚本按「标准 → 展示全景 → 推近 500m → 回到全景 → 退出展示」五段执行（75s → 每段 15s）；分段带 `label` 与 `transitionMs`（进入 / 退出 / 推拉的同步耗时）。看门狗关闭。
- 采集期间**暂停 DOM 标签重排与 HUD 的 400ms 刷新**，只有基准面板每 0.5s 更新一次进度，避免把测量工具算进帧时间。
- 冷启动：开场先 `renderer.compileAsync(scene, camera)` + 三档各静默渲染一帧（`sceneBundle.prewarm`），把首帧编译、阴影贴图分配、DPR 缓冲重建提前付掉；加载遮罩（`#boot-mask`，挂在 `html[data-app-ready]` 上）等预热完成才撤。
- 切档：近/远两套地形几何在 `setTerrain` 时就全部建好，阴影贴图按尺寸缓存 render target，low 档只切 `uWindowsEnabled` uniform、可见性和实例上限 —— 切档不重建 DEM、不重新生成几何。
- 结果（`m0-bench-4`）：
  - `mode`（`pose` / `cycle` / `long` / `entry` / `manual` / `switch` / `display`）；
  - `stats.raw`（全部帧）与 `stats.steady`（排除启动预热帧 + 切档首帧 + cycle / switch settle，默认 warmup 120 帧）两份统计，**预算用 steady 对**；
  - `stats.warmup` 单独记录被排除的帧数、总耗时、最长帧（首帧编译尖峰留档但不进 P95）；
  - `tier` / `tierAtStart` / `tierAtEnd`、`framesMs` + 逐帧 `framesTier`；
  - `segments`（cycle / switch / manual / display）：每段 `tier` / `startMs` / `settleMs` / `stats` / `rendererStats` / `switch.applyMs` / `switch.firstFrameMs`；display 段额外带 `label` 与 `transitionMs`；
  - `buckets`（long）：每 60s 一个 `{startMs, endMs, stats, rendererStats}`；`drift` 给出首尾桶 P95、差值、比值与是否漂移；
  - `heapSeries` / `heapSummary`（所有模式都会采样，首尾差 + 斜率 MB/min）；
  - `tierEvents`：手动切档（`source: manual`）、看门狗降档（`watchdog`）、cycle / switch 自动切档（`bench`）都记录，带触发时的 `windowP95`；
  - `watchdogEnabled`、`viewport`（CSS 宽高、canvas 物理宽高、实际渲染 DPR）+ `devicePixelRatio`；
  - `budget`（steady 峰值对 draw call ≤30 / 三角形 / 资产体积）、`prewarmMs`、`heapUsedMB`、GPU vendor/renderer、`firstInteractiveMs`（资产 + 预热后首帧）、`note`（按实际 renderer 生成，软件光栅才提示不可作验收依据）。
- 沙箱 / 低帧率环境可以用 `?warmup=N` 缩短预热窗口，保证 steady 仍有样本。
- 两个出口：面板「复制 JSON」（剪贴板）与「下载 JSON」（`m0-bench-<mode>-<tier>-<ts>.json`）；脚本出口 `window.__PERF_API__.getBenchResult()`。

### 真机基准怎么跑（macOS）

1. 套完补丁后 `npm install && npm run dev`。
2. 打开 `http://localhost:5173/?bench=1&mode=cycle&seconds=180`，跑完下载 JSON。
3. 长跑：打开 `http://localhost:5173/?bench=1&mode=long&seconds=600&tier=high`，窗口保持前台，不要切标签页或改窗口大小；跑完下载 JSON。
4. 自动降档 / 切档复核：按 [handoff/bench-操作说明.md](handoff/bench-操作说明.md) 的六条 URL 依次跑 entry ×3、manual、switch、display，合计约 7–8 分钟；每条跑完用面板「下载 JSON」导出并改名。
5. 把 JSON 发我，并附机器型号 / 芯片 / 浏览器版本。

> sandbox 里没有 GPU（SwiftShader 软件光栅），P95 在 1–2s 量级，只能用于**同环境前后对比**，不能作为真机验收依据。

### 自适应看门狗

滚动 120 帧算 P95，连续 3 个窗口超过本档阈值（high 20ms / mid 25ms / low 33.3ms）自动降一档，**只降不升**；降档事件与手动切档一起写入基准 JSON 的 `tierEvents`（`source` 区分 `watchdog` / `manual` / `bench`），并在 HUD 状态栏提示一次。已经在 low 时不再降。**cycle / switch / manual / display 基准期间看门狗关闭**，否则自动降档会打乱分段计划；entry 保持开启，方便观察 URL 直进高档后是否被降档。

## 9. 部署到 GitHub Pages

目标地址：**https://stanc0402-hub.github.io/webGL-3D-demo/**（固定链接，两城共用）。

首次部署需要在 GitHub 手动做一步：仓库 **Settings → Pages → Build and deployment → Source 选 “GitHub Actions”**。之后 push 到 `main` 即自动触发 `.github/workflows/deploy-pages.yml`：Node 22 → `npm ci` → `npm run build`（`VITE_BASE=/webGL-3D-demo/`）→ `actions/upload-pages-artifact` → `actions/deploy-pages`。分支保护 / fork 不享受本仓库的 Pages 权限。

`VITE_BASE` 控制 Vite 的 base 与运行时资产前缀：

| 场景 | 命令 | 实际资产路径 |
| --- | --- | --- |
| 本地 dev | `npm run dev`（默认 `/`） | `/assets/zhuzhou/...` |
| 本地预览 Pages 子路径 | `VITE_BASE=/webGL-3D-demo/ npm run build` | `/webGL-3D-demo/assets/zhuzhou/...` |
| GitHub Actions | workflow 内置 `VITE_BASE=/webGL-3D-demo/` | 同上 |

`public/.nojekyll` 已提交，避免 Jekyll 处理带下划线的构建产物。所有运行时请求（manifest、buildings/footprints、DEM、POI、路名图集）都走 `import.meta.env.BASE_URL`，没有写死 `/assets/...`；`?city=zhuzhou|changsha`、`?bench=1` 在子路径下照常工作。

本地验证子路径：

```bash
VITE_BASE=/webGL-3D-demo/ npm run build
rm -rf /tmp/pages && mkdir -p /tmp/pages/webGL-3D-demo
cp -r dist/. /tmp/pages/webGL-3D-demo/
python3 -m http.server 4174 --directory /tmp/pages
# 打开 http://127.0.0.1:4174/webGL-3D-demo/?city=zhuzhou
```

## 10. 测试

```bash
npm test        # 302 个单测
npm run smoke   # Chromium：16 个用例（拖拽/切档、标签/路名/卡片/边界、基准三机位 / cycle / long 短跑、基准 entry / switch / display / manual 短跑、手动切档事件、M2 坡地贴合、M1 拾取闭环、M2 双城切换、M2 展示模式、M2 建筑 LOD、M2 建筑 LOD 关闭对照）
```

- `src/geo/enu.test.ts`：ENU 正反算、往返 < 1cm、EPSG:3857 反例。
- `src/assets/readers.test.ts`：32B 建筑记录、DEM2 uint16、魔数/版本/截断报错。
- `src/assets/terrain.test.ts`：4 块拼合、共享边一致、双线性插值、索引数。
- `scripts/build-assets.test.mjs`：同输入两次构建字节一致、manifest sha 校验、切瓦片共享边、脚本 ENU 与运行时 ENU 一致、footprints 资产 100 条。
- `scripts/ao-bake.test.mjs`：烘焙确定性、建筑旁 vs 开阔地、公园树冠遮蔽、AOB1 编码偏移、提交的 `ao.bin` 与 manifest 的 sha / 体积 / 立面条数一致。
- `src/assets/ao.test.ts`：AOB1 解析（魔数 / 版本 / 网格 / 长度）、归一化、地面双线性采样与越界夹取。
- `src/scene/bakedAO.test.ts`：AO 强度只在展示模式生效（标准模式 / 无资产 / `?ao=0` 恒为 0）、白色兜底纹理、u8 映射。
- `src/scene/buildingStyles.test.ts`：原型判定阈值、批次上限 8、确定性、逐栋色调范围。
- `src/scene/terrainLodMesh.test.ts`：切档不重建几何（几何 / position 属性 / 索引对象引用不变，只改 drawRange 与可见性）。
- `src/poi/pois.test.ts`：POI 派生（神农城 + 10 公园 + 2 桥）、桥名去重 / 步行街排除、120m 关联半径、来源字段、连续 20 次切换反查。
- `src/scene/picking.test.ts`：屏幕坐标 → NDC、500m 瓦片 AABB 粗筛、instanceId → 记录下标、高亮提亮与开关。
- `src/scene/footprints.test.ts`：顺时针 / 逆时针 / 凹多边形三角化与绕向、裙边高度封顶、基座取最低采样点、DSM 3m 修正、矩形四角 + 中心采样、合并几何三角形 → buildingId 映射、基座间隙 ≤0.2m、坡度最大建筑定位。
- `src/scene/flight.test.ts`：600ms 缓动、起止点、终点误差、飞行中缩放距离不变。
- `src/perf/bench.test.ts`：P50/P95/P99、卡顿计数、raw/steady 拆分与预热排除、结果装配（画布/DPR/逐帧档位/预算判定）、固定机位时间线、cycle 分段边界与档位顺序、切档首帧排除与 applyMs、long 60s 桶划分 / P95 漂移判定 / heap 斜率、switch 六段计划、manual 按事件切段、display 五阶段标签与 transitionMs。
- `src/perf/tierEvents.test.ts`：手动切档、看门狗降档与 cycle 自动切档都落事件，`source` / `windowP95` 字段正确。
- `src/perf/watchdog.test.ts`：滚动窗口、连续 3 窗口降档、只降不升、low 地板、reset。
- `src/perf/budget.test.ts`：draw call ≤30、high/mid ≤500k、low ≤150k、资产 ≤1MB。
- `src/ui/labels.test.ts`：分层、权重分桶、AABB 剔除、POI 详情标签、桥梁与公园排序、DOM 标签不含道路名（road=0）、low 档上限 16。
- `src/scene/roadNames.test.ts`：道路方向角翻转、按长度取折线中点、同名取最长、总量截断 200、单屏 60 与 AABB 重叠剔除、缩放淡入淡出区间、图集货架打包确定性 / UV 翻转 / 超限报错、贴地几何顶点（lift=1.6m）与索引数。
- `src/scene/displayCamera.test.ts`：FOV / 俯角 / 方位边界、三种画幅 + 竖屏下 8 个角点入画、画幅越窄机位越远、相机高于板顶与板底、缩放与俯角夹紧（不出板下）。
- `src/scene/clouds.test.ts`：8–12 组云、全部在板缘外侧、四象限分布、布置确定性、120s 漂移 ≤90° 且半径不变、上下浮动 ≤20m。
- `src/ui/displayLabels.test.ts`：五类图标 SVG 与中文名、广场 / 水系按名称识别、水系面积、株洲 14 个（13 POI + 神农湖）与长沙 14 个（含 2 广场 / 2 水系）、上限 14 与同名去重、胶囊尺寸估算。
- `src/ui/displayMode.test.ts`：`?view=display` 解析、切城保持 view、退出只删 view、两城中英文标题。
- `src/scene/roadRibbon.test.ts`：描边 + 核心两次 pass 三角形数、顶点贴地抬高、颜色写入顺序、空折线。
- `src/scene/parkLayout.test.ts`：方形 / L 形等距内缩、合成公园的园路 / 广场 / 乔木数量与边界 / 建筑 / 道路 / 水体避让、园路平滑无直角折返、固定种子重复构建、成组分布、连续驳岸、水岸步道避让 / 芦苇在水里 / 平台外挑 / 接驳终点、两城真实资产逐园校验。
- `src/scene/parkDetail.test.ts`：两城公园细化 ≤130k 三角形、4 个乔木 + 1 个灌木 draw call、公园地面 0 新增 draw call、5 类树型数量、灌木 / 水岸步道 / 芦苇 / 平台 / 接驳统计、顶点色分档、重复构建逐顶点一致。
- `src/scene/dioramaBase.test.ts`：板深 -180～-220m、外沿 4.5km、四个拐角顶点落在 R=260m 圆弧上。
- `tests/smoke.spec.ts`：真实资产加载、draw call < 30、1800 栋、两档 DEM 各 64 块、标签/开卡/相机边界、远层只聚焦、贴地路名 1 draw call / 单屏 ≤60 / 总量 ≤200 / 图集 ≤300KB、标签层开关不影响路名、切档后路名不变、远层路名淡出为 0、OSM footprint 100 锚点 / 648 源顶点 / 6816B / 1 draw call / 基座间隙 ≤0.2m、坡地贴合截图、切档后合并网格不丢、3D 点建筑高亮（拾取 ≤8ms）、点 POI 开卡、飞到 POI 终点误差 ≤5m、普通建筑卡字段、连续 20 次切换、基准 pose / cycle / long 短跑字段齐全（cycle 4 段顺序 + 切档耗时、long 桶 + heap 序列）、运行中手动切档写入 `tierEvents`、双城切换（长沙 5519 栋 / 10 公园 / 5342 footprint / 14 POI / low ≤150k / 切城 ≤1s，切回株洲 1800 栋且 DOM 标签数量与相机复位）、展示模式（两城 FOV 26 / 云 10 / 标签 10–14 / draw call ≤30 / 切城保持 / 退出恢复 HUD、相机与 URL）、无 console error。

## 11. 下一步

1. 瓦片流式：双城资产实测株洲 289KB / 长沙 939KB、单瓦片最坏 2210B，远低于 120KB/瓦片预算，**仍不做**；继续扩城市或单城资产接近上限时再按相机距离调度。
2. 贴地路名现在是 32m 世界字高、单色无描边；后续可补屏幕空间最小字号与沿路曲线的逐字弯曲（描边会突破 300KB 图集预算，需要换 SDF 或分块图集）。
3. 建筑已接入 OSM 真实轮廓（100 个锚点、1 个合并 Mesh）；下一步补 OSM `height`/`levels` 标签优先级、带 landcover 掩膜的 DSM 修正，以及 OSM 合并网格的 LOD（当前 1,789 三角形全档常驻）。
4. 道路目前在高度图上抬 0.7m 画线，后续可做路宽挤出与交叉口处理。
5. POI 先覆盖 13 个数据内地点（其中 9 个 120m 内有建筑、可 3D 拾取）；补真实公园 / 桥梁资料前不写入史实，只保留数据来源说明。
6. 数据侧：`server` 端缓存与 gzip/brotli，manifest 版本号变更时整体失效重拉。
