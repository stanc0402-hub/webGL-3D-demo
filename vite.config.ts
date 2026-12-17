import { defineConfig } from 'vitest/config';

export default defineConfig({
  // GitHub Pages 子路径由 VITE_BASE 控制，本地 dev / build 默认 '/'
  base: process.env.VITE_BASE || '/',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    // 单元测试覆盖 src 与构建脚本；Playwright 的 tests/ 目录单独跑
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    environment: 'node',
  },
});
