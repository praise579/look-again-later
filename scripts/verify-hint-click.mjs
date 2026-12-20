// 回归：侧栏目录与正文标题同名时，恢复必须成功。
//
// 症状来源：真实使用报告「重开后提示"上次读到「第八章 记忆与检索」-点击继续"，
// 点击后仍停留在首页」。
//
// 根因：标题无 id 时退回文本匹配，侧栏目录里也有同名标题，
// matches=2 → 原实现按"多处命中视为失败"返回 null → 提示条出现；
// 点击提示条再匹配一次，仍然 2 个 → 不跳转。
//
// 修法：多处命中时排除 fixed/sticky 容器里的那个（侧栏），
// 剩下唯一即命中；仍不唯一才失败。

import { chromium } from 'playwright';
import { existsSync, readdirSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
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

const chapters = ['第一章 概述', '第二章 基础', '第八章 记忆与检索', '第九章 总结'];
const body = chapters.map(t => `
  <h2>${t}</h2>
  ${Array.from({ length: 12 }, (_, j) =>
    `<p>${t} 的第 ${j} 段正文。${'这是一段用于测量阅读位置的正文内容。'.repeat(4)}</p>`).join('\n')}
`).join('\n');

// 关键：正文标题无 id，侧栏目录用同名 <h2>，且侧栏是 position:fixed
const html = `<!doctype html><meta charset="utf-8"><title>doc</title>
<style>
  body{margin:0;font:16px/1.5 sans-serif}
  nav{position:fixed;left:0;top:0;width:240px;height:100vh;overflow-y:auto;
      background:#f4f4f4;padding:12px;box-sizing:border-box}
  main{margin-left:260px;padding:20px}
  p{margin:0 0 24px} h2{margin:40px 0 12px}
</style>
<nav>${chapters.map(t => `<h2>${t}</h2>`).join('')}</nav>
<main>${body}</main>`;

const server = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
const PORT = Number(process.env.FIXTURE_PORT ?? 8807);
await new Promise((r, rej) => {
  server.once('error', rej);
  server.listen(PORT, '127.0.0.1', r);
});
const url = `http://127.0.0.1:${PORT}/page.html`;
const profile = mkdtempSync(join(tmpdir(), 'lal-hint-'));

async function launch() {
  return chromium.launchPersistentContext(profile, {
    headless: true,
    executablePath: CFT,
    viewport: { width: 1280, height: 800 },
    args: [
      `--disable-extensions-except=${extPath}`,
      `--load-extension=${extPath}`,
    ],
  });
}

const results = [];
function report(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

let ctx = await launch();
try {
  // --- 1. 把采样点落在正文「第八章」标题上 ---
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  await page.evaluate(() => {
    const h = [...document.querySelectorAll('main h2')][2];
    const target = window.innerHeight * 0.15;
    window.scrollTo(0, window.scrollY + h.getBoundingClientRect().top - target + 6);
  });
  await page.waitForTimeout(1800);

  const savedRaw = await page.evaluate(() =>
    document.documentElement.dataset.lalSaved ?? '');
  const saved = savedRaw ? JSON.parse(savedRaw).anchor : null;
  report('保存的锚点是标题且无 id',
    saved?.tag === 'H2' && saved?.id === null,
    `tag=${saved?.tag}, id=${saved?.id}, probe=${JSON.stringify(saved?.probe)}`);

  await page.close();
  await ctx.close();

  // --- 2. 重开：必须静默恢复，不能出提示条 ---
  ctx = await launch();
  page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForTimeout(4500);

  const state = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    hint: document.querySelectorAll('.lal-hint').length,
  }));

  report('重开后静默恢复，不出提示条',
    state.scrollY > 500 && state.hint === 0,
    `scrollY=${state.scrollY}, hint=${state.hint}`);

  const log = await page.evaluate(() =>
    document.documentElement.dataset.lalLog ?? '');
  report('日志显示多处命中已消歧',
    log.includes('排除浮动层后唯一'),
    log.split('\n').filter(l => l.includes('findBlock')).slice(-1)[0] ?? '(无 findBlock 日志)');
} finally {
  await ctx.close().catch(() => {});
  server.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
