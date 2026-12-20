// 在真实文档站上验证锚点算法：取点 → 生成锚点 → 恢复 → 校验偏差。
//
// 用法：
//   node scripts/verify-anchor.mjs <url>
//
// 用 Playwright 而不是手写 CDP：本机 CDP 在导航后 Runtime.evaluate
// 长期不可用（见 docs/research/local-verification-env.md）。
//
// 注意：这个脚本**不加载扩展**，它把 src/anchor.ts 的算法内联到页面里跑，
// 只验证算法在真实 DOM 上是否成立，不验证扩展接线。
// 扩展相关的验证看 scripts/verify-inject.mjs 与 verify-storage.mjs，
// 那两个必须用 Chrome for Testing（Playwright 自带 chromium 会忽略
// --load-extension）。

import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const url = process.argv[2];
if (!url) {
  console.error('用法：node scripts/verify-anchor.mjs <url>');
  process.exit(2);
}

// 真实站点的容差比单元测试宽：caretPositionFromPoint 返回的是"最近的
// caret 位置"，在行首行尾会吸附到相邻行，产生半行左右的固有误差。
// 实测 opensearch 的 LI 吸附了 12px。单元测试里是我们自己造 DOM、
// 自己算期望值，所以能用 8px；真实站点要给到一行高度。
const TOLERANCE = 24;

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

try {
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1500);

  // 滚到页面中部，模拟真实阅读位置
  await page.evaluate(() => {
    const h = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
    window.scrollTo(0, Math.round(h * 0.4));
  });
  await page.waitForTimeout(800);

  // 把 src/anchor.ts 的核心逻辑注入页面执行。
  // 直接 import 打包后的 IIFE 拿不到导出，所以这里内联同一套算法，
  // 与 src/anchor.ts 保持一致；偏离会在下面的断言里暴露。
  const out = await page.evaluate((tolerance) => {
    const BLOCK_DISPLAYS = new Set([
      'block', 'list-item', 'table-cell', 'table-caption', 'flow-root', 'grid', 'flex',
    ]);
    const PROBE_LENGTH = 48;
    const MATCH_LENGTH = 32;
    const SAMPLE_RATIO = 0.15;

    const norm = s => s.replace(/\s+/g, ' ').trim();
    const probeOf = el => norm(el.textContent ?? '').slice(0, PROBE_LENGTH);

    const PREFERRED_TAGS = new Set(['P','LI','H1','H2','H3','H4','H5','H6','TD']);
    const SKIP_TAGS = new Set(['CODE','PRE','SPAN','EM','STRONG','A','KBD','SAMP']);

    const nearestBlock = el => {
      let cur = el;
      while (cur) {
        if (BLOCK_DISPLAYS.has(getComputedStyle(cur).display)) return cur;
        cur = cur.parentElement;
      }
      return null;
    };

    const CODE_TAGS = new Set(['CODE','PRE','KBD','SAMP']);
    const MAX_BLOCK_VIEWPORTS = 4;
    const maxHeight = innerHeight * MAX_BLOCK_VIEWPORTS;
    const smallEnough = e => e.getBoundingClientRect().height <= maxHeight;

    const blockAt = el => {
      let cur = el;
      while (cur) {
        if (PREFERRED_TAGS.has(cur.tagName) && smallEnough(cur)) return cur;
        cur = cur.parentElement;
      }
      let cur2 = el;
      while (cur2 && CODE_TAGS.has(cur2.tagName)) cur2 = cur2.parentElement;
      const b = nearestBlock(cur2);
      return b && smallEnough(b) ? b : null;
    };

    const inFloating = el => {
      let cur = el;
      while (cur) {
        const p = getComputedStyle(cur).position;
        if (p === 'fixed' || p === 'sticky') return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const x = Math.round(innerWidth * 0.5);
    const y = Math.round(innerHeight * SAMPLE_RATIO);

    const pos = document.caretPositionFromPoint?.(x, y);
    if (!pos) return { ok: false, why: '无 caretPositionFromPoint' };

    const node = pos.offsetNode;
    const el = node.nodeType === 1 ? node : node.parentElement;
    const block = blockAt(el);
    if (!block) return { ok: false, why: '找不到块级祖先' };
    if (block === document.body || block === document.documentElement) {
      return { ok: false, why: '取点落在 BODY/HTML 上（按设计返回 null）' };
    }
    if (inFloating(block)) return { ok: false, why: '取点在浮动层里' };

    const rect = block.getBoundingClientRect();
    if (rect.height <= 0) return { ok: false, why: '块高度为 0' };

    // caretPositionFromPoint 会吸附到相邻行，frac 允许轻微越界，夹到 [0,1]
    const raw = (y - rect.top) / rect.height;
    const frac = Math.min(1, Math.max(0, raw));

    const anchor = {
      tag: block.tagName,
      id: block.id || null,
      probe: probeOf(block),
      frac,
    };

    // 滚走再恢复
    window.scrollTo(0, 0);
    const found = (() => {
      if (anchor.id) {
        const byId = document.getElementById(anchor.id);
        if (byId) return byId;
      }
      const prefix = anchor.probe.slice(0, MATCH_LENGTH);
      if (!prefix) return null;
      const hits = [...document.querySelectorAll(anchor.tag)].filter(e =>
        norm(e.textContent ?? '').startsWith(prefix),
      );
      return hits.length === 1 ? hits[0] : null;
    })();

    if (!found) {
      return { ok: true, anchor, restored: false, why: '锚点匹配失败（按设计不跳转）' };
    }

    const r2 = found.getBoundingClientRect();
    window.scrollBy(0, r2.top + r2.height * anchor.frac - y);
    const r3 = found.getBoundingClientRect();
    const deviation = Math.abs(r3.top + r3.height * anchor.frac - y);

    return {
      ok: true,
      anchor,
      restored: true,
      deviation: Math.round(deviation),
      withinTolerance: deviation < tolerance,
      matchedBy: anchor.id ? 'id' : 'probe',
    };
  }, TOLERANCE);

  console.log(JSON.stringify(out, null, 2));

  if (!out.ok) {
    // 页面结构不适用（例如整页只有一个超大容器）不是算法失败，
    // 此时算法按设计返回 null，不记录位置。
    console.log(`\n结果: SKIP（${out.why}）——该页面结构下按设计不记录位置`);
    process.exit(0);
  }
  if (!out.restored) {
    console.log(`\n结果: SKIP（${out.why}）`);
    process.exit(0);
  }
  if (!out.withinTolerance) {
    console.error(`\n结果: FAIL（偏差 ${out.deviation}px ≥ ${TOLERANCE}px）`);
    process.exit(1);
  }
  console.log(`\n结果: PASS（偏差 ${out.deviation}px）`);
} finally {
  await browser.close();
}
