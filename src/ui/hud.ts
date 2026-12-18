import { type QualityTier } from '../quality/quality';
import type { PerfSnapshot } from '../perf/api';
import { BUDGET_LIMITS, budgetsPass, evaluateBudgets, triangleBudget } from '../perf/budget';

export interface HudCityOption {
  id: string;
  nameZh: string;
}

export interface HudOptions {
  /** 可选城市；缺省时不渲染城市下拉 */
  cities?: readonly HudCityOption[];
  initialCity?: string;
  onCityChange?: (city: string) => void;
  onQualityChange: (tier: QualityTier) => void;
  onResetView: () => void;
  /** 建筑高亮开关 */
  onToggleHighlight: () => void;
  /** DOM 标签层开关（贴地路名不受影响） */
  onToggleLabels: () => void;
  /** 进入 / 退出展示模式 */
  onToggleDisplay: () => void;
}

export interface Hud {
  update(snapshot: PerfSnapshot): void;
  setTier(tier: QualityTier): void;
  setCity(city: string): void;
  setStatus(text: string): void;
  setReady(ready: boolean): void;
  dispose(): void;
}

interface MetricRow {
  key: string;
  label: string;
  format: (snapshot: PerfSnapshot) => string;
}

const ROWS: readonly MetricRow[] = [
  { key: 'fps', label: 'FPS 平均', format: (s) => `${s.fpsAvg}` },
  { key: 'p50', label: '帧时间 P50', format: (s) => `${s.frameMsP50} ms` },
  { key: 'p95', label: '帧时间 P95', format: (s) => `${s.frameMsP95} ms` },
  { key: 'max', label: '帧时间 Max', format: (s) => `${s.frameMsMax} ms` },
  {
    key: 'long',
    label: '>100ms 卡顿帧',
    format: (s) => `${s.longFrames}`,
  },
  {
    key: 'calls',
    label: 'Draw call',
    format: (s) => `${s.drawCalls} / ${BUDGET_LIMITS.drawCalls}`,
  },
  {
    key: 'tris',
    label: '三角形',
    format: (s) => {
      const limit = triangleBudget(s.tier);
      const actual = s.triangles >= 1000 ? `${(s.triangles / 1000).toFixed(1)}k` : `${s.triangles}`;
      return `${actual} / ${Math.round(limit / 1000)}k`;
    },
  },
  {
    key: 'budget',
    label: '预算判定',
    format: (s) => {
      const checks = evaluateBudgets({
        drawCalls: s.drawCalls,
        triangles: s.triangles,
        tier: s.tier,
        totalBytes: s.assets.totalBytes,
      });
      const over = checks.filter((check) => !check.pass);
      return budgetsPass(checks) ? '全部通过' : `超限：${over.map((c) => c.label).join(' / ')}`;
    },
  },
  {
    key: 'tti',
    label: '首帧（资产+预热后）',
    format: (s) => (s.firstInteractiveMs === null ? '—' : `${s.firstInteractiveMs} ms`),
  },
  {
    key: 'window',
    label: '采样窗口',
    format: (s) => `${(s.spanMs / 1000).toFixed(0)}s / ${s.windowMs / 1000}s`,
  },
  { key: 'dpr', label: 'DPR', format: (s) => `${s.dpr}` },
  { key: 'shadow', label: '阴影贴图', format: (s) => `${s.shadowMapSize}²` },
  { key: 'labels', label: '标签可见', format: (s) => `${s.labels.visible} / ${s.labels.cap}` },
  {
    key: 'layer',
    label: '标签层级',
    format: (s) =>
      `${s.labels.layer} · 地标${s.labels.landmark} 园${s.labels.park} 桥${s.labels.bridge} 片${s.labels.district}`,
  },
  {
    key: 'roadnames',
    label: '贴地路名',
    format: (s) =>
      `${s.roadNames.drawCalls} 次 draw · 单屏 ${s.roadNames.visible}/${s.roadNames.total} · ` +
      `图集 ${Math.round(s.roadNames.atlasBytes / 1024)}KB`,
  },
  {
    key: 'pick',
    label: '拾取耗时',
    format: (s) => (s.pick.lastMs === null ? '—' : `${s.pick.lastMs.toFixed(1)} ms`),
  },
  {
    key: 'selected',
    label: '选中建筑',
    format: (s) =>
      s.pick.selectedId === null
        ? '—'
        : `#${s.pick.selectedId}${s.pick.highlightEnabled ? '' : '（高亮关）'}`,
  },
  {
    key: 'flight',
    label: '飞到 POI',
    format: (s) => {
      if (s.flight.active) return '飞行中';
      if (s.flight.lastErrorM === null) return '—';
      return `终点误差 ${s.flight.lastErrorM.toFixed(2)} m`;
    },
  },
  {
    key: 'lod',
    label: 'LOD',
    format: (s) =>
      `地形 ${s.lod.activeNear}/${s.lod.activeFar} · 建筑 近${s.lod.building.activeNear}/远${s.lod.building.activeFar}`,
  },
  {
    key: 'camera',
    label: '相机 XZ',
    format: (s) => `${s.camera.targetX.toFixed(0)}, ${s.camera.targetZ.toFixed(0)}`,
  },
  {
    key: 'card',
    label: '开卡耗时',
    format: (s) => (s.card.lastOpenMs === null ? '—' : `${s.card.lastOpenMs.toFixed(1)} ms`),
  },
  { key: 'buildings', label: '建筑实例', format: (s) => `${s.renderedBuildings}` },
  {
    key: 'bytes',
    label: '资产体积',
    format: (s) =>
      `${(s.assets.totalBytes / 1024).toFixed(0)} KB / ${BUDGET_LIMITS.assetsBytes / 1024} KB`,
  },
  {
    key: 'layers',
    label: '图层',
    format: (s) => `道路 ${s.assets.layers.roads} / 公园 ${s.assets.layers.parks}`,
  },
  {
    key: 'dem',
    label: 'DEM 分辨率',
    format: (s) => {
      const tile = s.assets.dem[s.assets.activeDemLevel];
      return `${tile.gridSize}×${tile.gridSize}`;
    },
  },
];

export function createHud(options: HudOptions): Hud {
  const root = document.querySelector<HTMLElement>('#hud');
  const metricsRoot = document.querySelector<HTMLElement>('#hud-metrics');
  const statusEl = document.querySelector<HTMLElement>('#hud-status');
  const dotEl = document.querySelector<HTMLElement>('#hud-dot');
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-quality]'));
  const resetButton = document.querySelector<HTMLButtonElement>('#view-reset');
  const highlightButton = document.querySelector<HTMLButtonElement>('#highlight-toggle');
  const labelButton = document.querySelector<HTMLButtonElement>('#label-toggle');
  const displayButton = document.querySelector<HTMLButtonElement>('#display-toggle');
  const citySelect = document.querySelector<HTMLSelectElement>('#city-select');
  const valueEls = new Map<string, HTMLElement>();

  if (citySelect && options.cities && options.cities.length > 0) {
    citySelect.textContent = '';
    for (const city of options.cities) {
      const optionEl = document.createElement('option');
      optionEl.value = city.id;
      optionEl.textContent = city.nameZh;
      citySelect.append(optionEl);
    }
    citySelect.value = options.initialCity ?? options.cities[0].id;
  }

  if (metricsRoot) {
    metricsRoot.textContent = '';
    for (const row of ROWS) {
      const dt = document.createElement('dt');
      dt.textContent = row.label;

      const dd = document.createElement('dd');
      dd.textContent = '—';
      dd.dataset.metric = row.key;

      metricsRoot.append(dt, dd);
      valueEls.set(row.key, dd);
    }
  }

  const handleClick = (event: Event): void => {
    const button = event.currentTarget as HTMLButtonElement;
    const tier = button.dataset.quality;
    if (tier === 'high' || tier === 'mid' || tier === 'low') {
      options.onQualityChange(tier);
    }
  };

  for (const button of buttons) {
    button.addEventListener('click', handleClick);
  }

  const handleReset = (): void => options.onResetView();
  resetButton?.addEventListener('click', handleReset);

  const handleHighlightToggle = (): void => options.onToggleHighlight();
  highlightButton?.addEventListener('click', handleHighlightToggle);

  const handleLabelToggle = (): void => options.onToggleLabels();
  labelButton?.addEventListener('click', handleLabelToggle);

  const handleDisplayToggle = (): void => options.onToggleDisplay();
  displayButton?.addEventListener('click', handleDisplayToggle);

  const handleCityChange = (): void => {
    if (citySelect?.value) options.onCityChange?.(citySelect.value);
  };
  citySelect?.addEventListener('change', handleCityChange);

  function setCity(city: string): void {
    if (citySelect && citySelect.value !== city) citySelect.value = city;
  }

  function setTier(tier: QualityTier): void {
    for (const button of buttons) {
      const active = button.dataset.quality === tier;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    root?.setAttribute('data-tier', tier);
  }

  setTier('mid');

  return {
    update(snapshot: PerfSnapshot): void {
      for (const row of ROWS) {
        const el = valueEls.get(row.key);
        if (el) el.textContent = row.format(snapshot);
      }

      // 预算超限标红（不只在数字上体现）
      const checks = evaluateBudgets({
        drawCalls: snapshot.drawCalls,
        triangles: snapshot.triangles,
        tier: snapshot.tier,
        totalBytes: snapshot.assets.totalBytes,
      });
      for (const check of checks) {
        const el = valueEls.get(check.id);
        if (el) el.dataset.over = check.pass ? '0' : '1';
      }
      const allPass = budgetsPass(checks);
      root?.setAttribute('data-budget', allPass ? 'pass' : 'over');

      if (highlightButton) {
        highlightButton.setAttribute(
          'aria-pressed',
          snapshot.pick.highlightEnabled ? 'true' : 'false',
        );
        highlightButton.textContent = `建筑高亮：${snapshot.pick.highlightEnabled ? '开' : '关'}`;
      }
      if (labelButton) {
        labelButton.setAttribute('aria-pressed', snapshot.labels.enabled ? 'true' : 'false');
        labelButton.textContent = `标签层：${snapshot.labels.enabled ? '开' : '关'}`;
      }
    },
    setTier,
    setCity,
    setStatus(text: string): void {
      if (statusEl) statusEl.textContent = text;
    },
    setReady(ready: boolean): void {
      dotEl?.setAttribute('data-state', ready ? 'ready' : 'loading');
      if (ready) {
        document.documentElement.dataset.appReady = '1';
      } else {
        delete document.documentElement.dataset.appReady;
      }
    },
    dispose(): void {
      for (const button of buttons) button.removeEventListener('click', handleClick);
      resetButton?.removeEventListener('click', handleReset);
      highlightButton?.removeEventListener('click', handleHighlightToggle);
      labelButton?.removeEventListener('click', handleLabelToggle);
      displayButton?.removeEventListener('click', handleDisplayToggle);
      citySelect?.removeEventListener('change', handleCityChange);
    },
  };
}
