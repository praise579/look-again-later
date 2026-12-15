import { defineConfig } from 'vite';

// MV3 的 content_scripts 不能是 ES module（manifest 里 type:"module" 静默失效，
// 运行时才炸 import），所以必须出 IIFE 单文件，文件名固定供 manifest 引用。
export default defineConfig({
  build: {
    rollupOptions: {
      input: 'src/content.ts',
      output: { format: 'iife', entryFileNames: 'content.js' },
    },
  },
});
