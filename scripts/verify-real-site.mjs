// 在真实文档站上验证：滚到某章中段 → 关标签 → 重开同一 URL → 是否回到原位。
//
// 用法：node scripts/verify-real-site.mjs [url]
// 默认用 hello-agents.datawhale.cc（docsify，hash 路由）。

import { chromium } from 'playwright';
import { existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extPath = `${repoRoot}dist`;
if (!existsSync(`${extPath}/manifest.json`)) {
  console.error('未找到 dist/manifest.json，请先 npm run build');
  process.exit(2);
}

function findChromeForTesting() {
  if (process.env.CFT_PATH) return process.env.CFT_PATH;
  const root = `${repoRoot}.browsers/chrome`;
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root).filter(d => !d.startsWith('.'))) {
    const c = `${root}/${dir}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
    if (existsSync(c)) return c;
  }
  return null;
}

const CFT = findChromeForTesting();
if (!CFT) {
  console.error('未找到 Chrome for Testing。设置 CFT_PATH 或先下载。');
  process.exit(2);
}

const targetUrl = process.argv[2]
  ?? 'https://hello-agents.datawhale.cc/#/./chapter4/%E7%AC%AC%E5%9B%9B%E7%AB%A0%20%E6%99%BA%E8%83%BD%E4%BD%93%E7%BB%8F%E5%85%B8%E8%8C%83%E5%BC%8F%E6%9E%84%E5%BB%BA';

const profile = mkdtempSync(join(tmpdir(), 'lal-real-'));
const launch = () => chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath: CFT,
  viewport: { width: 1280, height: 800 },
  args: [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`,
  ],
});

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

let ctx = await launch();
try {
  // --- 1. 滚到章节中段，等存储落地 ---
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(targetUrl, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(3500);

  await page.evaluate(() => {
    window.scrollTo(0, Math.round(document.documentElement.scrollHeight * 0.45));
  });
  await page.waitForTimeout(2500);

  const before = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    docHeight: document.documentElement.scrollHeight,
    href: location.href,
    saved: document.documentElement.dataset.lalSaved ?? '',
    log: document.documentElement.dataset.lalLog ?? '',
  }));

  const savedAnchor = before.saved ? JSON.parse(before.saved).anchor : null;
  report('阅读时已保存锚点', Boolean(savedAnchor),
    `tag=${savedAnchor?.tag}, id=${savedAnchor?.id ?? 'null'}, scrollY=${before.scrollY}, docHeight=${before.docHeight}`);

  await page.close();
  await ctx.close();

  // --- 2. 重开同一 URL ---
  ctx = await launch();
  page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(targetUrl, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(5000);

  const after = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    docHeight: document.documentElement.scrollHeight,
    hint: document.querySelectorAll('.lal-hint').length,
    cue: document.querySelectorAll('.lal-cue').length,
    log: document.documentElement.dataset.lalLog ?? '',
  }));

  report('重开后页面高度一致（是同一章）',
    Math.abs(after.docHeight - before.docHeight) < 500,
    `${before.docHeight} → ${after.docHeight}`);

  report('重开后恢复到原位置',
    Math.abs(after.scrollY - before.scrollY) < 150 && after.hint === 0,
    `scrollY ${before.scrollY} → ${after.scrollY}, hint=${after.hint}`);

  if (after.scrollY === 0 || after.hint > 0) {
    console.log('\n=== 恢复日志（尾部）===');
    console.log(after.log.split('\n').slice(-10).join('\n'));
  }
} finally {
  await ctx.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
