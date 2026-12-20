import { anchorAt, pageKey, SAMPLE_RATIO } from './anchor';
import { loadSaved, saveMain, saveRescue, type Saved } from './store';

// 滚动中采样的节流间隔。500ms 是规格值：
// 更密没有意义（用户还在读同一段），更疏会丢掉最后停留的位置。
const SAMPLE_INTERVAL_MS = 500;

let lastSampleAt = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function currentPageKey(): string {
  return pageKey(location.href);
}

function sampleNow(): Saved | null {
  const x = Math.round(window.innerWidth * 0.5);
  const y = Math.round(window.innerHeight * SAMPLE_RATIO);
  const anchor = anchorAt(document, x, y);
  if (!anchor) return null;
  return { anchor, savedAt: Date.now() };
}

/**
 * 把当前存储状态发布到 DOM，供验证脚本读取。
 *
 * content script 在隔离世界，页面的 evaluate 看不到它的 window 属性，
 * 只能通过两个世界共享的 DOM 属性传出去。
 *
 * ponytail: 生产用途只有"给验证脚本看"，恢复逻辑在 feat/04 会直接调
 * loadSaved 而不读这个属性。若验证改为从扩展侧读取，这段可整体删除。
 */
async function publishSaved(): Promise<void> {
  const saved = await loadSaved(currentPageKey());
  document.documentElement.dataset.lalSaved = saved ? JSON.stringify(saved) : '';
}

/** 采样并持久化，同时刷新发布状态 */
function persist(): void {
  const saved = sampleNow();
  if (!saved) return;
  void saveMain(currentPageKey(), saved).then(publishSaved);
}

/** 节流采样：滚动时最多每 SAMPLE_INTERVAL_MS 写一次 */
function onScroll(): void {
  const now = Date.now();
  const elapsed = now - lastSampleAt;

  if (elapsed >= SAMPLE_INTERVAL_MS) {
    lastSampleAt = now;
    persist();
    return;
  }

  // 节流窗口内：安排一次尾部采样，保证最后一次滚动也被记录
  if (pendingTimer !== null) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    lastSampleAt = Date.now();
    persist();
  }, SAMPLE_INTERVAL_MS - elapsed);
}

/**
 * 卸载期保命写，同时刷新发布状态。
 * 两个卸载事件各写各的键：实测它们同时注册时会互相覆盖，
 * 且"哪个才可靠"的结论互相矛盾。见 ADR-0002。
 */
function rescue(source: 'pagehide' | 'hidden'): void {
  const saved = sampleNow();
  if (!saved) return;
  saveRescue(currentPageKey(), source, saved);
  // 保命写是同步的，发布可以异步跟；卸载期不保证送达，
  // 但滚动中的主存储已经把状态发布过了。
  void publishSaved();
}

function start(): void {
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') rescue('hidden');
  });
  window.addEventListener('pagehide', () => rescue('pagehide'));

  // 不在加载时采样。首次采样会把页首锚点写进主存储，
  // 覆盖上次留下的位置——feat/04 的恢复就再也读不到它了。
  // 采样只由滚动触发（docs/research/local-verification-env.md 记录过这条教训）。
  //
  // 但要把"已存的位置"发布一次，验证脚本据此确认数据还在。
  // 发布是只读的，不写存储，所以不会覆盖任何东西。
  void publishSaved();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}

document.documentElement.dataset.lalInjected = '1';
console.info('[look-again-later] content script 已注入');
