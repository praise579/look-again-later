import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { anchorAt, findBlock, scrollToAnchor, SAMPLE_RATIO } from '../src/anchor';

// 几何测试：在真实浏览器里验证锚点能扛住三种破坏。
// 依据 docs/specs/mvp.md 的 feat/02 验收条件。
//
// 关键：采样点必须落在块的中部，否则 frac 恒为 0，
// 测试就退化成了"只验证块定位"，验证不到 frac 的作用。
// 下面的段落足够高（多行），保证 frac 明显不为 0。

const TOLERANCE = 8;

function buildDoc(paras = 60): void {
  document.body.innerHTML = '';
  document.body.style.margin = '0';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < paras; i++) {
    const p = document.createElement('p');
    p.id = `p${i}`;
    p.style.margin = '0 0 24px';
    p.style.fontSize = '16px';
    p.style.lineHeight = '1.5';
    // 足够多的文字让每段有好几行，采样点能落进段内中部
    p.textContent = `第 ${i} 段。${'这是一段用于测量阅读位置的正文内容，需要足够长才会跨多行。'.repeat(6)}`;
    frag.appendChild(p);
  }
  document.body.appendChild(frag);
}

function samplePoint(): { x: number; y: number } {
  return {
    x: Math.round(window.innerWidth * 0.5),
    y: Math.round(window.innerHeight * SAMPLE_RATIO),
  };
}

function blockIdAtSample(): string | null {
  const { x, y } = samplePoint();
  const pos = document.caretPositionFromPoint(x, y);
  if (!pos) return null;
  let node: Element | null = pos.offsetNode.nodeType === Node.ELEMENT_NODE
    ? (pos.offsetNode as Element)
    : pos.offsetNode.parentElement;
  while (node && node.tagName !== 'P') node = node.parentElement;
  return node?.id ?? null;
}

/** 恢复后，块内 frac 处相对采样点的偏差（像素） */
function deviationAfterRestore(anchor: ReturnType<typeof anchorAt>, y: number): number {
  const block = findBlock(document, anchor!)!;
  const rect = block.getBoundingClientRect();
  return Math.abs(rect.top + rect.height * anchor!.frac - y);
}

/** 把某段的顶部滚到视口顶部，再往下挪半个块高，让采样点落在段中部 */
function scrollIntoMiddle(id: string): void {
  const el = document.getElementById(id)!;
  el.scrollIntoView({ block: 'start' });
  window.scrollBy(0, Math.round(el.getBoundingClientRect().height / 2));
}

describe('锚点几何（真实浏览器）', () => {
  it('采样点落在块中部，frac 明显不为 0', () => {
    buildDoc();
    scrollIntoMiddle('p20');

    const { x, y } = samplePoint();
    const anchor = anchorAt(document, x, y)!;
    expect(anchor).not.toBeNull();
    // 这是防止测试退化的守卫：frac 为 0 说明采样点正好落在块顶部，
    // 后面所有关于 frac 的断言都会变得没有意义。
    // 采样点在视口上方 15% 处，块内相对位置天然偏小，所以下界设 0.02。
    expect(anchor.frac).toBeGreaterThan(0.02);
    expect(anchor.frac).toBeLessThan(1);
  });

  it('记录并恢复到同一段', () => {
    buildDoc();
    scrollIntoMiddle('p20');

    const { x, y } = samplePoint();
    const before = blockIdAtSample();
    expect(before).not.toBeNull();

    const anchor = anchorAt(document, x, y);
    expect(anchor).not.toBeNull();

    window.scrollTo(0, 0);
    expect(blockIdAtSample()).not.toBe(before);

    expect(scrollToAnchor(document, anchor!, y)).toBe(true);
    expect(blockIdAtSample()).toBe(before);
  });

  it('恢复后块内 frac 处对齐到采样点', () => {
    buildDoc();
    // 用一块较高的段落让 frac 的位移足够大：
    // 块高约 192px 时 frac≈0.07 只有 14px 位移，会被容差吃掉。
    // 但块高不能超过 4 个视口（anchorAt 会拒绝超大块），
    // 所以撑到约 600px 而不是更高。
    const tall = document.getElementById('p18')!;
    tall.style.fontSize = '32px';
    tall.style.lineHeight = '2';

    scrollIntoMiddle('p18');

    const { x, y } = samplePoint();
    const anchor = anchorAt(document, x, y)!;
    const block = findBlock(document, anchor)!;

    window.scrollTo(0, 0);
    expect(scrollToAnchor(document, anchor, y)).toBe(true);

    const rect = block.getBoundingClientRect();
    const actual = rect.top + rect.height * anchor.frac;
    // 这条断言直接检验 frac 被正确使用：变异掉 frac 后必然变红
    expect(Math.abs(actual - y)).toBeLessThan(TOLERANCE);
  });

  it('扛住视口从 1280x800 变到 420x900', async () => {
    // 先切到规格要求的起点视口。默认视口是 414x896，
    // 从 414 变到 420 只差 6px，几乎不触发重排，破坏强度不足。
    await page.viewport(1280, 800);
    expect(window.innerWidth).toBe(1280);
    buildDoc();
    scrollIntoMiddle('p30');

    const { x, y } = samplePoint();
    const before = blockIdAtSample();
    const anchor = anchorAt(document, x, y)!;
    expect(anchor).not.toBeNull();

    // window.resizeTo 对普通窗口无效（实测内外尺寸都不变），
    // 必须用 Vitest 的 page.viewport 真正改 iframe 视口。
    await page.viewport(420, 900);
    try {
      expect(window.innerWidth).toBe(420);
      expect(scrollToAnchor(document, anchor, y)).toBe(true);
      expect(blockIdAtSample()).toBe(before);
      // 块身份对了还不够，位置也要对
      expect(deviationAfterRestore(anchor, y)).toBeLessThan(TOLERANCE);
    } finally {
      await page.viewport(414, 896);
    }
  });

  it('扛住字号变化', () => {
    buildDoc();
    scrollIntoMiddle('p25');

    const { x, y } = samplePoint();
    const before = blockIdAtSample();
    const anchor = anchorAt(document, x, y)!;

    for (const p of document.querySelectorAll('p')) {
      (p as HTMLElement).style.fontSize = '22px';
    }

    expect(scrollToAnchor(document, anchor, y)).toBe(true);
    expect(blockIdAtSample()).toBe(before);
    expect(deviationAfterRestore(anchor, y)).toBeLessThan(TOLERANCE);
  });

  it('扛住正文上方插入内容', () => {
    buildDoc();
    scrollIntoMiddle('p20');

    const { x, y } = samplePoint();
    const before = blockIdAtSample();
    const anchor = anchorAt(document, x, y)!;

    const banner = document.createElement('div');
    banner.style.height = '1200px';
    banner.textContent = '上方新增内容';
    document.body.prepend(banner);

    expect(scrollToAnchor(document, anchor, y)).toBe(true);
    expect(blockIdAtSample()).toBe(before);
  });

  it('正文在 overflow:auto 容器里时滚对容器', () => {
    // 实测文档站常见结构：正文放在可滚动 div 里，
    // window.scrollBy 对它们无效，必须滚容器本身。
    document.body.innerHTML = '';
    document.body.style.margin = '0';
    const scroller = document.createElement('div');
    scroller.id = 'scroller';
    scroller.style.cssText = 'overflow-y:auto;height:600px;width:100%';
    const inner = document.createElement('div');
    inner.style.height = '4000px';
    // 块放在容器深处（2000px 处），才需要真的滚动
    const p = document.createElement('p');
    p.id = 'target';
    p.style.cssText = 'margin:2000px 0 0;height:200px';
    p.textContent = '容器深处的正文';
    inner.appendChild(p);
    scroller.appendChild(inner);
    document.body.appendChild(scroller);

    const windowBefore = window.scrollY;
    const ok = scrollToAnchor(document, { tag: 'P', id: 'target', probe: '容器深处的正文', frac: 0.5 }, 100);

    expect(ok).toBe(true);
    // 滚的是容器，不是 window
    expect(scroller.scrollTop).toBeGreaterThan(1000);
    expect(window.scrollY).toBe(windowBefore);
  });

  it('固定侧栏截胡取点时返回 null，不记错位置', () => {
    buildDoc();
    const nav = document.createElement('nav');
    nav.id = 'side';
    nav.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:100vh;background:#eee';
    nav.textContent = '侧栏导航';
    document.body.prepend(nav);

    try {
      expect(anchorAt(document, 150, 100)).toBeNull();
    } finally {
      nav.remove();
    }
  });
});
