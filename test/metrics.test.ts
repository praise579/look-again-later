import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beginReorientMeasure, clearMetrics, readMetrics } from '../src/metrics';

// 再定向时间的口径（GLOSSARY.md）：
// - 起点 = 恢复完成
// - 终点 = 用户首次主动滚动
// - 未滚动就离开 = 删失，保留在样本里
//
// 关键点：用 wheel/keydown/touchstart/pointerdown 而不是 scroll，
// 因为恢复本身会程序性滚动并触发 scroll，用它当终点会把耗时算成零。

let store: Record<string, unknown>;

function installChrome(): void {
  store = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        async get(key: string) {
          return key in store ? { [key]: store[key] } : {};
        },
        async set(items: Record<string, unknown>) {
          Object.assign(store, items);
        },
      },
    },
  });
}

function samples(): Array<{ ttr: number | null; censored: boolean; pageKey: string }> {
  return (store['lal:metrics'] as Array<{ ttr: number | null; censored: boolean; pageKey: string }>) ?? [];
}

beforeEach(() => {
  installChrome();
  vi.useFakeTimers();
});

describe('beginReorientMeasure', () => {
  it('首次主动滚动时记录耗时', async () => {
    const stop = beginReorientMeasure('https://x.dev/doc');
    await vi.advanceTimersByTimeAsync(800);

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    await vi.advanceTimersByTimeAsync(0);

    const list = samples();
    expect(list.length).toBe(1);
    expect(list[0]?.ttr).toBe(800);
    expect(list[0]?.censored).toBe(false);
    expect(list[0]?.pageKey).toBe('https://x.dev/doc');
    stop();
  });

  it('scroll 事件不算终点（恢复本身会触发它）', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(500);

    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(0);
    stop();
  });

  it('keydown / touchstart 都算主动意图', async () => {
    for (const [name, ev] of [
      ['keydown', () => new KeyboardEvent('keydown', { key: 'ArrowDown' })],
      ['touchstart', () => new Event('touchstart')],
    ] as const) {
      installChrome();
      const stop = beginReorientMeasure(`k-${name}`);
      await vi.advanceTimersByTimeAsync(300);
      window.dispatchEvent(ev());
      await vi.advanceTimersByTimeAsync(0);
      expect(samples().length, `${name} 应记录`).toBe(1);
      stop();
    }
  });

  it('只记录第一次，后续滚动不重复记录', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(400);
    window.dispatchEvent(new WheelEvent('wheel'));
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new WheelEvent('wheel'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(1);
    stop();
  });

  it('同一次测量里 wheel 与 keydown 几乎同时到达只记一条', async () => {
    // 真人操作可能同时产生 wheel + keydown。stop() 同步移除监听器，
    // 所以第二个事件到不了回调。
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(200);

    window.dispatchEvent(new WheelEvent('wheel'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(1);
    stop();
  });

  it('pointerdown 不算终点（点击正文不该提前结束测量）', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(400);

    window.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(0);
    stop();
  });

  it('visibilitychange→hidden 记作删失（iOS 上 pagehide 可能不发）', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(900);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    const list = samples();
    expect(list.length).toBe(1);
    expect(list[0]?.censored).toBe(true);
    stop();
  });

  it('visibilitychange→visible 不记删失', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(300);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(0);
    stop();
  });

  it('滚动与离开竞争时只记一条', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(150);

    // 同一轮里先滚动再离开：滚动应当胜出，离开不该再记一条删失
    window.dispatchEvent(new WheelEvent('wheel'));
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);

    const list = samples();
    expect(list.length).toBe(1);
    expect(list[0]?.censored).toBe(false);
    stop();
  });

  it('没滚动就离开时记作删失，样本保留', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(1200);

    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);

    const list = samples();
    expect(list.length).toBe(1);
    expect(list[0]?.censored).toBe(true);
    expect(list[0]?.ttr).toBeNull();
    stop();
  });

  it('取消后不再记录', async () => {
    const stop = beginReorientMeasure('k');
    stop();
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new WheelEvent('wheel'));
    await vi.advanceTimersByTimeAsync(0);

    expect(samples().length).toBe(0);
  });

  it('新样本排在最前，最多保留 200 条', async () => {
    for (let i = 0; i < 205; i++) {
      const stop = beginReorientMeasure(`k${i}`);
      await vi.advanceTimersByTimeAsync(10);
      window.dispatchEvent(new WheelEvent('wheel'));
      await vi.advanceTimersByTimeAsync(0);
      stop();
    }
    const list = samples();
    expect(list.length).toBe(200);
    // 最新的在最前
    expect(list[0]?.pageKey).toBe('k204');
  });
});

describe('readMetrics / clearMetrics', () => {
  it('读回已记录的样本', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(250);
    window.dispatchEvent(new WheelEvent('wheel'));
    await vi.advanceTimersByTimeAsync(0);
    stop();

    const got = await readMetrics();
    expect(got.length).toBe(1);
    expect(got[0]?.ttr).toBe(250);
  });

  it('没有数据时返回空数组', async () => {
    expect(await readMetrics()).toEqual([]);
  });

  it('清空后读回空数组', async () => {
    const stop = beginReorientMeasure('k');
    await vi.advanceTimersByTimeAsync(100);
    window.dispatchEvent(new WheelEvent('wheel'));
    await vi.advanceTimersByTimeAsync(0);
    stop();

    await clearMetrics();
    expect(await readMetrics()).toEqual([]);
  });

  it('没有 chrome.storage 时静默降级', async () => {
    vi.stubGlobal('chrome', undefined);
    expect(await readMetrics()).toEqual([]);
    await expect(clearMetrics()).resolves.toBeUndefined();
    const stop = beginReorientMeasure('k');
    window.dispatchEvent(new WheelEvent('wheel'));
    await vi.advanceTimersByTimeAsync(0);
    stop();
  });
});
