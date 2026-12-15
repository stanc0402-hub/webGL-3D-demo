import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';

/**
 * 优先用系统 Chrome/Chromium 的可执行文件（CI 沙箱里通常已装好），否则回退到 Playwright 自带浏览器。
 * 注意：部分环境的 /usr/local/bin/chromium 只是启动器包装脚本，不能直接作为 executablePath，
 * 因此这里优先找 /opt/google/chrome/chrome 这类真实二进制。可用 CHROMIUM_PATH 覆盖。
 */
const candidates = [
  process.env.CHROMIUM_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
];
const executablePath = candidates.find(
  (candidate): candidate is string => Boolean(candidate) && existsSync(candidate as string),
);

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5173',
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: [
        // 无 GPU 的环境走 SwiftShader 软件光栅，保证 WebGL2 可用
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--no-sandbox',
      ],
    },
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 90_000,
  },
});
