// 锚点：描述"读到哪"的复合结构，替代裸像素偏移。
// 设计依据见 docs/adr/0001-text-anchor-over-pixel-offset.md

import { info, warn } from './log';

export type Anchor = {
  /** 最近块级元素的标签名，用于缩小恢复时的搜索范围 */
  tag: string;
  /** 该元素的 id；有 id 时恢复优先用它 */
  id: string | null;
  /** 块开头一段文本指纹，用于 id 缺失或失效时定位 */
  probe: string;
  /** 视口取点位置在该块内的相对位置，0..1 */
  frac: number;
};

/** 代码块标签：文本高度重复，不适合作锚点目标 */
const CODE_TAGS = new Set(['CODE', 'PRE', 'KBD', 'SAMP']);

/** 生成 probe 时取多少字 */
const PROBE_LENGTH = 48;
/** 匹配 probe 时比较多少字。比生成短，容忍文档被小幅编辑 */
const MATCH_LENGTH = 32;

/** 取点 y 相对视口高度的比例。避开顶部固定导航栏 */
export const SAMPLE_RATIO = 0.15;

const BLOCK_DISPLAYS = new Set([
  'block',
  'list-item',
  'table-cell',
  'table-caption',
  'flow-root',
  'grid',
  'flex',
]);

/**
 * 优先当锚点的语义块。实测代码块（CODE/PRE）是最差的锚点目标：
 * 文档里大量代码块以相同命令开头（`$ cargo test`、`import ...`），
 * 前缀匹配必然多处命中，于是永远恢复失败。正文段落与标题才是稳定的。
 */
const PREFERRED_TAGS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TD']);

/**
 * 锚点块的高度上限（视口高度的倍数）。
 * 超过它的块（例如整页只有一个 MAIN）不能用：它的 probe 从页面开头算起，
 * frac 也在几十万像素里取值，文档一改就完全失效。
 */
const MAX_BLOCK_VIEWPORTS = 4;

/** 空白归一化：折叠连续空白并去首尾，让指纹不受排版影响 */
export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** 块开头的一段文本指纹 */
export function probeOf(el: Element): string {
  return normalizeText(el.textContent ?? '').slice(0, PROBE_LENGTH);
}

/**
 * 页面键：标识"同一个阅读位置"。
 *
 * 规则：
 * - 保留 query：`?lang=` 这类参数确实换了正文
 * - **hash 路由站点的 hash 要保留**：docsify / VuePress 用 `#/` 后的路径
 *   区分章节，整本书共用同一个 pathname。剥掉 hash 会让所有章节共用一个键，
 *   在第四章读到的位置被存到站点根，重开首页时拿着别的章节的锚点去找，
 *   必然失败（实测 hello-agents.datawhale.cc 就是这个症状）。
 * - 普通锚点（`#section`）要剥掉：同一篇文档内的跳转不算换页
 *
 * 判据：hash 以 `#/` 或 `#!` 开头视为路由，否则视为锚点。
 */
export function isRouteHash(hash: string): boolean {
  // `#/` 与 `#!` 是路由形态；空 hash 与 `#section` 是锚点形态。
  // docsify 的默认路由 `#/` 也属于路由形态。
  return hash.startsWith('#/') || hash.startsWith('#!');
}

export function pageKey(href: string): string {
  const u = new URL(href);
  if (!isRouteHash(u.hash)) {
    u.hash = '';
    return u.href;
  }

  // hash 路由：保留章节路径，但剥掉 `?id=` 小节参数。
  // docsify 的小节链接形如 `#/./chapter7/第七章...?id=_71-框架整体架构设计`，
  // ?id= 是章内小节锚点。把它算进页面键，同一章每个小节都会得到不同的键，
  // 重开时永远对不上——实测用户就是这样一直"没有已存位置"。
  const [path, query] = u.hash.split('?');
  u.hash = query ? stripIdParam(path ?? '', query) : (path ?? u.hash);
  return u.href;
}

/** 从 hash 的查询串里去掉 id 参数，其余参数保留 */
function stripIdParam(path: string, query: string): string {
  const rest = query
    .split('&')
    .filter(kv => kv && !kv.startsWith('id='))
    .join('&');
  return rest ? `${path}?${rest}` : path;
}

/** 向上找最近的块级祖先（inline 元素要上溯到它所在的块） */
export function nearestBlock(el: Element | null): Element | null {
  let cur: Element | null = el;
  const view = cur?.ownerDocument.defaultView;
  while (cur && view) {
    const display = view.getComputedStyle(cur).display;
    if (BLOCK_DISPLAYS.has(display)) return cur;
    cur = cur.parentElement;
  }
  return null;
}

/**
 * 取点处的文本节点所在的块级元素。
 *
 * 从取点元素往上走，取第一个"足够小"的语义块：
 * - 跳过 CODE/PRE 等不可靠容器（它们的文本高度重复）
 * - 跳过超过 MAX_BLOCK_VIEWPORTS 个视口高的容器（probe 会失去意义）
 * 都找不到时，退回最近的块级元素。
 */
function blockAt(doc: Document, x: number, y: number): Element | null {
  // Chrome 优先。Safari 26.2 之前没有这个 API，需要回退 caretRangeFromPoint
  // （返回 Range，签名不同）——留到真正需要支持 Safari 时再加。
  // ponytail: 只支持 Chrome 128+，加 Safari 支持时补 caretRangeFromPoint 分支
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const node = pos.offsetNode;
  const el = node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;

  const view = doc.defaultView;
  const maxHeight = view ? view.innerHeight * MAX_BLOCK_VIEWPORTS : Infinity;
  const smallEnough = (e: Element) => e.getBoundingClientRect().height <= maxHeight;

  // 先找最近的、尺寸合理的语义块
  let cur: Element | null = el;
  while (cur) {
    if (PREFERRED_TAGS.has(cur.tagName) && smallEnough(cur)) return cur;
    cur = cur.parentElement;
  }

  // 没有尺寸合理的语义块时，退回最近的块级元素，优先跳过代码块：
  // 代码块文本高度重复（同一命令、同样的 import 行），
  // probe 前缀匹配容易多处命中。
  cur = el;
  while (cur && CODE_TAGS.has(cur.tagName)) cur = cur.parentElement;
  const block = nearestBlock(cur);
  if (block && smallEnough(block)) return block;

  // 跳过代码块后只剩整章级容器（实测 hello-agents 的 ARTICLE#main
  // 有 58469px 高，mdBook 的 MAIN 有 53 万像素）——这类块不能当锚点：
  // probe 从章节开头算起，frac 在几万像素里取值，文档一改就失效。
  //
  // 但**不能因此拒绝采样**：拒绝意味着整章都不保存，用户重开时
  // 永远"没有已存位置"。实测这就是反复失败的真正原因。
  // 正确做法是退回取点所在的块——即使它是代码块，
  // 只要高度可控，它就是一个可用的锚点。
  const fallback = nearestBlock(el);
  if (fallback && smallEnough(fallback)) {
    info('blockAt 退回取点所在块', {
      tag: fallback.tagName,
      id: fallback.id || null,
      height: Math.round(fallback.getBoundingClientRect().height),
      skippedContainer: block?.tagName ?? null,
    });
    return fallback;
  }

  warn('blockAt 拒绝：取点所在块也过大', {
    tag: fallback?.tagName ?? null,
    id: fallback?.id || null,
    height: fallback ? Math.round(fallback.getBoundingClientRect().height) : null,
    limit: Math.round(maxHeight),
    caretOn: el?.tagName ?? null,
  });
  return null;
}

/** 元素是否落在 fixed/sticky 容器里（侧栏会截胡取点） */
function inFloatingLayer(el: Element): boolean {
  let cur: Element | null = el;
  const view = el.ownerDocument.defaultView;
  while (cur && view) {
    const position = view.getComputedStyle(cur).position;
    if (position === 'fixed' || position === 'sticky') return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * 记录当前阅读位置的锚点。
 *
 * BODY / HTML 不能当锚点：它们恒唯一命中，恢复时会静默跳到页首，
 * 正好绕过"多处命中视为失败"的保守意图。取点落在页面空白处时返回 null。
 */
export function anchorAt(doc: Document, x: number, y: number): Anchor | null {
  const block = blockAt(doc, x, y);
  if (!block) {
    // 每条拒绝路径都记原因，否则只能看到"取不到锚点"，
    // 分不清是结构不受支持还是取点落空。实测排查时这点很关键。
    warn('anchorAt 拒绝：找不到可用的块', { x, y });
    return null;
  }
  if (inFloatingLayer(block)) {
    warn('anchorAt 拒绝：块在浮动层里', { tag: block.tagName, id: block.id || null });
    return null;
  }
  if (block === doc.body || block === doc.documentElement) {
    warn('anchorAt 拒绝：块是 BODY/HTML', { tag: block.tagName });
    return null;
  }

  const rect = block.getBoundingClientRect();
  if (rect.height <= 0) {
    warn('anchorAt 拒绝：块高度为 0', { tag: block.tagName, id: block.id || null });
    return null;
  }

  // frac 可以略微越界：caretPositionFromPoint 返回的是"最近的 caret 位置"，
  // 在行首行尾会吸附到相邻行。实测 opensearch 的 LI 出现 -0.23、
  // hello-agents 的 H3 出现 -0.17，都只是吸附，不是取错块。
  // 夹到 [0,1] 即可，真正的错误取块会由 probe 匹配失败挡住。
  const raw = (y - rect.top) / rect.height;
  const frac = Math.min(1, Math.max(0, raw));

  return {
    tag: block.tagName,
    id: block.id || null,
    probe: probeOf(block),
    frac,
  };
}

/**
 * 找锚点指向的块。
 * id 命中直接用；否则在同 tag 元素里找文本以 probe 前 MATCH_LENGTH 字开头者，
 * 且必须唯一命中——多处命中视为失败，宁可不恢复也不跳到错位置。
 */
export function findBlock(doc: Document, anchor: Anchor): Element | null {
  if (anchor.id) {
    const byId = doc.getElementById(anchor.id);
    if (byId) {
      info('findBlock 命中 id', anchor.id);
      return byId;
    }
    info('findBlock: id 不存在，退回文本匹配', anchor.id);
  }

  const prefix = anchor.probe.slice(0, MATCH_LENGTH);
  if (!prefix) {
    warn('findBlock: probe 为空，无法匹配', { tag: anchor.tag });
    return null;
  }

  let matches: Element[] = [];
  try {
    matches = [...doc.querySelectorAll(anchor.tag)].filter(el =>
      normalizeText(el.textContent ?? '').startsWith(prefix),
    );
  } catch (err) {
    warn('findBlock: 选择器失败', { tag: anchor.tag, err });
    return null;
  }

  if (matches.length === 1) {
    info('findBlock 命中文本', { tag: anchor.tag, prefix: prefix.slice(0, 20) });
    return matches[0] ?? null;
  }

  if (matches.length > 1) {
    // 多处命中时消歧：文档站的侧栏目录常与正文标题文字相同，
    // 侧栏在 fixed/sticky 容器里，正文不在。
    // 不消歧的话这类页面永远恢复不了——实测用户看到提示条但点了没用。
    const inFlow = matches.filter(el => !inFloatingLayer(el));
    if (inFlow.length === 1) {
      info('findBlock 多处命中，排除浮动层后唯一', {
        tag: anchor.tag, matches: matches.length,
      });
      return inFlow[0] ?? null;
    }
    // 消歧后仍不唯一：宁可不跳，也不猜
    warn('findBlock 失败：多处命中且无法消歧', {
      tag: anchor.tag,
      prefix: prefix.slice(0, 24),
      matches: matches.length,
      inFlow: inFlow.length,
      sameTagTotal: doc.querySelectorAll(anchor.tag).length,
    });
    return null;
  }

  // 一处都没匹配上
  warn('findBlock 失败：没有匹配的元素', {
    tag: anchor.tag,
    prefix: prefix.slice(0, 24),
    sameTagTotal: doc.querySelectorAll(anchor.tag).length,
  });
  return null;
}

/**
 * 找真正在滚的容器，且必须**确实包含目标块**。
 *
 * 实测文档站常把正文放在 overflow:auto 的 div 里（Docusaurus/VitePress），
 * 浏览器对这些容器一律不恢复，window.scrollBy 也滚不动它们。
 *
 * 但只按"可滚动距离 × 视口占比"挑会认错容器：opensearch 文档站上
 * 唯一符合条件的容器是 NAV#site-nav（导航侧栏），滚它正文不动。
 * 所以加一条硬约束——容器必须是目标块的祖先。
 */
function scrollingContainer(doc: Document, block: Element): Element {
  const view = doc.defaultView;
  const fallback = doc.scrollingElement ?? doc.documentElement;
  if (!view) return fallback;

  let best: Element = fallback;
  let bestScore = 0;

  for (const el of doc.querySelectorAll('*')) {
    if (!el.contains(block)) continue;
    // BODY / HTML 不算独立容器：标准模式下文档滚动由 scrollingElement
    // 负责，给 BODY 设 scrollTop 是静默无效的。
    // 实测 docsify 站点给 BODY 加了 overflow-y:auto，按分数会选中它，
    // 于是恢复时滚了 BODY，window.scrollY 始终为 0。
    if (el === doc.body || el === doc.documentElement) continue;
    const overflowY = view.getComputedStyle(el).overflowY;
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    const scrollable = el.scrollHeight - el.clientHeight;
    if (scrollable < 100) continue;

    const rect = el.getBoundingClientRect();
    const visible = Math.max(0, Math.min(rect.bottom, view.innerHeight) - Math.max(rect.top, 0));
    const score = scrollable * (visible / Math.max(1, view.innerHeight));
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/**
 * 把锚点滚到视口。cy 是取点位置在视口内的 y，
 * 恢复后块内 frac 处应对齐到同一 cy。
 */
export function scrollToAnchor(doc: Document, anchor: Anchor, cy: number): boolean {
  const block = findBlock(doc, anchor);
  if (!block) return false;

  const rect = block.getBoundingClientRect();
  if (rect.height <= 0) return false;

  const container = scrollingContainer(doc, block);
  const isDocument = container === doc.scrollingElement || container === doc.documentElement;

  // 容器内滚动时，cy 要换算成相对容器顶部的坐标：
  // rect.top 是相对视口的，而容器自身可能不在视口顶部。
  const originY = isDocument ? 0 : container.getBoundingClientRect().top;
  const delta = rect.top + rect.height * anchor.frac - cy;

  if (isDocument) {
    doc.defaultView?.scrollBy(0, delta);
  } else {
    // 块的视口坐标减去容器视口顶部，得到块在容器坐标系里的位置
    const targetInContainer = rect.top + rect.height * anchor.frac - originY - (cy - originY);
    container.scrollTop += targetInContainer;
  }
  return true;
}
