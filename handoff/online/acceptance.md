# 线上验收报告：m3 烘焙 AO（0803d74）

- 验收对象：`https://stanc0402-hub.github.io/webGL-3D-demo/`（commit `0803d74`，`08ce7a9..0803d74` 共 22 文件）
- 验收环境：Chromium + SwiftShader 软件光栅（1440×900，DPR 1），Node 22 / Playwright 1.66
- 结论：**通过**。部署成功；线上产物与本地 `0803d74` 构建逐字节一致；株洲/长沙展示模式 `ao.bin` 均已加载且 AO 生效（强度 0.8），`?ao=0` 与运行时开关均可关闭；标准模式、`?lod=0`、展示模式切城/退出均正常，17 项断言全绿，控制台 0 报错。

## 1. 部署 run

| 项 | 值 |
| --- | --- |
| workflow | `Deploy to GitHub Pages`（`.github/workflows/deploy-pages.yml`） |
| run id | **49994352334**（runNumber 3） |
| commit | `0803d746aa681fced1b410a0f024e447d3e3b89e`（main） |
| 创建时间 | 2026-12-17T06:43:04Z（14:43:04 北京时间） |
| 结论 | `WORKFLOW_RUN_CONCLUSION_SUCCESS` |
| 耗时 | **31s**（Actions 运行列表展示值） |
| 运行页 | https://github.com/stanc0402-hub/webGL-3D-demo/actions/runs/49994352334 |

- 线上 `index.html` 的 `last-modified` 为 `Thu, 17 Dec 2026 06:43:29 GMT`，落在该 run 的执行窗口内，说明线上页面就是这次部署的产物。
- 说明：本沙箱访问 GitHub REST API 为未认证额度且已耗尽（`/rate_limit` 显示 core 60/h 用尽，出口 IP 轮换同样用尽），因此 run 的创建时间与耗时取自 Actions 页面渲染数据、部署落地时间取自 Pages 响应头，未使用 REST API。

## 2. 线上产物与本地构建一致性（排除旧缓存）

在干净 worktree 上 checkout `0803d74`，执行 `VITE_BASE=/webGL-3D-demo/ npm ci && npm run build`（tsc + vite build 均通过），与线上同名资产逐字节比对：

| 资源 | 线上 | 本地 0803d74 构建 | 结果 |
| --- | --- | --- | --- |
| `assets/index-x39f2M3d.js` | 717,937 B，sha256 `2135d450ad5013af56919c7ff9a73c177c59d32dab68b99b6fce531f7e259140` | 同名同大小同 sha256 | **逐字节一致** |
| `assets/index-BmDDfNDc.css` | 10,708 B，sha256 `a21d140808d700eb3b5e1cf8ec63299b269b7734d89d85c745c33dd8912811fe` | 同名同大小同 sha256 | **逐字节一致** |
| `assets/zhuzhou/ao.bin` | 67,368 B，sha256 `a1449dbb387b78b86725c914e20d190de660bd4c329c5811702e182ade8554e9` | 仓库 `public/assets/zhuzhou/ao.bin` 同 sha256 | **一致** |
| `assets/changsha/ao.bin` | 71,132 B，sha256 `5b1ddbfd491cb9b7288ddbd7036ccd3cc6cd381b6c689c298675382958ad5324` | 仓库 `public/assets/changsha/ao.bin` 同 sha256 | **一致** |

结论：线上就是 `0803d74` 的构建产物，不存在旧版缓存残留。

## 3. 展示模式 AO 实测（`?view=display&city=<city>&quality=high`）

| 指标 | 株洲 | 长沙 |
| --- | --- | --- |
| `ao.available` / `ao.applied` | true / true | true / true |
| `ao.enabled` / `ao.strength` | true / **0.8** | true / **0.8** |
| `ao.bytes` / `ao.buildings` / `ao.gridSize` | 67,368 / 1,800 / 256 | 71,132 / 5,564 / 256 |
| `ao.bin` 网络请求 | 200 | 200（同页切城后换为株洲 67,368） |
| draw call / 三角形 | 21 / 61,623 | 20 / 110,839 |
| 相机距离 | 12,068.17 | 12,083.67 |

- AO 开启与关闭两帧的 draw call、三角形完全相同，说明 AO 只改材质采样、没有引入额外几何或批次。
- 主视图与拉近机位均有截图，拉近机位由 `setView(ENU, 1800)` 设定（展示模式最小距离夹取到 ≈9.17 km）。

## 4. AO 可关闭（同机位对照）

| 对照方式 | 结果 |
| --- | --- |
| 运行时 `setAOEnabled(false)`（同一页面、同一机位） | `strength=0`、`enabled=false`，相机距离差 0；draw call/三角形不变 |
| 启动参数 `?view=display&city=zhuzhou&quality=high&ao=0` | `enabled=false`、`strength=0`，`ao.bin` 仍 200 加载（`available=true`、`applied=true`，仅强度归零）；机位与 AO 开时一致（12,068.174565218） |
| 长沙运行时关闭 | `strength=0`，机位一致 |

像素证据（裁剪出中心沙盘区域 1000×520，避开天空与云，避免云漂移干扰）：

| 对比 | 株洲 | 长沙 |
| --- | --- | --- |
| AO 关 vs 关（相隔 1.3s，噪声基线） | 53.51 dB | 两帧完全一致（PSNR = ∞） |
| AO 关 vs 开（同机位） | **31.20 dB** | **34.56 dB** |
| 区域平均亮度 YAVG（关 → 开） | 169.66 → 167.14（−2.5，约 −1.5%） | 177.51 → 175.51（−2.0） |

关闭两帧几乎完全一致、而开关之间差异显著，说明画面差异来自 AO 本身，且方向为整体压暗（交界与体块侧面更柔和）。全幅 PSNR 会受展示模式云朵漂移动画影响，因此未作为判据。

## 5. 回归

| 用例 | 结果 |
| --- | --- |
| 标准模式 `?quality=high` | HUD 可见、指标有值（Draw call 18/30、三角形 59.2k/500k、预算判定全部通过）；`ao.strength=0`（`available=true` 但强度为 0，观感不受 AO 影响） |
| `?lod=0` | `buildingLod.enabled=false`、`level=off`（near 64 块 / far 0、nearTriangles 1,789）；`ao.strength=0` |
| 展示模式内切城（长沙 → 株洲） | 仍处于展示模式，`ao.bytes` 由 71,132 变为 67,368、`strength=0.8`，标签 14 个正常；切城耗时 15.9s（含跨城资产重新下载，SwiftShader 沙箱网络下不代表真实设备） |
| 展示模式退出（点“退出展示”） | `display.active=false`、HUD 恢复且指标有值、展示 UI 隐藏、`ao.strength=0`、标签层隐藏 |
| 控制台 | 全部页面 console error **0**、pageerror **0**、requestfailed **0** |

## 6. 截图（`handoff/online/`）

主视图（默认展示机位，12.07 km）：
- `zhuzhou-ao-on.png` / `zhuzhou-ao-off.png`（同机位，运行时开关）
- `zhuzhou-url-ao0.png`（`?ao=0` 启动参数）
- `changsha-ao-on.png` / `changsha-ao-off.png`

拉近机位（`setView`，≈9.18 km，AO 开关更易辨认）：
- `zhuzhou-zoom-ao-on.png` / `zhuzhou-zoom-ao-off.png` / `zhuzhou-zoom-ao-off-b.png` / `zhuzhou-zoom-ao-on-b.png`
- `changsha-zoom-ao-on.png` / `changsha-zoom-ao-off.png` / `changsha-zoom-ao-off-b.png` / `changsha-zoom-ao-on-b.png`

回归：
- `standard-hud.png`（标准模式 HUD）
- `standard-lod0.png`（`?lod=0`）
- `display-switch-to-zhuzhou.png`（展示模式内切城）
- `display-exit-standard.png`（退出展示回到标准模式）

原始断言与快照数据：`handoff/online/online-report.json`（17 项检查、0 失败）。

## 7. 说明

- 帧时间 / FPS 一律不作为性能结论：本环境为 SwiftShader 软件光栅，HUD 上出现的 0.3–2.4 FPS、P50 700–1349 ms 只反映沙箱算力与云朵/阴影绘制，与真实 GPU 无关。可复现的只有 draw call（21 / 20）、三角形（61,623 / 110,839）等与硬件无关的结构性指标。
- 验收过程未修改仓库代码，仅新增 `handoff/online/` 下的截图与报告；临时构建 worktree 已删除。
