import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadSaved,
  loadSiteRecent,
  saveMain,
  saveRescue,
  saveSiteRecent,
  type Saved,
} from '../src/store';

// 用真实的 localStorage（jsdom 提供），chrome.storage.local 用内存桩。
// 关键是验证"两个卸载事件各写自己的键，互不覆盖"——这是 ADR-0002 的
// 全部理由：实测两者同时注册时只有 pagehide 的键存活。

type Store = Record<string, unknown>;

function installChromeStub(): Store {
  const data: Store = {};
  const area = {
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: { local: area },
  };
  return data;
}

const anchor = {
  tag: 'P',
  id: 'p1',
  probe: '一段正文',
  frac: 0.4,
};

function savedAt(t: number): Saved {
  return { anchor, savedAt: t };
}

beforeEach(() => {
  localStorage.clear();
  installChromeStub();
});

describe('saveMain', () => {
  it('写入 chrome.storage.local', async () => {
    const data = installChromeStub();
    await saveMain('https://x.dev/doc', savedAt(1000));
    expect(data['lal:m:https://x.dev/doc']).toEqual(savedAt(1000));
  });

  it('没有 chrome.storage 时静默跳过，不抛错', async () => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    await expect(saveMain('https://x.dev/doc', savedAt(1))).resolves.toBeUndefined();
  });

  it('底层写失败不抛错（下次滚动会再写）', async () => {
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: { local: { set: async () => { throw new Error('quota'); }, get: async () => ({}) } },
    };
    // 失败时 store 会打一行 console.debug，这里静音避免污染测试输出
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await expect(saveMain('k', savedAt(1))).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('saveRescue', () => {
  it('两个卸载事件写不同的键', () => {
    saveRescue('https://x.dev/doc', 'pagehide', savedAt(1000));
    saveRescue('https://x.dev/doc', 'hidden', savedAt(2000));

    expect(localStorage.getItem('lal:r:pagehide:https://x.dev/doc')).not.toBeNull();
    expect(localStorage.getItem('lal:r:hidden:https://x.dev/doc')).not.toBeNull();
  });

  it('后写的覆盖不了先写的（这正是分键的目的）', () => {
    saveRescue('k', 'pagehide', savedAt(1000));
    saveRescue('k', 'hidden', savedAt(2000));

    const a = JSON.parse(localStorage.getItem('lal:r:pagehide:k')!) as Saved;
    const b = JSON.parse(localStorage.getItem('lal:r:hidden:k')!) as Saved;
    expect(a.savedAt).toBe(1000);
    expect(b.savedAt).toBe(2000);
  });
});

describe('loadSaved', () => {
  it('三个来源都没有时返回 null', async () => {
    expect(await loadSaved('k')).toBeNull();
  });

  it('取最新的一份：localStorage 比 chrome.storage 新', async () => {
    const data = installChromeStub();
    data['lal:m:k'] = savedAt(1000);
    saveRescue('k', 'pagehide', savedAt(2000));

    const got = await loadSaved('k');
    expect(got?.savedAt).toBe(2000);
  });

  it('取最新的一份：chrome.storage 比 localStorage 新', async () => {
    const data = installChromeStub();
    data['lal:m:k'] = savedAt(3000);
    saveRescue('k', 'hidden', savedAt(1000));

    const got = await loadSaved('k');
    expect(got?.savedAt).toBe(3000);
  });

  it('两个卸载键都在时取较新的那个', async () => {
    saveRescue('k', 'pagehide', savedAt(1000));
    saveRescue('k', 'hidden', savedAt(2500));

    const got = await loadSaved('k');
    expect(got?.savedAt).toBe(2500);
  });

  it('损坏的 JSON 当作没有，不抛错', async () => {
    localStorage.setItem('lal:r:pagehide:k', '{not json');
    expect(await loadSaved('k')).toBeNull();
  });

  it('结构不对的 JSON 当作没有', async () => {
    localStorage.setItem('lal:r:pagehide:k', JSON.stringify({ anchor: null }));
    expect(await loadSaved('k')).toBeNull();
  });

  it('不同页面键互不干扰', async () => {
    const data = installChromeStub();
    data['lal:m:a'] = savedAt(1000);
    data['lal:m:b'] = savedAt(2000);

    expect((await loadSaved('a'))?.savedAt).toBe(1000);
    expect((await loadSaved('b'))?.savedAt).toBe(2000);
  });
});

describe('站点级最近位置（跨章节）', () => {
  it('记录后能按站点取回', async () => {
    const data = installChromeStub();
    await saveSiteRecent('https://doc.dev/a', {
      anchor: { tag: 'P', id: 'p1', probe: '内容', frac: 0.3 },
      savedAt: Date.now() - 1000,
      href: 'https://doc.dev/#/./chapter8/第八章',
    });
    const got = await loadSiteRecent('https://doc.dev/other');
    expect(got?.href).toBe('https://doc.dev/#/./chapter8/第八章');
    void data;
  });

  it('同一站点的不同页面共用一个站点记录，后写的覆盖先写的', async () => {
    installChromeStub();
    const now = Date.now();
    await saveSiteRecent('https://doc.dev/a', { anchor, savedAt: now - 2000, href: 'https://doc.dev/#/ch1' });
    await saveSiteRecent('https://doc.dev/b', { anchor, savedAt: now - 1000, href: 'https://doc.dev/#/ch2' });

    const got = await loadSiteRecent('https://doc.dev/c');
    expect(got?.href).toBe('https://doc.dev/#/ch2');
  });

  it('不同域名互不干扰', async () => {
    installChromeStub();
    const now = Date.now();
    await saveSiteRecent('https://a.dev/x', { anchor, savedAt: now - 2000, href: 'https://a.dev/#/ch1' });
    await saveSiteRecent('https://b.dev/x', { anchor, savedAt: now - 1000, href: 'https://b.dev/#/ch2' });

    expect((await loadSiteRecent('https://a.dev/y'))?.href).toBe('https://a.dev/#/ch1');
    expect((await loadSiteRecent('https://b.dev/y'))?.href).toBe('https://b.dev/#/ch2');
  });

  it('超过 30 天的记录不再返回', async () => {
    installChromeStub();
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    await saveSiteRecent('https://doc.dev/a', { anchor, savedAt: old, href: 'https://doc.dev/#/ch1' });
    expect(await loadSiteRecent('https://doc.dev/b')).toBeNull();
  });

  it('29 天前的记录仍然返回', async () => {
    installChromeStub();
    const recent = Date.now() - 29 * 24 * 60 * 60 * 1000;
    await saveSiteRecent('https://doc.dev/a', { anchor, savedAt: recent, href: 'https://doc.dev/#/ch1' });
    expect((await loadSiteRecent('https://doc.dev/b'))?.href).toBe('https://doc.dev/#/ch1');
  });

  it('记录来自当前页本身时不返回（避免自己提示自己）', async () => {
    installChromeStub();
    await saveSiteRecent('https://doc.dev/#/ch1', { anchor, savedAt: Date.now(), href: 'https://doc.dev/#/ch1' });
    expect(await loadSiteRecent('https://doc.dev/#/ch1')).toBeNull();
  });
});

describe('ADR-0002：卸载期双写不丢数据', () => {
  it('两个事件都触发时，两份数据都在', async () => {
    // 模拟真实卸载：两个事件几乎同时触发
    saveRescue('k', 'pagehide', savedAt(1000));
    saveRescue('k', 'hidden', savedAt(1001));

    const got = await loadSaved('k');
    expect(got).not.toBeNull();
    expect(got?.savedAt).toBe(1001);
  });

  it('只有 pagehide 触发时仍能取回', async () => {
    saveRescue('k', 'pagehide', savedAt(1000));
    expect((await loadSaved('k'))?.savedAt).toBe(1000);
  });

  it('只有 visibilitychange 触发时仍能取回', async () => {
    // iOS 上 pagehide 可能完全不发，这是 ADR-0002 的另一半理由
    saveRescue('k', 'hidden', savedAt(1000));
    expect((await loadSaved('k'))?.savedAt).toBe(1000);
  });
});
