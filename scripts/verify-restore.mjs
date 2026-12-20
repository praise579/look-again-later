// 端到端验证恢复：滚动 → 离开 → 重开 → 自动回到原位。
//
// 用法：npm run verify:restore
//
// 覆盖 docs/specs/mvp.md 的 feat/04 验收：
// - 静默恢复到同一段
// - 位置线索出现
// - hash 优先不恢复
// - 匹配失败时不跳转、只提示
// - SPA 路由变化时按新页面处理

import { chromium } from 'playwright';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';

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

const paragraphs = Array.from({ length: 120 }, (_, i) =>
  `<p id="p${i}">第 ${i} 段。${'这是一段用于测量阅读位置的正文内容。'.repeat(4)}</p>`,
);

const pageHtml = `<!doctype html><meta charset="utf-8"><title>LAL restore</title>
<style>body{margin:0;font:16px/1.5 sans-serif}p{margin:0 0 24px}</style>
${paragraphs.join('\n')}`;

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(pageHtml);
});
const PORT = Number(process.env.FIXTURE_PORT ?? 8781);
await new Promise((r, rej) => {
  server.once('error', rej);
  server.listen(PORT, '127.0.0.1', r);
});
const url = `http://127.0.0.1:${PORT}/page.html`;

// 每个场景用独立 profile 目录，但**同一场景内必须复用同一个目录**：
// chrome.storage.local 存在 profile 里，换目录就读不到上次的数据。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let scenarioDir = '';
function newScenario() {
  if (scenarioDir) rmSync(scenarioDir, { recursive: true, force: true });
  scenarioDir = mkdtempSync(join(tmpdir(), 'lal-restore-'));
}

async function launch() {
  const ctx = await chromium.launchPersistentContext(scenarioDir, {
    headless: true,
    executablePath: CFT,
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
    ],
  });
  return ctx;
}

/** 当前视口采样点上方的段落 id */
async function blockIdAtSample(page) {
  return page.evaluate(() => {
    const x = Math.round(window.innerWidth * 0.5);
    const y = Math.round(window.innerHeight * 0.15);
    const pos = document.caretPositionFromPoint?.(x, y);
    if (!pos) return null;
    let el = pos.offsetNode.nodeType === 1 ? pos.offsetNode : pos.offsetNode.parentElement;
    while (el && el.tagName !== 'P') el = el.parentElement;
    return el?.id ?? null;
  });
}

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// --- 场景 1：滚到某段，关掉，重开应静默回到同一段 ---
{
  newScenario();
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  await page.evaluate(() => {
    document.getElementById('p50').scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.15));
  });
  await page.waitForTimeout(1500);
  const before = await blockIdAtSample(page);

  await page.close();
  await ctx.close();

  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.goto(url, { waitUntil: 'load' });
  await page2.waitForTimeout(2500);
  const after = await blockIdAtSample(page2);

  report(
    '重开后静默恢复到同一段',
    Boolean(before) && before === after,
    `${before ?? 'null'} → ${after ?? 'null'}`,
  );

  const cueVisible = await page2.evaluate(() =>
    document.querySelectorAll('.lal-cue').length > 0,
  );
  report('恢复时画出位置线索', cueVisible, cueVisible ? '找到 .lal-cue' : '未找到');

  await ctx2.close();
}

// --- 场景 2：URL 带 hash 时不恢复 ---
{
  newScenario();
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  // 先存一个靠后的位置
  await page.evaluate(() => {
    document.getElementById('p60').scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(1500);
  await page.close();
  await ctx.close();

  // 带 hash 打开
  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.goto(`${url}#p5`, { waitUntil: 'load' });
  await page2.waitForTimeout(2000);
  const after = await blockIdAtSample(page2);
  const hashTop = await page2.evaluate(() =>
    Math.round(document.getElementById('p5').getBoundingClientRect().top),
  );

  // 浏览器把 #p5 滚到视口顶部，采样点在视口 15% 处，所以落在 p5 之后
  // 一两个段落是正常的。关键是"没有跳到已存的 p60"。
  report(
    'URL 带 hash 时 hash 优先，不恢复已存位置',
    hashTop === 0 && after !== 'p60',
    `#p5 的 top=${hashTop}，采样落在 ${after ?? 'null'}（已存的是 p60）`,
  );
  await ctx2.close();
}

// --- 场景 3：匹配失败时不跳转，只提示 ---
{
  newScenario();
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    document.getElementById('p70').scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(1500);
  await page.close();
  await ctx.close();

  // 重开但把页面内容全换掉：已存的 probe 一定匹配不上
  const ctx2 = await launch();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  await page2.route(url, route =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><meta charset="utf-8"><title>changed</title>
<style>body{margin:0;font:16px/1.5 sans-serif}p{margin:0 0 24px}</style>
${Array.from({ length: 120 }, (_, i) => `<p id="q${i}">完全不同的内容 ${i}。${'换了正文。'.repeat(10)}</p>`).join('\n')}`,
    }),
  );
  await page2.goto(url, { waitUntil: 'load' });
  await page2.waitForTimeout(4000);

  const scrollY = await page2.evaluate(() => Math.round(window.scrollY));
  const hasHint = await page2.evaluate(() => document.querySelectorAll('.lal-hint').length > 0);

  report(
    '匹配失败时不跳转（停在页首）',
    scrollY < 50,
    `scrollY=${scrollY}`,
  );
  report('匹配失败时给出提示', hasHint, hasHint ? '找到 .lal-hint' : '未找到');
  await ctx2.close();
}

// --- 场景 4：SPA 路由变化按新页面处理 ---
//
// 这个场景要证明两件互相独立的事，必须分开验：
// (a) 页面发起的 pushState 能被拦到（靠主世界 probe，隔离世界拦不到）
// (b) 路由切换时用**旧键**存旧页，新页不污染旧页的位置
//
// 关键设计：切到新页后**滚动新页**，制造一个"新键的锚点"。
// 如果实现用新键存旧页，旧键就会被新页的锚点覆盖，
// 切回旧页时恢复不到原位置——这样变异才抓得到。
{
  newScenario();
  const ctx = await launch();
  const page = ctx.pages()[0] ?? (await ctx.newPage());

  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(800);

  // 在 A 页滚到 p40
  await page.evaluate(() => {
    document.getElementById('p40').scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.15));
  });
  await page.waitForTimeout(1500);
  const beforeId = await blockIdAtSample(page);
  const beforeKey = await page.evaluate(() => location.href);

  // 页面侧发起 SPA 导航到 B 页
  await page.evaluate(() => {
    history.pushState({}, '', '?doc=other');
  });
  await page.waitForTimeout(600);

  // 在 B 页滚到很后面，制造一个与 A 页完全不同的位置
  await page.evaluate(() => {
    document.getElementById('p90').scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.15));
  });
  await page.waitForTimeout(1500);
  const bId = await blockIdAtSample(page);

  report(
    'SPA 新页记录了不同的位置',
    Boolean(bId) && bId !== beforeId,
    `A 页 ${beforeId ?? 'null'}，B 页 ${bId ?? 'null'}`,
  );

  // 切回 A 页：如果旧键被 B 页污染，会恢复到 p90 附近而不是 p40 附近
  await page.evaluate((oldHref) => {
    history.pushState({}, '', oldHref);
  }, beforeKey);
  await page.waitForTimeout(2500);
  const restoredId = await blockIdAtSample(page);

  report(
    'SPA 切回旧页时恢复原位置（旧键未被新页污染）',
    Boolean(beforeId) && restoredId === beforeId,
    `切走前 ${beforeId ?? 'null'} → 切回后 ${restoredId ?? 'null'}`,
  );

  await ctx.close();
}

server.close();
if (scenarioDir) rmSync(scenarioDir, { recursive: true, force: true });

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
