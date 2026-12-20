import { defineConfig } from 'vite';

// 对照页与指标页的开发服务器。
//
// 用 vite dev 服务而不是 file://：
// - content script 默认不注入 file://，每次都要手动勾"允许访问文件网址"
// - localhost 是真实 http 环境，更接近文档站
//
// 与 vite.config.ts（扩展产物构建）分开：那个是单入口 IIFE，
// 这个是普通的页面应用，可以多入口、可以用 ESM。
export default defineConfig({
  root: 'harness',
  server: {
    port: 5178,
    strictPort: true,
  },
  build: {
    outDir: '../dist-harness',
    emptyOutDir: true,
  },
});
