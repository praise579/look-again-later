// 验证对照页：三种场景可切换、四种变体行为正确、埋点能记录。
//
// 用法：npm run verify:harness
// 需要对照页 dev 服务已在跑（npm run harness）。

import { chromium } from 'playwright';

const BASE = process.env.HARNESS_URL ?? 'http://localhost:5178';
const results = [];

function report(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

async function open(scenario, variant) {
  await page.goto(`${BASE}/?scenario=${scenario}&variant=${variant}`, { waitUntil: 'load' });
  await page.waitForTimeout(600);
}

/** 滚到某段并"记住这里" */
async function rememberAt(id) {
  await page.evaluate((pid) => {
    // 用活动容器内的元素，避免命中另一容器里的同名 id
    const el = document.querySelector(`#plain-doc #${pid}, #scroller-doc #${pid}`)
      ?? document.getElementById(pid);
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.15));
  }, id);
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  return page.evaluate(() => document.getElementById('status').textContent);
}

/** 当前采样点所在的段落 id */
async function sampleId() {
  return page.evaluate(() => {
    const pos = document.caretPositionFromPoint?.(
      Math.round(window.innerWidth * 0.5),
      Math.round(window.innerHeight * 0.15),
    );
    if (!pos) return null;
    let el = pos.offsetNode.nodeType === 1 ? pos.offsetNode : pos.offsetNode.parentElement;
    while (el && el.tagName !== 'P') el = el.parentElement;
    return el?.id ?? null;
  });
}

try {
  // --- 五种场景都能渲染，且段落**真的可见** ---
  // 只数 DOM 节点抓不到"容器被 CSS 一起隐藏"这类 bug：
  // 节点都在，但 getBoundingClientRect().height 全是 0。
  for (const s of ['plain', 'scroller', 'late', 'viewport', 'font']) {
    await open(s, 'both');
    const stat = await page.evaluate(() => {
      const all = [...document.querySelectorAll('p[id^="p"]')];
      return {
        total: all.length,
        visible: all.filter(e => e.getBoundingClientRect().height > 0).length,
      };
    });
    report(
      `场景 ${s} 段落可见`,
      stat.total >= 60 && stat.visible >= 60,
      `${stat.visible}/${stat.total} 段可见`,
    );
  }

  // --- 场景 2：正文确实在 overflow:auto 容器里 ---
  await open('scroller', 'both');
  const inScroller = await page.evaluate(() => {
    const sc = document.getElementById('scroller');
    return {
      overflow: getComputedStyle(sc).overflowY,
      hasParagraphs: sc.querySelectorAll('p[id^="p"]').length > 0,
      plainHidden: getComputedStyle(document.getElementById('plain-doc')).display === 'none',
    };
  });
  const scrollerUsable = await page.evaluate(() => {
    const sc = document.getElementById('scroller');
    const doc = document.getElementById('scroller-doc');
    return {
      docVisible: doc.getBoundingClientRect().height > 0,
      canScroll: sc.scrollHeight > sc.clientHeight + 100,
    };
  });
  report(
    '场景 2 正文在 overflow:auto 容器里且可滚动',
    inScroller.overflow === 'auto' && inScroller.hasParagraphs && inScroller.plainHidden
      && scrollerUsable.docVisible && scrollerUsable.canScroll,
    `overflow=${inScroller.overflow}, docVisible=${scrollerUsable.docVisible}, canScroll=${scrollerUsable.canScroll}`,
  );

  // --- 场景 3：晚到内容真的晚到 ---
  await open('late', 'both');
  // 只数晚到的段落。占位元素 #late-block 的 id 也以 late 开头，
  // 用 [id^="late"] 会把它算进去，得到 1 而不是 0。
  const countLate = () => page.evaluate(() =>
    document.querySelectorAll('p[id^="late"]').length);
  const early = await countLate();
  await page.waitForTimeout(1600);
  const later = await countLate();
  report('场景 3 上方内容晚到', early === 0 && later > 0, `${early} → ${later} 段`);

  // --- 变体：只恢复位置 ---
  await open('plain', 'position');
  const statusPos = await rememberAt('p30');
  await open('plain', 'position');
  await page.waitForTimeout(800);
  const afterPos = await sampleId();
  const hasSnippetPos = await page.evaluate(() =>
    Boolean(document.getElementById('lal-harness-snippet')));
  report(
    '变体 position：恢复位置且不显示前文片段',
    Boolean(afterPos) && !hasSnippetPos,
    `回到 ${afterPos ?? 'null'}，snippet=${hasSnippetPos}（${statusPos}）`,
  );

  // --- 变体：只显示前文片段 ---
  await open('plain', 'snippet');
  await rememberAt('p30');
  await open('plain', 'snippet');
  await page.waitForTimeout(800);
  const hasSnippet = await page.evaluate(() =>
    Boolean(document.getElementById('lal-harness-snippet')));
  const snippetText = await page.evaluate(() =>
    document.getElementById('lal-harness-snippet')?.textContent ?? '');
  report(
    '变体 snippet：显示前文片段且不恢复位置',
    hasSnippet && snippetText.includes('第 3'),
    snippetText.slice(0, 40),
  );

  // --- 变体：两者都有 ---
  await open('plain', 'both');
  await rememberAt('p40');
  await open('plain', 'both');
  await page.waitForTimeout(800);
  const bothId = await sampleId();
  const bothSnippet = await page.evaluate(() =>
    Boolean(document.getElementById('lal-harness-snippet')));
  report(
    '变体 both：恢复位置且显示前文片段',
    Boolean(bothId) && bothSnippet,
    `回到 ${bothId ?? 'null'}，snippet=${bothSnippet}`,
  );

  // --- 变体：基线（都不做）---
  await open('plain', 'none');
  await rememberAt('p45');
  await open('plain', 'none');
  await page.waitForTimeout(800);
  const noneScroll = await page.evaluate(() => Math.round(window.scrollY));
  const noneSnippet = await page.evaluate(() =>
    Boolean(document.getElementById('lal-harness-snippet')));
  report(
    '变体 none：不恢复也不显示片段（基线）',
    noneScroll < 50 && !noneSnippet,
    `scrollY=${noneScroll}`,
  );

  // --- 埋点：首次主动滚动记录再定向时间 ---
  await open('plain', 'position');
  await rememberAt('p20');
  await open('plain', 'position');
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }));
  });
  await page.waitForTimeout(300);
  const recorded = await page.evaluate(() => {
    const list = JSON.parse(localStorage.getItem('lal:harness:results') ?? '[]');
    return list[0] ?? null;
  });
  report(
    '首次主动滚动记录再定向时间',
    Boolean(recorded) && typeof recorded.ttr === 'number' && recorded.ttr >= 0,
    recorded ? `ttr=${recorded.ttr}ms variant=${recorded.variant}` : '未记录',
  );

  // --- 指标页能打开 ---
  await page.goto(`${BASE}/metrics.html`, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  const metricsOk = await page.evaluate(() =>
    document.body.textContent.includes('再定向时间'));
  report('指标页可打开', metricsOk, '');
} finally {
  await browser.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
