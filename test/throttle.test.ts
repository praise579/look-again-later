import { beforeEach, describe, expect, it, vi } from 'vitest';

// 滚动节流是时序逻辑，用假计时器测。
// DOM 用真实的 jsdom（anchorAt 依赖 Node.ELEMENT_NODE、getComputedStyle、
// 布局尺寸），只把 chrome.storage 与 localStorage 换成可控桩。
//
// 注意：jsdom 没有布局，getBoundingClientRect 全为 0，anchorAt 会因
// rect.height <= 0 返回 null。所以这里直接给目标段落打桩一个矩形，
// 让采样能产出锚点——我们要测的是"何时写、写到哪"，不是几何。


function installChrome(onSet: (items: Record<string, unknown>) => void) {
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        async get() { return {}; },
        async set(items: Record<string, unknown>) { onSet(items); },
      },
    },
  });
}

/** 造一段可被 caretPositionFromPoint 命中的正文，并给它一个非零矩形 */
function seedDom() {
  document.body.innerHTML = '';
  const p = document.createElement('p');
  p.id = 'target';
  p.textContent = '一段用于测试节流的正文内容，需要足够长。';
  document.body.appendChild(p);

  p.getBoundingClientRect = () =>
    ({ top: 100, height: 200, bottom: 300, left: 0, right: 800, width: 800, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;

  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => ({ offsetNode: p.firstChild, offset: 0 }),
  });

  return p;
}

function collectKeys(onSet: (items: Record<string, unknown>) => void) {
  const keys: string[] = [];
  installChrome(items => { keys.push(...Object.keys(items)); onSet(items); });
  return keys;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  seedDom();
});

describe('滚动采样节流', () => {
  it('滚动时写入 chrome.storage.local：页面记录 + 站点记录', async () => {
    const keys = collectKeys(() => {});
    await import('../src/content');

    window.dispatchEvent(new Event('scroll'));

    // 页面记录用于本页恢复，站点记录用于从域名进来时的跨章节提示
    expect(keys.some(k => k.startsWith('lal:m:'))).toBe(true);
    expect(keys.some(k => k.startsWith('lal:site:'))).toBe(true);
  });

  it('节流窗口内的连续滚动不重复写', async () => {
    let pageWrites = 0;
    collectKeys(items => {
      if (Object.keys(items).some(k => k.startsWith('lal:m:'))) pageWrites++;
    });
    await import('../src/content');

    window.dispatchEvent(new Event('scroll'));
    const afterFirst = pageWrites;
    expect(afterFirst).toBeGreaterThan(0);

    for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('scroll'));
    expect(pageWrites).toBe(afterFirst);
  });

  it('窗口末尾的尾部采样会补写一次', async () => {
    // 每次采样会写两个键（页面记录 + 站点记录），
    // 所以这里数"页面记录"的次数，而不是 set 的调用次数。
    let pageWrites = 0;
    collectKeys(items => {
      if (Object.keys(items).some(k => k.startsWith('lal:m:'))) pageWrites++;
    });
    await import('../src/content');

    window.dispatchEvent(new Event('scroll'));
    const afterFirst = pageWrites;

    for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(600);

    expect(pageWrites).toBe(afterFirst + 1);
  });

  it('窗口过后再滚动会立刻写', async () => {
    let pageWrites = 0;
    collectKeys(items => {
      if (Object.keys(items).some(k => k.startsWith('lal:m:'))) pageWrites++;
    });
    await import('../src/content');

    window.dispatchEvent(new Event('scroll'));
    const first = pageWrites;
    await vi.advanceTimersByTimeAsync(600);
    window.dispatchEvent(new Event('scroll'));

    expect(pageWrites).toBeGreaterThan(first);
  });

  it('visibilitychange 到 hidden 时同步写 localStorage', async () => {
    collectKeys(() => {});
    await import('../src/content');

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    const keys = Object.keys(localStorage).filter(k => k.startsWith('lal:r:hidden:'));
    expect(keys.length).toBe(1);
  });

  it('visibilitychange 到 visible 时不写（只在 hidden 时保命写）', async () => {
    collectKeys(() => {});
    await import('../src/content');

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(Object.keys(localStorage).filter(k => k.startsWith('lal:r:')).length).toBe(0);
  });

  it('pagehide 写自己的键，不与 hidden 混用', async () => {
    collectKeys(() => {});
    await import('../src/content');

    window.dispatchEvent(new Event('pagehide'));

    expect(Object.keys(localStorage).filter(k => k.startsWith('lal:r:pagehide:')).length).toBe(1);
    expect(Object.keys(localStorage).filter(k => k.startsWith('lal:r:hidden:')).length).toBe(0);
  });

  it('两个事件都触发时两个键都存在（ADR-0002）', async () => {
    collectKeys(() => {});
    await import('../src/content');

    window.dispatchEvent(new Event('pagehide'));
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));

    expect(Object.keys(localStorage).filter(k => k.startsWith('lal:r:pagehide:')).length).toBe(1);
    expect(Object.keys(localStorage).filter(k => k.startsWith('lal:r:hidden:')).length).toBe(1);
  });

  it('取不到锚点时不写任何东西', async () => {
    // 先让取点失败，再导入：这样连导入时的首次采样也取不到锚点
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => null,
    });

    let count = 0;
    collectKeys(() => { count++; });
    await import('../src/content');

    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(600);

    expect(count).toBe(0);
    expect(Object.keys(localStorage).length).toBe(0);
  });
});

