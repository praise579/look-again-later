// 端到端验证存储层：滚动 → 触发卸载 → 重开 → 取回。
//
// 用法：node scripts/verify-storage.mjs
//
// 覆盖 docs/specs/mvp.md 的 feat/03 验收：正常关标签页、崩溃、
// 浏览器重启三种情况下位置都能取回。
//
// 用 Playwright 的持久化 context：崩溃与重启靠关闭整个 context 再重开，
// 共享同一个 user-data-dir 来模拟"浏览器重启后 localStorage 还在"。

import { chromium } from 'playwright';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const extPath = `${repoRoot}dist`;

if (!existsSync(`${extPath}/manifest.json`)) {
  console.error('未找到 dist/manifest.json，请先 npm run build');
  process.exit(2);
}

const userDataDir = mkdtempSync(join(tmpdir(), 'lal-store-'));

// 一个够长的测试页，保证能滚出有意义的位置
const html = `<!doctype html><meta charset="utf-8"><title>LAL storage</title>
<style>body{margin:0;font:16px/1.5 sans-serif}p{margin:0 0 24px}</style>
${Array.from({ length: 120 }, (_, i) =>
  `<p id="p${i}">第 ${i} 段。${'这是一段用于测量阅读位置的正文内容。'.repeat(4)}</p>`,
).join('\n')}`;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
const PORT = Number(process.env.FIXTURE_PORT ?? 8771);
await new Promise((r, rej) => {
  server.once('error', rej);
  server.listen(PORT, '127.0.0.1', r);
});
const url = `http://127.0.0.1:${PORT}/page.html`;

// 必须用 Chrome for Testing：Playwright 自带的 chromium 会忽略
// --load-extension（实测 injected 为 null），扩展根本不加载。
//
// 优先用 CFT_PATH；否则在 .browsers/ 下自动找，避免把版本号写死。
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
  console.error('未找到 Chrome for Testing。设置 CFT_PATH，或先下载：\n  npx @puppeteer/browsers install chrome@stable --path .browsers');
  process.exit(2);
}

async function launch() {
  return chromium.launchPersistentContext(userDataDir, {
    headless: true,
    executablePath: CFT,
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
    ],
  });
}

/** 滚到页面中部，等节流写盘 */
async function scrollAndSettle(page) {
  await page.evaluate(() => {
    window.scrollTo(0, Math.round(document.body.scrollHeight * 0.4));
  });
  await page.waitForTimeout(1200);
}

/**
 * 读回已存的位置。
 * content script 在隔离世界，页面的 evaluate 看不到它的 window 属性，
 * 所以数据由 content script 写到 DOM 的 data-lal-saved 上（两个世界共享）。
 */
async function readSaved(page) {
  // 不要在这里制造滚动：新页面加载后滚动会把页首位置写进存储，
  // 反而覆盖掉要验证的数据。dataset.lalSaved 由 content script 在
  // 每次持久化后自己刷新，等它写好即可。
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const raw = document.documentElement.dataset.lalSaved;
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      return v?.anchor ? { savedAt: v.savedAt, anchor: v.anchor } : null;
    } catch {
      return null;
    }
  });
}

const results = [];

function report(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// --- 场景 1：正常关标签页（触发 pagehide / visibilitychange） ---
{
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(800);
  await scrollAndSettle(page);

  const before = await readSaved(page);
  const scrollY = await page.evaluate(() => Math.round(window.scrollY));

  // 关掉标签页 → 触发卸载事件
  await page.close();
  await ctx.close();

  // 重开，确认 localStorage 里的数据还在
  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page2.waitForTimeout(600);
  const after = await readSaved(page2);
  await ctx2.close();

  report(
    '正常关标签页后位置可取回（同一段）',
    Boolean(before?.anchor?.id) && before?.anchor?.id === after?.anchor?.id,
    `滚动到 ${scrollY}px，前后 anchor.id: ${before?.anchor?.id ?? 'null'} → ${after?.anchor?.id ?? 'null'}`,
  );
}

// --- 场景 2：崩溃（进程被杀，来不及触发卸载事件） ---
{
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(800);
  await scrollAndSettle(page);

  // 崩溃前主存储应该已经有数据（滚动中每 500ms 异步写）
  const before = await readSaved(page);
  report(
    '崩溃前主存储已写入（滚动中异步持久化）',
    Boolean(before?.anchor),
    `savedAt=${before?.savedAt ?? 'null'}`,
  );

  // 关键：清掉 localStorage 的保命键，让后续只能靠 chrome.storage.local。
  // 否则保命写会掩盖主存储的失败，这条用例就测不出东西。
  const cleared = await page.evaluate(() => {
    const before = Object.keys(localStorage).filter(k => k.startsWith('lal:r:')).length;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith('lal:r:')) localStorage.removeItem(k);
    }
    return before;
  });
  report('崩溃前已清除保命写（隔离主存储）', cleared > 0, `清除 ${cleared} 个键`);

  // 模拟崩溃：直接杀掉浏览器进程，不给卸载事件机会
  const browser = ctx.browser();
  const proc = browser?.process?.();
  if (proc) proc.kill('SIGKILL');
  await ctx.close().catch(() => {});

  // 重开确认 chrome.storage.local 的数据还在
  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page2.waitForTimeout(600);
  const after = await readSaved(page2);
  await ctx2.close();

  report(
    '崩溃后取回同一段（仅靠 chrome.storage.local）',
    Boolean(before?.anchor?.id) && before?.anchor?.id === after?.anchor?.id,
    `前后 anchor.id: ${before?.anchor?.id ?? 'null'} → ${after?.anchor?.id ?? 'null'}`,
  );
}

// --- 场景 3：浏览器重启 ---
{
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(800);
  await scrollAndSettle(page);
  const before3 = await readSaved(page);

  // 直接关页面与 context：会触发卸载写，保命数据保留。
  // 这条用例验证的是"重启后能取回同一段"，不区分数据来自哪一层
  // （"只靠主存储"由崩溃用例负责，那条用 SIGKILL 拿不到卸载机会）。
  // 不要在这里清保命键：清键本身要用一个页面，那个页面 close 时
  // 又会把保命键写回来，写入的是页首位置，反而污染结果。
  await page.close();
  await ctx.close();

  // 再开一次，模拟用户重启浏览器后回到同一页
  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page2.waitForTimeout(600);
  const after = await readSaved(page2);
  await ctx2.close();

  report(
    '浏览器重启后取回同一段',
    Boolean(before3?.anchor?.id) && before3?.anchor?.id === after?.anchor?.id,
    `前后 anchor.id: ${before3?.anchor?.id ?? 'null'} → ${after?.anchor?.id ?? 'null'}`,
  );
}

server.close();
rmSync(userDataDir, { recursive: true, force: true });

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
