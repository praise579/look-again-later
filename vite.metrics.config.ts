import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 指标页构建：作为扩展的 options_page 打进 dist/。
//
// 与 vite.config.ts 分开，因为那个是单入口 IIFE（content/probe），
// 这个是普通页面（可以多模块、ESM）。
//
// 与 vite.harness.config.ts 也分开：那个只服务对照页的自测，
// 产物是给本地 dev server 看的；这里产出的是要随扩展发布的页面。
export default defineConfig({
  root: 'harness',
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: false,
    rollupOptions: {
      input: resolve(import.meta.dirname, 'harness/metrics.html'),
      output: {
        entryFileNames: 'metrics.js',
        chunkFileNames: 'metrics-[hash].js',
        assetFileNames: 'metrics-[hash][extname]',
      },
    },
  },
});
