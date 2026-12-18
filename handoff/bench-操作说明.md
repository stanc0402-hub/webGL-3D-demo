# 自动降档 / 切档真机复核 · 操作说明（M1 Max + Safari 18.6 / Edge 159）

目标机型：MacBook Pro 2021（M1 Max / 64G），窗口固定 **1440×900**，浏览器 Safari 18.6 与 Edge 159（Chromium 159）。
本页六条全部跑完约 **7–8 分钟**（不含浏览器冷启动），合计 < 10 分钟。只补齐此前没覆盖的场景，`pose / cycle / long` 的行为与 JSON 字段保持不变。

## 0. 准备（只做一次）

```bash
cd /path/to/webGL-3D-demo
npm ci
npm run dev          # 保持终端不关，地址 http://localhost:5173
```

1. 浏览器窗口拉到 **1440×900**（不是屏幕分辨率；用开发者工具的设备工具栏或手动拖到该尺寸），之后全程不要改窗口大小、不要切标签页、不要最小化。
2. 接电源、关闭其他占 GPU 的应用；浏览器只留一个标签页。
3. 打开任意 bench URL 后，确认面板 GPU 一行是 `Apple M1 Max` / `ANGLE Metal`，**不能是 SwiftShader**；若是 SwiftShader，说明浏览器没走硬件加速，数据无效。
4. JSON 导出位置：每条跑完后，右侧「基准模式」面板底部点 **「下载 JSON」**（Safari 若只预览不下载，再点 **「复制 JSON」** 存文本）。默认文件名 `m0-bench-<mode>-<tier>-<时间戳>.json`，请按下面第 2 节改名。
5. 建议先在桌面建一个空文件夹 `bench-2026/`，六份 JSON 都放进去。

## 1. 六条场景（按顺序跑）

> 通用：打开 URL → 等待加载遮罩消失、面板开始走百分比 → 期间不要操作 → 面板状态变「完成」且两个按钮可点 → 下载 JSON → 关闭标签页，再开下一条。

| # | 场景 | 完整 URL | 需要做的操作 | 时长 |
|---|------|----------|--------------|------|
| 1 | URL 直进 high | `http://localhost:5173/?bench=1&mode=entry&tier=high&seconds=60` | 无操作，等完成 | 60s |
| 2 | URL 直进 mid | `http://localhost:5173/?bench=1&mode=entry&tier=mid&seconds=60` | 无操作，等完成 | 60s |
| 3 | URL 直进 low | `http://localhost:5173/?bench=1&mode=entry&tier=low&seconds=60` | 无操作，等完成 | 60s |
| 4 | 手动切档 | `http://localhost:5173/?bench=1&mode=manual&tier=high&seconds=75` | 面板进度约 **25%** 点 HUD 的 `mid`，**50%** 点 `low`，**75%** 点 `high` | 75s |
| 5 | 低档→高档反复切 | `http://localhost:5173/?bench=1&mode=switch&tier=low&seconds=90` | 无操作；脚本自动 low→high→low→high→low→high | 90s |
| 6 | 展示模式进入 / 退出 + 缩放 | `http://localhost:5173/?bench=1&mode=display&tier=high&seconds=75` | 无操作；脚本自动进入展示（约 20%）、推近 500m（40%）、回全景（60%）、退出（80%） | 75s |

注意：

- **第 4 条**只点 HUD 右侧「质量档位」三个按钮，不要点画面、不要点「复位视角」；点早了/点晚了不影响 JSON 结构，分段时间会按实际点击时刻切。
- **第 5 / 6 条**会关闭自适应看门狗，档位/相机由脚本控制；期间不要手动点档位或「展示模式」按钮。
- **第 1–3 条**看门狗保持开启，若高档被自动降档，`tierEvents` 里会出现 `source=watchdog`，这是有效结果，照常导出。
- `?view=display` 与 `?bench=1` 同时出现时 bench 优先；不要手工拼 `view=display`。

## 2. 文件命名（导出后立刻改名）

`m1-mbp2021-<浏览器>-<场景>-<档位>.json`

| # | Safari 18.6 文件名 | Edge 159 文件名 |
|---|--------------------|-----------------|
| 1 | `m1-mbp2021-safari186-entry-high.json` | `m1-mbp2021-edge159-entry-high.json` |
| 2 | `m1-mbp2021-safari186-entry-mid.json` | `m1-mbp2021-edge159-entry-mid.json` |
| 3 | `m1-mbp2021-safari186-entry-low.json` | `m1-mbp2021-edge159-entry-low.json` |
| 4 | `m1-mbp2021-safari186-manual-high.json` | `m1-mbp2021-edge159-manual-high.json` |
| 5 | `m1-mbp2021-safari186-switch-low.json` | `m1-mbp2021-edge159-switch-low.json` |
| 6 | `m1-mbp2021-safari186-display-high.json` | `m1-mbp2021-edge159-display-high.json` |

两个浏览器各跑一遍，共 12 份；同一浏览器六份放同一文件夹，最后整包回传。

## 3. 跑完怎么检查（10 秒版）

每个 JSON 先看这几个字段：

- `version` = `m0-bench-4`、`mode` 与场景一致、`durationSeconds` 与 URL 一致；
- `tier / tierAtStart / tierAtEnd`：entry 三条的 `tier` / `tierAtStart` 应分别等于 URL 的 high / mid / low（若 `tierAtEnd` 更低且 `tierEvents` 出现 `watchdog`，属有效自动降档结果）；manual 应为 high 起、high 收；switch 的 `tierAtStart` 为 low；
- `firstInteractiveMs` 为数字且 **≥ `prewarmMs`**（新口径：导航开始 → 资产加载 + 三档预热后的首帧）；
- `stats.raw.frames > 0`、`stats.steady.frames > 0`，`framesMs.length === framesTier.length`；
- `softwareRasterizer` 应为 `false`，`note` 写「硬件渲染」；若 `true`，该份作废重跑；
- `watchdogEnabled`：entry 为 `true`，manual / switch / display 为 `false`。
- Safari 不提供 `performance.memory`，`heapSeries` 为空、`heapSummary` 为 `null` 属正常；Edge 应有数值。两类浏览器都请保留 `userAgent`。

分场景：

| 场景 | 重点字段 | 期望 |
|------|----------|------|
| entry | `firstInteractiveMs` / `prewarmMs` / `tierAtStart` / `tierAtEnd` | 首帧时间 ≥ 预热耗时；`tierAtStart` 等于 URL；若出现 watchdog 降档，`tierAtEnd` 更低也算有效 |
| manual | `segments[].switch.applyMs`、`segments[].switch.firstFrameMs`、`tierEvents` | 4 段 high/mid/low/high；3 条 `source=manual`；每段带 applyMs |
| switch | `segments[].switch.applyMs` / `firstFrameMs` | 6 段 low/high 交替；5 次切档都有 applyMs；`source=bench` 5 条 |
| display | `segments[].label` / `segments[].transitionMs` | 5 段依次为 `standard-before`、`display-panorama`、`display-closeup-500m`、`display-panorama-return`、`standard-after`；后四段有 transitionMs |

## 4. 已知项怎么回答

- **Edge 切档 11–22ms**：看 `switch` 的 `segments[1..5].switch.applyMs`（同步切档耗时）和 `firstFrameMs`（切档后首帧）；`manual` 的 3 段可交叉验证。若 Safari/Edge 明显超出 11–22ms，把对应两段数字和 `userAgent` 一起回传。
- **Safari 第 9 桶一次 103ms**：该结论来自原有 10 分钟 long 跑，不在本次 10 分钟套餐内。需要复核旧结论时再单独跑一次 `http://localhost:5173/?bench=1&mode=long&seconds=600&tier=high`，看 `buckets[8].stats.max`（9 号桶，540–600s）与 `.longFrames`；long 模式本次未改动。
- `firstInteractiveMs` 若异常小（接近 `prewarmMs`）或为 `null`，先确认跑的是本补丁版本（面板显示「首帧（资产+预热后）」），再检查是否在加载完成前刷新过页面。

## 5. 回传

把 `bench-2026/` 整个文件夹（12 份 JSON）+ 机器型号 / 芯片 / 浏览器完整版本号发回。性能结论以真机 JSON 为准；本补丁在 SwiftShader 下的自测只验证「六条都能跑完、字段齐全」，数字不作依据。
