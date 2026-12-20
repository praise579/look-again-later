// 再定向时间（time-to-reorient）的埋点。
//
// 定义见 GLOSSARY.md：从页面可交互起，到读者重新找到上次阅读句子所耗的时间。
// 这是本项目唯一的成功指标。
//
// 起止点：
// - 起点 = 恢复动作完成
// - 终点 = 用户首次主动滚动
// - 未滚动就离开 → 记作删失（censored），保留在样本里
//
// 为什么用输入事件而不是 scroll 事件：恢复本身会程序性滚动并触发 scroll，
// 用它当终点会把恢复耗时算成零。wheel / keydown / touchstart / pointerdown
// 只有真人操作才会产生。

/** 指标存储键。用 chrome.storage.local 而不是 localStorage：
 *  localStorage 是按 origin 隔离的，读不同文档站的数据要分别打开那些站，
 *  没法在一个展示页里聚合。 */
const METRICS_KEY = 'lal:metrics';

/** 最多保留多少条样本。够看趋势就行，不做长期存储 */
const MAX_SAMPLES = 200;

export type Sample = {
  pageKey: string;
  /** 恢复完成到首次主动滚动的毫秒数 */
  ttr: number | null;
  /** true 表示用户没滚动就离开了，ttr 为 null */
  censored: boolean;
  at: number;
};

type Area = chrome.storage.StorageArea | undefined;

function area(): Area {
  return globalThis.chrome?.storage?.local;
}

/** 记录一条样本，保留最新的 MAX_SAMPLES 条 */
async function record(sample: Sample): Promise<void> {
  const store = area();
  if (!store) return;
  try {
    const got = await store.get(METRICS_KEY);
    const prev = Array.isArray(got?.[METRICS_KEY]) ? (got[METRICS_KEY] as Sample[]) : [];
    const next = [sample, ...prev].slice(0, MAX_SAMPLES);
    await store.set({ [METRICS_KEY]: next });
  } catch {
    // 埋点失败不该影响阅读
  }
}

/**
 * 开始测量。恢复成功后调用。
 * 返回一个取消函数，用于 SPA 换页时丢弃未完成的测量。
 */
export function beginReorientMeasure(pageKey: string): () => void {
  const startedAt = performance.now();

  const stop = () => {
    window.removeEventListener('wheel', onIntent, true);
    window.removeEventListener('keydown', onIntent, true);
    window.removeEventListener('touchstart', onIntent, true);
    window.removeEventListener('pagehide', onLeave);
    document.removeEventListener('visibilitychange', onVisibility);
  };

  const onIntent = () => {
    stop();
    void record({
      pageKey,
      ttr: Math.round(performance.now() - startedAt),
      censored: false,
      at: Date.now(),
    });
  };

  const onLeave = () => {
    stop();
    // 删失：用户没滚动就走了，不丢弃这个样本
    void record({ pageKey, ttr: null, censored: true, at: Date.now() });
  };

  // 只认规格列的三种主动滚动：滚轮 / 键盘 / 触控。
  // 不监听 pointerdown：鼠标点击正文或复制文字会提前结束测量，ttr 偏小。
  //
  // 捕获阶段监听，避免站点 stopPropagation 挡掉
  window.addEventListener('wheel', onIntent, { capture: true, passive: true });
  window.addEventListener('keydown', onIntent, { capture: true, passive: true });
  window.addEventListener('touchstart', onIntent, { capture: true, passive: true });

  // 删失要挂两个事件：iOS 上 pagehide 可能完全不发，
  // 只有 visibilitychange→hidden 可靠（mvp.md 怪癖 7）。
  window.addEventListener('pagehide', onLeave);
  document.addEventListener('visibilitychange', onVisibility);

  function onVisibility() {
    if (document.visibilityState === 'hidden') onLeave();
  }

  // 取消即移除监听器。stop() 同步生效，之后到达的事件不会再记录，
  // 所以不需要额外的 done 标记（实测加与不加行为一致）。
  return stop;
}

/** 读全部样本，供展示页使用 */
export async function readMetrics(): Promise<Sample[]> {
  const store = area();
  if (!store) return [];
  try {
    const got = await store.get(METRICS_KEY);
    return Array.isArray(got?.[METRICS_KEY]) ? (got[METRICS_KEY] as Sample[]) : [];
  } catch {
    return [];
  }
}

/** 清空样本，供展示页使用 */
export async function clearMetrics(): Promise<void> {
  const store = area();
  if (!store) return;
  try {
    await store.set({ [METRICS_KEY]: [] });
  } catch {
    // 忽略
  }
}
