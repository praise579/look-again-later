import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// 几何测试：jsdom 里 caretPositionFromPoint / elementFromPoint /
// Range.getBoundingClientRect 全都不存在，所有尺寸恒为 0，
// 所以锚点算法的几何部分只能在真实浏览器里跑。
//
// 浏览器装在仓库内（.playwright/），因为本机 ~/Library/Caches 不可写：
//   PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright" npx playwright install chromium
export default defineConfig({
  test: {
    include: ['test/**/*.browser.test.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
});
