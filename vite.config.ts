import { defineConfig } from 'vite';

// MV3 的 content_scripts 不能是 ES module（manifest 里 type:"module"
// 静默失效，运行时才炸 import），必须出 IIFE。
//
// iife 不接受多入口（实测 rollup 直接报错），而我们需要两个产物：
// content.js 跑隔离世界，probe.js 跑主世界拦 SPA 路由。
// 所以用 ENTRY 环境变量分别构建两次，见 package.json 的 build 脚本。
const entry = process.env.ENTRY ?? 'content';

export default defineConfig({
  build: {
    rollupOptions: {
      input: `src/${entry}.ts`,
      output: {
        format: 'iife',
        entryFileNames: `${entry}.js`,
      },
    },
  },
});
