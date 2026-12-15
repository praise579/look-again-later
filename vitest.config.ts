import { defineConfig } from 'vitest/config';

// 纯逻辑测试：跑在 jsdom 里。
// 几何测试（*.browser.test.ts）必须排除——jsdom 没有 caretPositionFromPoint、
// elementFromPoint、Range.getBoundingClientRect，尺寸恒为 0。
// 那些在 vitest.browser.config.ts 里跑真实浏览器。
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
    exclude: ['test/**/*.browser.test.ts', 'node_modules/**'],
  },
});
