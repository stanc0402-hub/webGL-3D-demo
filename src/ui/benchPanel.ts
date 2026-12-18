import type { BenchMode, BenchResult } from '../perf/bench';

/**
 * 基准结果面板：进度 + 统计 + 「复制 JSON」「下载 JSON」两个出口。
 * pose / cycle / long 共用同一面板，按 mode 追加分段 / 桶 / heap 行。
 */

export interface BenchPanel {
  setRunning(progress: number, tier: string, mode?: BenchMode): void;
  setResult(result: BenchResult): void;
  dispose(): void;
}

const MODE_LABEL: Readonly<Record<BenchMode, string>> = {
  pose: '三机位',
  cycle: '切档循环',
  long: '长跑',
  entry: 'URL 直进',
  manual: '手动切档',
  switch: '低↔高切档',
  display: '展示模式',
};

export function createBenchPanel(): BenchPanel {
  const root = document.querySelector<HTMLElement>('#bench-panel');
  if (!root) throw new Error('缺少基准面板容器 #bench-panel');

  root.hidden = false;
  root.innerHTML = `
    <header class="bench__head">
      <h2 class="bench__title">基准模式</h2>
      <span class="bench__state" data-bench="state">采集中</span>
    </header>
    <p class="bench__progress" data-bench="progress">0.0s</p>
    <dl class="bench__metrics" data-bench="metrics"></dl>
    <p class="bench__note" data-bench="note"></p>
    <div class="bench__actions">
      <button type="button" class="bench__button" data-bench="copy">复制 JSON</button>
      <button type="button" class="bench__button" data-bench="download">下载 JSON</button>
    </div>
  `;

  const stateEl = root.querySelector<HTMLElement>('[data-bench="state"]');
  const progressEl = root.querySelector<HTMLElement>('[data-bench="progress"]');
  const metricsEl = root.querySelector<HTMLElement>('[data-bench="metrics"]');
  const noteEl = root.querySelector<HTMLElement>('[data-bench="note"]');
  const copyButton = root.querySelector<HTMLButtonElement>('[data-bench="copy"]');
  const downloadButton = root.querySelector<HTMLButtonElement>('[data-bench="download"]');

  let result: BenchResult | null = null;

  function setProgress(progress: number, tier: string): void {
    if (progressEl) {
      progressEl.textContent = `${(Math.max(0, Math.min(1, progress)) * 100).toFixed(0)}% · ${tier}`;
    }
  }

  function render(result: BenchResult): void {
    const { raw, steady, warmup } = result.stats;
    const over = result.budget.checks.filter((check) => !check.pass);
    const changes =
      result.tierEvents.length === 0
        ? '无'
        : result.tierEvents
            .map(
              (event) =>
                `${event.source === 'manual' ? '手动' : event.source === 'watchdog' ? '看门狗' : '基准'} ${event.from}→${event.to}` +
                (event.windowP95 === null ? '' : ` @${event.windowP95}ms`),
            )
            .join(' / ');

    const rows: [string, string][] = [
      ['模式', `${MODE_LABEL[result.mode]}（${result.mode}）`],
      ['帧数 raw / steady', `${raw.frames} / ${steady.frames}`],
      ['P50 / P95 / P99（steady）', `${steady.p50} / ${steady.p95} / ${steady.p99} ms`],
      ['P95 / P99（raw）', `${raw.p95} / ${raw.p99} ms`],
      ['最长帧 raw / steady', `${raw.max} / ${steady.max} ms`],
      ['>100ms 卡顿帧（steady）', `${steady.longFrames}`],
      ['预热帧', `${warmup.frames} 帧 · 最长 ${warmup.maxFrameMs} ms`],
      ['平均 FPS（steady）', `${steady.avgFps}`],
      [
        'draw call（steady）',
        `${result.rendererStats.avgDrawCalls}（峰值 ${result.rendererStats.maxDrawCalls}）`,
      ],
      [
        '三角形（steady）',
        `${result.rendererStats.avgTriangles}（峰值 ${result.rendererStats.maxTriangles}）`,
      ],
      [
        `预算（steady 峰值 · ${result.budget.tier}）`,
        result.budget.pass ? '全部通过' : `超限：${over.map((c) => c.label).join(' / ')}`,
      ],
      [
        'JS heap 首 / 尾 / 斜率',
        result.heapSummary
          ? `${result.heapSummary.firstMB} → ${result.heapSummary.lastMB} MB（${result.heapSummary.deltaMB >= 0 ? '+' : ''}${result.heapSummary.deltaMB}MB，${result.heapSummary.slopeMBPerMinute ?? '—'} MB/min）`
          : '不可用',
      ],
      ['GPU', `${result.gpu.vendor} · ${result.gpu.renderer}`],
      [
        '画布 / DPR',
        `${result.viewport.width}×${result.viewport.height} · canvas ${result.viewport.canvasWidth}×${result.viewport.canvasHeight} · DPR ${result.devicePixelRatio}→${result.viewport.renderPixelRatio}`,
      ],
      [
        '首帧（资产+预热后）',
        result.firstInteractiveMs === null ? '—' : `${result.firstInteractiveMs} ms`,
      ],
      ['预热耗时', `${result.prewarmMs} ms`],
      ['档位', `${result.tierAtStart} → ${result.tierAtEnd}`],
      ['切档事件', changes],
    ];

    if (result.segments.length > 0) {
      for (const segment of result.segments) {
        const switchText = segment.switch
          ? `切档 ${segment.switch.from}→${segment.switch.to} · apply ${segment.switch.applyMs}ms · 首帧 ${segment.switch.firstFrameMs ?? '—'}ms`
          : segment.transitionMs !== undefined
            ? `阶段切换 ${segment.transitionMs}ms`
            : '首段（无切档）';
        rows.push([
          `段 ${segment.index + 1} · ${segment.label ?? segment.tier}`,
          `P95 ${segment.stats.steady.p95}ms · >100ms ${segment.stats.steady.longFrames} · draw ${segment.rendererStats.avgDrawCalls} · ${switchText}`,
        ]);
      }
    }

    if (result.mode === 'long') {
      const drift = result.drift;
      rows.push([
        'P95 桶',
        `${result.buckets.length} 个 · ${drift ? `首 ${drift.firstP95} → 末 ${drift.lastP95}ms（${drift.drifted ? '漂移' : '稳定'}）` : '样本不足'}`,
      ]);
      rows.push([
        '桶内最长帧',
        result.buckets.map((bucket) => bucket.stats.max).join(' / ') || '—',
      ]);
    }
    if (metricsEl) {
      metricsEl.textContent = '';
      for (const [label, value] of rows) {
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        metricsEl.append(dt, dd);
      }
    }
    if (noteEl) noteEl.textContent = result.note;
    stateEl && (stateEl.textContent = '完成');
    copyButton && (copyButton.disabled = false);
    downloadButton && (downloadButton.disabled = false);
  }

  async function copyJson(): Promise<void> {
    if (!result) return;
    const text = JSON.stringify(result, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      if (copyButton) copyButton.textContent = '已复制';
    } catch {
      // 剪贴板不可用时退化成选中文本
      const area = document.createElement('textarea');
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      if (copyButton) copyButton.textContent = '已复制';
    }
  }

  function downloadJson(): void {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `m0-bench-${result.mode}-${result.tierAtStart}-${Date.now()}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  copyButton?.addEventListener('click', copyJson);
  downloadButton?.addEventListener('click', downloadJson);
  copyButton && (copyButton.disabled = true);
  downloadButton && (downloadButton.disabled = true);

  return {
    setRunning(progress: number, tier: string, mode?: BenchMode): void {
      result = null;
      stateEl && (stateEl.textContent = `采集中${mode ? ` · ${MODE_LABEL[mode]}` : ''}`);
      setProgress(progress, tier);
    },
    setResult(next: BenchResult): void {
      result = next;
      setProgress(1, next.tierAtEnd);
      render(next);
    },
    dispose(): void {
      copyButton?.removeEventListener('click', copyJson);
      downloadButton?.removeEventListener('click', downloadJson);
      root.hidden = true;
      root.innerHTML = '';
    },
  };
}
