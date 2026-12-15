import { startApp } from './app';

const canvas = document.querySelector<HTMLCanvasElement>('#scene-canvas');
const statusEl = document.querySelector<HTMLElement>('#hud-status');

if (!canvas) {
  throw new Error('页面缺少 #scene-canvas');
}

startApp(canvas).catch((error: unknown) => {
  console.error('[app] 初始化失败', error);
  if (statusEl) statusEl.textContent = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
});
