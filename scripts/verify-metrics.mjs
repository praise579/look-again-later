// 验证指标页在扩展内可用：能打开、能读到真实样本、只读。
//
// 用法：npm run verify:metrics
//
// 与 verify-harness 的区别：那个测对照页（dev server 下的 localStorage），
// 这个测打包进扩展的 options_page（chrome-extension:// 协议下的 chrome.storage）。
//
// 用 Playwright 驱动（本机 CDP 在导航后 Runtime.evaluate 会长期超时）。
// 扩展 id 从 Target.getTargets 里的 chrome-extension:// target 推出来。

import { chromium } from 'playwright';
import { existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extPath = `${repoRoot}dist`;

if (!existsSync(`${extPath}/metrics.html`)) {
  console.error('未找到 dist/metrics.html，请先 npm run build');
  process.exit(2);
}

function findChromeForTesting() {
  if (process.env.CFT_PATH) return process.env.CFT_PATH;
  const root = `${repoRoot}.browsers/chrome`;
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root)) {
    const candidate = `${root}/${dir}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const CFT = findChromeForTesting();
if (!CFT) {
  console.error('未找到 Chrome for Testing。设置 CFT_PATH 或先下载。');
  process.exit(2);
}

const html = `<!doctype html><meta charset="utf-8"><title>metrics fixture</title>
<style>body{margin:0;font:16px/1.5 sans-serif}p{margin:0 0 24px}</style>
${Array.from({ length: 60 }, (_, i) =>
  `<p id="p${i}">第 ${i} 段。${'这是一段用于产生指标的正文内容。'.repeat(4)}</p>`).join('\n')}`;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
const FIXTURE_PORT = Number(process.env.FIXTURE_PORT ?? 8799);
await new Promise((r, rej) => {
  server.once('error', rej);
  server.listen(FIXTURE_PORT, '127.0.0.1', r);
});
const fixtureUrl = `http://127.0.0.1:${FIXTURE_PORT}/page.html`;

// 用 Playwright 而不是手写 CDP：本机 CDP 在导航后 Runtime.evaluate
// 会长期超时（docs/research/local-verification-env.md 已记录）。
// Playwright 的 chromium 支持 --load-extension。
//
// 扩展 id：Playwright 加载未打包扩展时，id 由扩展目录的绝对路径决定
// （Chrome 的确定性规则）。这里直接问 Chrome：打开一个 content script
// 注入过的页面，从 chrome.runtime 拿不到（隔离世界），
// 所以改用 CDP 的 Extensions.loadUnpacked 在同一个 profile 上二次加载，
// 拿到 id 后直接用 chrome-extension:// 打开指标页。
const profile = mkdtempSync(join(tmpdir(), 'lal-metrics-'));
const browser = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath: CFT,
  viewport: { width: 1280, height: 800 },
  args: [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`,
  ],
});

// 未打包扩展的 id 由扩展目录的绝对路径确定性派生：
// sha256(路径) 的前 32 个 hex 字符，把 0-f 映射到 a-p。
// 这比从 target 列表推可靠——本扩展没有 service worker，
// Target.getTargets 里不会有 chrome-extension:// target。
function unpackedExtensionId(dir) {
  const hex = createHash('sha256').update(dir).digest('hex').slice(0, 32);
  return [...hex].map(c => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

const extId = unpackedExtensionId(extPath);

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  const page = browser.pages()[0] ?? (await browser.newPage());

  // --- 1. 制造一次恢复 + 主动滚动 ---
  await page.goto(fixtureUrl, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    document.getElementById('p30').scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(1500);
  await page.close();

  const page2 = await browser.newPage();
  await page2.goto(fixtureUrl, { waitUntil: 'load', timeout: 30000 });
  await page2.waitForTimeout(2500);

  const scrollY = await page2.evaluate(() => Math.round(window.scrollY));
  report('重开后已恢复到原位', scrollY > 100, `scrollY=${scrollY}`);

  await page2.evaluate(() => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
  });
  await page2.waitForTimeout(800);

  report('拿到扩展 id', Boolean(extId), extId ?? '未拿到（可能没有 service worker target）');

  // --- 2. 打开扩展内的指标页 ---
  if (extId) {
    const mpage = await browser.newPage();
    const errors = [];
    mpage.on('pageerror', e => errors.push(e.message));
    await mpage.goto(`chrome-extension://${extId}/metrics.html`, { waitUntil: 'load', timeout: 20000 });
    await mpage.waitForTimeout(1500);

    const text = await mpage.evaluate(() => document.body.textContent ?? '');
    report('指标页能在扩展内打开', errors.length === 0 && text.includes('再定向时间'), errors[0] ?? '');

    const count = await mpage.evaluate(() =>
      document.getElementById('count')?.textContent ?? '—');
    report('指标页读到真实样本（非假空态）', count !== '—' && count !== '0', `样本数=${count}`);

    const hasTable = await mpage.evaluate(() => Boolean(document.querySelector('table')));
    report('指标页渲染出样本表', hasTable, '');

    const buttons = await mpage.evaluate(() =>
      [...document.querySelectorAll('button')].map(b => b.textContent?.trim()));
    report('指标页只有一个清空按钮（只读）', buttons.length === 1, `按钮：${buttons.join('/')}`);

    await mpage.close();
  }
} catch (err) {
  console.error(`\n执行失败：${err.message}`);
  results.push({ name: '执行未中断', ok: false });
} finally {
  await browser.close().catch(() => {});
  server.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
