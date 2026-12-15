// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';

// 构建产物的契约测试：这些是 MV3 加载的硬前提，
// 破坏了扩展会静默不工作（例如 ESM 泄漏只在运行时炸）。
//
// 指定 node 环境：jsdom 下 import.meta.url 是 http://localhost/ 形式，
// 解析不出文件路径。
const dist = new URL('../dist/', import.meta.url);

describe('构建产物', () => {
  it('产出 content.js 与 manifest.json', () => {
    expect(existsSync(new URL('content.js', dist))).toBe(true);
    expect(existsSync(new URL('manifest.json', dist))).toBe(true);
  });

  it('content.js 是 IIFE，不含 ESM 语句', () => {
    const code = readFileSync(new URL('content.js', dist), 'utf8');
    expect(code).not.toMatch(/^\s*(import|export)\s/m);
    expect(code.trimStart()).toMatch(/^\(function\s*\(/);
  });

  it('content.js 写入注入标记，供 scripts/verify-inject.mjs 读取', () => {
    const code = readFileSync(new URL('content.js', dist), 'utf8');
    expect(code).toContain('lalInjected');
  });

  it('manifest 指向 content.js 且以 document_start 注入', () => {
    const manifest = JSON.parse(readFileSync(new URL('manifest.json', dist), 'utf8'));
    const [script] = manifest.content_scripts;
    expect(script.js).toEqual(['content.js']);
    expect(script.run_at).toBe('document_start');
  });
});
