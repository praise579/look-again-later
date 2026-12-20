import { beforeEach, describe, expect, it, vi } from 'vitest';

// restore.ts 依赖 document、ResizeObserver、window.scrollBy。
// 用 jsdom 的真实 DOM，只给目标段落打桩矩形——jsdom 没有布局。

type RestoreModule = typeof import('../src/restore');

function seedParagraph(id: string, text = '一段正文内容，用于测试恢复。') {
  const p = document.createElement('p');
  p.id = id;
  p.textContent = text;
  document.body.appendChild(p);
  return p;
}

function stubRect(el: Element, top: number, height: number) {
  el.getBoundingClientRect = () =>
    ({ top, height, bottom: top + height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
}

function installChrome(saved: unknown) {
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        async get() {
          return saved ? { 'lal:m:k': saved } : {};
        },
        async set() {},
      },
    },
  });
}

async function loadModule(): Promise<RestoreModule> {
  vi.resetModules();
  return import('../src/restore');
}

// jsdom 没有 ResizeObserver，打一个只记录回调的桩；
// 测试用 advanceTimersByTime 驱动 setInterval，不依赖它主动触发。
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: () => void;
  disconnected = false;
  constructor(cb: () => void) {
    this.callback = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe() {}
  disconnect() { this.disconnected = true; }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  // jsdom 的 history 没有 scrollRestoration 属性，补一个可写的
  Object.defineProperty(history, 'scrollRestoration', {
    configurable: true,
    writable: true,
    value: 'auto',
  });
  document.body.innerHTML = '';
  document.documentElement.innerHTML = '<head></head><body></body>';
  localStorage.clear();
  // 清掉可能残留的线索与提示
  document.querySelectorAll('.lal-cue, .lal-hint').forEach(el => el.remove());
});

describe('takeOverScrollRestoration', () => {
  it('把 history.scrollRestoration 设为 manual', async () => {
    const { takeOverScrollRestoration } = await loadModule();
    takeOverScrollRestoration();
    expect(history.scrollRestoration).toBe('manual');
  });
});

describe('restore', () => {
  const anchor = { tag: 'P', id: 'target', probe: '一段正文内容', frac: 0.5 };

  it('没有已存位置时返回 skipped', async () => {
    installChrome(null);
    const { restore } = await loadModule();
    expect(await restore('k')).toBe('skipped');
  });

  it('URL 带 hash 时不恢复（hash 优先）', async () => {
    installChrome({ anchor, savedAt: 1 });
    seedParagraph('target');
    window.location.hash = '#section';
    try {
      const { restore } = await loadModule();
      expect(await restore('k')).toBe('skipped');
    } finally {
      window.location.hash = '';
    }
  });

  it('hash 路由站点的章节 hash 不阻止恢复', async () => {
    installChrome({ anchor, savedAt: 1 });
    const p = seedParagraph('target');
    stubRect(p, 600, 200);
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    // docsify 的章节 URL 形如 #/./chapter4/第四章
    window.location.hash = '#/./chapter4/第四章';
    try {
      const { restore } = await loadModule();
      expect(await restore('k')).toBe('restored');
      expect(scrolled.length).toBeGreaterThan(0);
    } finally {
      window.location.hash = '';
    }
  });

  it('hash 是 #/ 时仍恢复（hash 路由站点的默认路由）', async () => {
    installChrome({ anchor, savedAt: 1 });
    const p = seedParagraph('target');
    stubRect(p, 600, 200);
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    // docsify 这类站点的 URL 恒为 .../#/，不是锚点意图
    window.location.hash = '#/';
    try {
      const { restore } = await loadModule();
      expect(await restore('k')).toBe('restored');
      expect(scrolled.length).toBeGreaterThan(0);
    } finally {
      window.location.hash = '';
    }
  });

  it('块就绪时立刻恢复并返回 restored', async () => {
    installChrome({ anchor, savedAt: 1 });
    const p = seedParagraph('target');
    stubRect(p, 600, 200);
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    const { restore } = await loadModule();
    expect(await restore('k')).toBe('restored');
    expect(scrolled.length).toBeGreaterThan(0);
  });

  it('恢复成功后画出位置线索', async () => {
    installChrome({ anchor, savedAt: 1 });
    const p = seedParagraph('target');
    stubRect(p, 600, 200);
    window.scrollBy = (() => {}) as typeof window.scrollBy;

    const { restore } = await loadModule();
    await restore('k');
    expect(document.querySelector('.lal-cue')).not.toBeNull();
  });

  it('块找不到时超时后给提示而不跳转', async () => {
    installChrome({ anchor, savedAt: 1 });
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    const { restore } = await loadModule();
    const promise = restore('k');

    // 推进超过恢复窗口
    await vi.advanceTimersByTimeAsync(3500);
    const result = await promise;

    expect(result).toBe('hinted');
    expect(scrolled.length).toBe(0);
    expect(document.querySelector('.lal-hint')).not.toBeNull();
  });

  it('提示条显示上次读到的文本前 32 字', async () => {
    installChrome({ anchor: { ...anchor, probe: '这是一段很长很长的正文内容用来验证提示条的截断行为是否正确无误' }, savedAt: 1 });
    window.scrollBy = (() => {}) as typeof window.scrollBy;

    const { restore } = await loadModule();
    const promise = restore('k');
    await vi.advanceTimersByTimeAsync(3500);
    await promise;

    const hint = document.querySelector('.lal-hint');
    expect(hint?.textContent).toContain('这是一段很长很长的正文内容用来验证提示条的截断');
  });

  it('块晚到时在恢复窗口内重试成功', async () => {
    installChrome({ anchor, savedAt: 1 });
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    const { restore } = await loadModule();
    const promise = restore('k');

    // 一开始块不存在
    await vi.advanceTimersByTimeAsync(500);
    expect(scrolled.length).toBe(0);

    // 内容长出来了
    const p = seedParagraph('target');
    stubRect(p, 400, 200);
    await vi.advanceTimersByTimeAsync(400);

    expect(await promise).toBe('restored');
    expect(scrolled.length).toBeGreaterThan(0);
  });

  it('用户在恢复前自己滚动时放弃恢复', async () => {
    installChrome({ anchor, savedAt: 1 });
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    const { restore } = await loadModule();
    const promise = restore('k');

    await vi.advanceTimersByTimeAsync(200);
    window.dispatchEvent(new Event('scroll'));

    expect(await promise).toBe('hinted');
    expect(scrolled.length).toBe(0);
  });

  it('点击提示条才跳转', async () => {
    installChrome({ anchor, savedAt: 1 });
    const scrolled: number[] = [];
    window.scrollBy = ((_x: number, y: number) => { scrolled.push(y); }) as typeof window.scrollBy;

    const { restore } = await loadModule();
    const promise = restore('k');
    await vi.advanceTimersByTimeAsync(3500);
    await promise;

    expect(scrolled.length).toBe(0);

    // 块在点击时已出现
    const p = seedParagraph('target');
    stubRect(p, 700, 200);
    (document.querySelector('.lal-hint') as HTMLElement).click();

    expect(scrolled.length).toBeGreaterThan(0);
    expect(document.querySelector('.lal-hint')).toBeNull();
  });
});
