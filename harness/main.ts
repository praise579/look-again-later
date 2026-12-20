// 对照页的驱动逻辑。
//
// 这个文件是 2×2 实验的载体，**只服务于自测**：
// 生产 content script 不含前文片段代码，规格明确要求两者隔离
// （docs/specs/mvp.md 的 feat/05-harness）。
//
// 实验设计（依据 docs/research/resumption-theory.md）：
//   因子 A：恢复位置 vs 不恢复
//   因子 B：显示前文片段 vs 不显示
//   指标：再定向时间（找到上次阅读句子的耗时）
//
// 理论预期：Lovelace & Southall（1983）显示位置线索是中等强度提取线索，
// 内容线索与位置线索互相启动，所以"两者都有"应当最快。
// 但这是**待验证的类推**——那份研究用的是静态分页印刷文本。

type Scenario = 'plain' | 'scroller' | 'late' | 'viewport' | 'font';
type Variant = 'both' | 'position' | 'snippet' | 'none';

const PARAGRAPHS = 60;

/** 每个场景用不同的页面键，避免互相覆盖 */
function pageKeyFor(scenario: Scenario, variant: Variant): string {
  const u = new URL(location.href);
  u.search = `?scenario=${scenario}&variant=${variant}`;
  u.hash = '';
  return u.href;
}

/** 造一篇足够长的文档，每段有唯一文本 */
function buildParagraphs(): string {
  return Array.from({ length: PARAGRAPHS }, (_, i) => {
    const body = `第 ${i} 段。${'这是一段用于测量阅读位置的正文内容，需要足够长才会跨多行。'.repeat(4)}`;
    return `<p id="p${i}" data-index="${i}">${body}</p>`;
  }).join('\n');
}

function buildLateContent(): string {
  // 晚到内容：先留一个占位，1.2 秒后填满。
  // 模拟真实文档站的懒加载与图片撑开——这是恢复最容易失效的场景。
  return `<div class="late-block" id="late-block"></div>`;
}

const state = {
  scenario: 'plain' as Scenario,
  variant: 'both' as Variant,
};

const els = {
  scenario: document.getElementById('scenario') as HTMLSelectElement,
  variant: document.getElementById('variant') as HTMLSelectElement,
  reset: document.getElementById('reset') as HTMLButtonElement,
  status: document.getElementById('status') as HTMLElement,
  plainDoc: document.getElementById('plain-doc') as HTMLElement,
  scrollerDoc: document.getElementById('scroller-doc') as HTMLElement,
  scroller: document.getElementById('scroller') as HTMLElement,
};

function activeRoot(): HTMLElement {
  return state.scenario === 'scroller' ? els.scrollerDoc : els.plainDoc;
}

/** 当前场景下的滚动容器 */
function activeScroller(): HTMLElement | Window {
  return state.scenario === 'scroller' ? els.scroller : window;
}

function render(): void {
  document.body.classList.toggle('scroller-mode', state.scenario === 'scroller');

  const html = `
    <h1>对照页：再定向时间实验</h1>
    <p class="note">
      场景「${state.scenario}」· 变体「${state.variant}」。
      滚到页面中段，点「记住这里」，然后刷新或重新打开本页。
    </p>
    ${state.scenario === 'late' ? buildLateContent() : ''}
    ${buildParagraphs()}
  `;

  // 只渲染活动容器。两份都渲染会产生重复的 id，
  // getElementById 会命中隐藏的那份，取点与恢复都会错。
  els.plainDoc.innerHTML = state.scenario === 'scroller' ? '' : html;
  els.scrollerDoc.innerHTML = state.scenario === 'scroller' ? html : '';

  // 场景 4/5：记住位置之后施加破坏，检验锚点是否还指得准。
  // 这两条直接对应 docs/specs/mvp.md 的 feat/02 验收：
  // 视口 1280x800 → 420x900、字号 16px → 22px。
  if (state.scenario === 'font') {
    // 字号变大：所有块变高，裸像素偏移必然指错
    for (const p of activeRoot().querySelectorAll<HTMLElement>('p')) {
      p.style.fontSize = '22px';
    }
  }
  if (state.scenario === 'viewport') {
    // 视口变窄：重排后块位置整体位移。
    // window.resizeTo 对普通窗口无效，用 CSS 限制宽度模拟窄视口。
    document.documentElement.style.setProperty('--narrow', '420px');
    activeRoot().style.maxWidth = '420px';
  }

  if (state.scenario === 'late') {
    const block = activeRoot().querySelector<HTMLElement>('#late-block');
    if (block) {
      // 1.2 秒后才撑高：此刻用户可能已经开始读了
      setTimeout(() => {
        block.innerHTML = Array.from({ length: 12 }, (_, i) =>
          `<p id="late${i}">晚到内容 ${i}。${'懒加载出来的正文。'.repeat(8)}</p>`).join('');
      }, 1200);
    }
  }
}

// --- 存储：对照页自己管，不复用生产代码的 store（避免互相污染） ---

const STORE_PREFIX = 'lal:harness:';

type Mark = { anchorId: string; frac: number; text: string; scrollY: number };

function saveMark(mark: Mark): void {
  localStorage.setItem(STORE_PREFIX + pageKeyFor(state.scenario, state.variant), JSON.stringify(mark));
}

function loadMark(): Mark | null {
  const raw = localStorage.getItem(STORE_PREFIX + pageKeyFor(state.scenario, state.variant));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Mark;
  } catch {
    return null;
  }
}

/** 采样点所在的段落 */
function paragraphAtSample(): HTMLElement | null {
  const scroller = activeScroller();
  const rect = scroller === window
    ? { top: 0, left: 0 }
    : (scroller as HTMLElement).getBoundingClientRect();
  const x = Math.round(rect.left + window.innerWidth * 0.5);
  const y = Math.round(rect.top + window.innerHeight * 0.15);

  const pos = document.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  let el: Element | null = pos.offsetNode.nodeType === 1
    ? (pos.offsetNode as Element)
    : pos.offsetNode.parentElement;
  while (el && el.tagName !== 'P') el = el.parentElement;

  // 两份 DOM 同时存在（plain-doc 与 scroller-doc），取点必须落在活动的那份里。
  // 否则会记下隐藏容器里的段落，恢复时找不到。
  if (el && !activeRoot().contains(el)) return null;
  return el as HTMLElement | null;
}

function scrollToMark(mark: Mark): boolean {
  const root = activeRoot();
  const target = root.querySelector<HTMLElement>(`#${mark.anchorId}`);
  if (!target) return false;

  const scroller = activeScroller();
  const containerTop = scroller === window
    ? 0
    : (scroller as HTMLElement).getBoundingClientRect().top;
  const rect = target.getBoundingClientRect();
  const delta = rect.top + rect.height * mark.frac - containerTop - window.innerHeight * 0.15;

  if (scroller === window) {
    window.scrollBy(0, delta);
  } else {
    (scroller as HTMLElement).scrollTop += delta;
  }
  return true;
}

// --- 变体：前文片段只在对照页实现 ---

function showSnippet(mark: Mark): void {
  const el = document.createElement('div');
  el.id = 'lal-harness-snippet';
  el.style.cssText = `
    position: fixed; left: 16px; bottom: 16px; max-width: 340px;
    padding: 10px 14px; font: 13px/1.6 system-ui, sans-serif;
    background: rgba(43,108,176,.92); color: #fff; border-radius: 8px;
    z-index: 2147483647; box-shadow: 0 2px 12px rgba(0,0,0,.3);
  `;
  el.textContent = `你上次读到：「${mark.text.slice(0, 40)}」`;
  document.body.appendChild(el);
}

// --- 再定向时间测量（对照页版，独立于生产埋点） ---

let measureStart = 0;
let measured = false;

function startMeasure(): void {
  measureStart = performance.now();
  measured = false;
  const onIntent = () => {
    if (measured) return;
    measured = true;
    const ttr = Math.round(performance.now() - measureStart);
    const sample = {
      pageKey: `harness:${state.scenario}:${state.variant}`,
      ttr,
      censored: false,
      at: Date.now(),
    };
    // 优先写 chrome.storage.local，与生产指标同一个键，
    // 指标页才能一起聚合。dev server 下没有 chrome.storage，退回 localStorage。
    const store = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.local;
    if (store) {
      void store.get('lal:metrics').then(got => {
        const prev = Array.isArray(got?.['lal:metrics']) ? got['lal:metrics'] as unknown[] : [];
        return store.set({ 'lal:metrics': [sample, ...prev].slice(0, 200) });
      }).catch(() => {});
    } else {
      const list = JSON.parse(localStorage.getItem('lal:harness:results') ?? '[]') as unknown[];
      list.unshift({ scenario: state.scenario, variant: state.variant, ...sample });
      localStorage.setItem('lal:harness:results', JSON.stringify(list.slice(0, 100)));
    }
    setStatus(`再定向时间 ${ttr}ms`);
    window.removeEventListener('wheel', onIntent, true);
    window.removeEventListener('keydown', onIntent, true);
    window.removeEventListener('pointerdown', onIntent, true);
  };
  window.addEventListener('wheel', onIntent, { capture: true, passive: true });
  window.addEventListener('keydown', onIntent, { capture: true, passive: true });
  window.addEventListener('pointerdown', onIntent, { capture: true, passive: true });
}

function setStatus(text: string): void {
  els.status.textContent = text;
}

// --- 启动 ---

function applyScenarioFromUrl(): void {
  const u = new URL(location.href);
  const s = u.searchParams.get('scenario');
  const v = u.searchParams.get('variant');
  if (s === 'plain' || s === 'scroller' || s === 'late' || s === 'viewport' || s === 'font') {
    state.scenario = s;
  }
  if (v === 'both' || v === 'position' || v === 'snippet' || v === 'none') state.variant = v;
  els.scenario.value = state.scenario;
  els.variant.value = state.variant;
}

function boot(): void {
  applyScenarioFromUrl();
  render();

  const mark = loadMark();
  if (mark) {
    // 恢复位置（变体 position / both）
    if (state.variant === 'position' || state.variant === 'both') {
      // 等一帧，让布局稳定
      requestAnimationFrame(() => {
        if (scrollToMark(mark)) startMeasure();
        else setStatus('锚点没找到（页面结构变了）');
      });
    } else {
      startMeasure();
    }

    // 前文片段（变体 snippet / both）
    if (state.variant === 'snippet' || state.variant === 'both') {
      showSnippet(mark);
    }
  } else {
    setStatus('还没记住位置');
  }
}

els.scenario.addEventListener('change', () => {
  state.scenario = els.scenario.value as Scenario;
  const u = new URL(location.href);
  u.searchParams.set('scenario', state.scenario);
  u.searchParams.set('variant', state.variant);
  location.href = u.href;
});

els.variant.addEventListener('change', () => {
  state.variant = els.variant.value as Variant;
  const u = new URL(location.href);
  u.searchParams.set('scenario', state.scenario);
  u.searchParams.set('variant', state.variant);
  location.href = u.href;
});

els.reset.addEventListener('click', () => {
  // 只清位置，不清实验数据——两者共用了 lal:harness: 前缀，
  // 用 startsWith 会把 results 一起删掉。
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(STORE_PREFIX) && !key.startsWith('lal:harness:results')) {
      localStorage.removeItem(key);
    }
  }
  setStatus('已清空本页位置');
});

// 记住当前位置：Ctrl/Cmd + S 或点页面任意处时按住 Alt
function remember(): void {
  const p = paragraphAtSample();
  if (!p) {
    setStatus('取不到锚点');
    return;
  }
  const rect = p.getBoundingClientRect();
  const scroller = activeScroller();
  const containerTop = scroller === window
    ? 0
    : (scroller as HTMLElement).getBoundingClientRect().top;
  const frac = (window.innerHeight * 0.15 - (rect.top - containerTop)) / rect.height;

  saveMark({
    anchorId: p.id,
    frac: Math.min(1, Math.max(0, frac)),
    text: (p.textContent ?? '').trim(),
    scrollY: scroller === window ? window.scrollY : (scroller as HTMLElement).scrollTop,
  });
  setStatus(`已记住 ${p.id}（frac ${frac.toFixed(2)}）`);
}

document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault();
    remember();
  }
});

boot();
