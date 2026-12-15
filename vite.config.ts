import { defineConfig } from 'vitest/config';

export default defineConfig({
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
    // 单元测试只跑 src 下的 *.test.ts，避免与 Playwright 的 tests/ 目录混跑
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
