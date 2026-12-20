// 跨章节恢复：在第八章读到 8.2.1，然后访问站点根。
//
// 用法：npm run verify:cross-chapter
//
// 期望：站点根上提示"上次读到 …"，点击后跳回第八章的原位置。
//
// 为什么不自动跳：从域名进来时用户可能就是想看首页，
// 自动跳走会违背意图。提示把决定权留给他。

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

const BASE = 'https://hello-agents.datawhale.cc/';
const CH8 = `${BASE}#/./chapter8/%E7%AC%AC%E5%85%AB%E7%AB%A0%20%E8%AE%B0%E5%BF%86%E4%B8%8E%E6%A3%80%E7%B4%A2`;

const profile = mkdtempSync(join(tmpdir(), 'lal-cross-'));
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
  // --- 1. 在第八章读到 8.2.1 附近 ---
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(CH8, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(4000);

  // 找到 8.2.1 标题并滚到它下面一点
  const scrolled = await page.evaluate(() => {
    const h = [...document.querySelectorAll('h1,h2,h3,h4')]
      .find(e => (e.textContent ?? '').includes('记忆系统的工作流程'));
    if (!h) return null;
    h.scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.2));
    return { text: (h.textContent ?? '').trim().slice(0, 40) };
  });
  await page.waitForTimeout(2500);

  const before = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    hash: location.hash,
    saved: document.documentElement.dataset.lalSaved ?? '',
  }));

  report('在第八章读到目标小节',
    Boolean(scrolled) && before.scrollY > 500,
    `${scrolled?.text ?? '未找到标题'}，scrollY=${before.scrollY}`);
  report('该位置已保存', before.saved.length > 0,
    before.saved ? JSON.parse(before.saved).anchor.probe.slice(0, 30) : '未保存');

  await page.close();
  await ctx.close();

  // --- 2. 访问站点根：期望回到原进度 ---
  ctx = await launch();
  page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(5000);

  const after = await page.evaluate(() => ({
    href: location.href,
    scrollY: Math.round(window.scrollY),
    hint: document.querySelectorAll('.lal-hint').length,
    hintText: document.querySelector('.lal-hint')?.textContent ?? '',
    log: document.documentElement.dataset.lalLog ?? '',
  }));

  // 设计选择：站点根上不自动跳（用户可能就是想看首页），只给提示。
  report('访问站点根后提示上次阅读位置',
    after.hint > 0 && after.hintText.includes('上次读到'),
    after.hintText.slice(0, 60));

  // 点击提示才跳过去
  if (after.hint > 0) {
    await page.evaluate(() => {
      document.querySelector('.lal-hint').click();
    });
    await page.waitForTimeout(4000);
    const jumped = await page.evaluate(() => ({
      href: location.href,
      scrollY: Math.round(window.scrollY),
    }));
    report('点击提示后跳到上次的章节与位置',
      jumped.href.includes('chapter8') && jumped.scrollY > 500,
      `${jumped.href.replace(BASE, '/').slice(0, 40)}, scrollY=${jumped.scrollY}`);
  } else {
    report('点击提示后跳到上次的章节与位置', false, '没有提示条可点');
    console.log('\n=== 站点根上的日志 ===');
    console.log(after.log.split('\n').slice(-8).join('\n'));
  }
} finally {
  await ctx.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
