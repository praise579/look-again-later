import { findBlock, isRouteHash, scrollToAnchor, SAMPLE_RATIO } from './anchor';
import type { Anchor } from './anchor';
import { info, warn } from './log';
import { loadSaved } from './store';

/**
 * 恢复窗口：内容懒加载时块位置会变，最多重试这么久。
 * 3 秒是规格值。超时后按"匹配失败"处理，不跳转。
 */
const RESTORE_WINDOW_MS = 3000;
/** 重试间隔。ResizeObserver 之外再挂一个定时器兜底 */
const RETRY_INTERVAL_MS = 150;

/** 位置线索：左边距一条淡出竖线 */
const CUE_CLASS = 'lal-cue';
const CUE_FADE_MS = 1500;

/** 提示条：匹配失败时告知上次读到哪，点击才跳 */
const HINT_CLASS = 'lal-hint';

const STYLE_ID = 'lal-style';

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .${CUE_CLASS} {
      position: fixed;
      left: 0;
      width: 2px;
      background: currentColor;
      opacity: 0.35;
      pointer-events: none;
      z-index: 2147483647;
      transition: opacity ${CUE_FADE_MS}ms ease-out;
    }
    .${HINT_CLASS} {
      position: fixed;
      right: 16px;
      bottom: 16px;
      max-width: 320px;
      padding: 10px 12px;
      font: 13px/1.5 system-ui, sans-serif;
      color: #fff;
      background: rgba(30, 30, 30, 0.92);
      border-radius: 8px;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25);
      cursor: pointer;
      z-index: 2147483647;
    }
    .${HINT_CLASS}:hover { background: rgba(30, 30, 30, 1); }
  `;
  document.head.appendChild(style);
}

/** 在视口左侧画出"你上次读到这里"的竖线 */
function showCue(top: number, height: number): void {
  ensureStyle();
  const cue = document.createElement('div');
  cue.className = CUE_CLASS;
  cue.style.top = `${Math.round(top)}px`;
  cue.style.height = `${Math.round(height)}px`;
  document.documentElement.appendChild(cue);

  // 淡出后移除，不在页面上留下常驻节点
  setTimeout(() => {
    cue.style.opacity = '0';
    setTimeout(() => cue.remove(), CUE_FADE_MS);
  }, CUE_FADE_MS);
}

/** 右下角提示：上次读到哪，点击才跳过去 */
export function showHint(anchor: Anchor, onJump: () => void): void {
  ensureStyle();
  document.querySelector(`.${HINT_CLASS}`)?.remove();

  const hint = document.createElement('div');
  hint.className = HINT_CLASS;
  const preview = anchor.probe.slice(0, 32);
  hint.textContent = `上次读到「${preview}」— 点击继续`;
  hint.addEventListener('click', () => {
    onJump();
    hint.remove();
  });
  document.documentElement.appendChild(hint);
}

/** 滚到锚点，返回块的视口坐标用于画线索；失败返回 null */
function applyAnchor(anchor: Anchor, cy: number): { top: number; height: number } | null {
  if (!scrollToAnchor(document, anchor, cy)) return null;
  const block = findBlock(document, anchor);
  if (!block) return null;
  const rect = block.getBoundingClientRect();
  return { top: rect.top, height: rect.height };
}

/**
 * 尝试恢复一次。只有真正滚动到位才算成功。
 * 超时不算成功——那是调用方要区分处理的情况。
 */
function attemptRestore(anchor: Anchor, cy: number): boolean {
  const applied = applyAnchor(anchor, cy);
  if (!applied) return false;
  info('恢复成功', { top: Math.round(applied.top), height: Math.round(applied.height), scrollY: Math.round(window.scrollY) });
  showCue(applied.top, applied.height);
  return true;
}

/**
 * 恢复阅读位置。
 *
 * 决策依据（docs/research/resumption-theory.md）：
 * - 位置是中等强度的提取线索，但线索被改动时恢复反而有害
 *   （Hodgetts & Jones 2006），所以匹配失败时不跳转
 * - 需要一个可感知的边界标记（Dodhia & Dismukes 2008），所以画竖线
 */
export async function restore(pageKey: string): Promise<'restored' | 'hinted' | 'skipped'> {
  info('restore 开始', { pageKey: pageKey.slice(-60), hash: location.hash || '(无)' });

  // hash 优先：用户点了锚点链接，意图明确，不覆盖。
  //
  // 但 hash 路由站点（docsify / VuePress）的 hash 是**页面身份**，
  // 不是锚点意图。它们的 URL 形如 `#/./chapter4/第四章`，
  // 按"带 hash 就跳过"会让整本书永远不恢复。
  // 判据与 pageKey 共用 isRouteHash，两处必须一致。
  if (location.hash && !isRouteHash(location.hash)) {
    info('restore 跳过：URL 带锚点 hash', location.hash);
    return 'skipped';
  }

  const saved = await loadSaved(pageKey);
  if (!saved) {
    info('restore 跳过：没有已存位置');
    return 'skipped';
  }

  const anchor = saved.anchor;
  info('restore 读到锚点', {
    tag: anchor.tag,
    id: anchor.id,
    frac: anchor.frac,
    probe: anchor.probe.slice(0, 24),
    ageMs: Date.now() - saved.savedAt,
  });
  const cy = Math.round(window.innerHeight * SAMPLE_RATIO);
  const deadline = Date.now() + RESTORE_WINDOW_MS;

  // 先试一次：内容已就绪时立刻恢复，不必等
  if (attemptRestore(anchor, cy)) return 'restored';

  // 内容还没长到位：等它长高再试，直到超时
  return new Promise<'restored' | 'hinted'>(resolve => {
    let done = false;

    const finish = (result: 'restored' | 'hinted') => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearInterval(timer);
      window.removeEventListener('scroll', onUserScroll);
      resolve(result);
    };

    const observer = new ResizeObserver(() => {
      if (attemptRestore(anchor, cy)) {
        finish('restored');
        return;
      }
      // 内容一直长不高也要有尽头，否则 ResizeObserver 会无限重试
      if (Date.now() > deadline) giveUp();
    });
    observer.observe(document.documentElement);

    const giveUp = () => {
      // 超时：块始终没出现，改为提示而不跳转
      warn('恢复超时，改为提示', { waitedMs: RESTORE_WINDOW_MS, docHeight: document.documentElement.scrollHeight });
      showHint(anchor, () => {
        info('用户点击提示条，再试一次');
        const applied = applyAnchor(anchor, cy);
        if (applied) {
          showCue(applied.top, applied.height);
        } else {
          warn('点击后仍找不到锚点——提示条无法跳转');
        }
      });
      finish('hinted');
    };

    const timer = setInterval(() => {
      if (attemptRestore(anchor, cy)) {
        finish('restored');
        return;
      }
      if (Date.now() > deadline) giveUp();
    }, RETRY_INTERVAL_MS);

    // 用户在恢复前自己滚动 → 放弃自动恢复，尊重手动意图。
    // 但仍给一条提示，用户想回去时点一下就行。
    const onUserScroll = () => {
      if (Date.now() >= deadline) return;
      showHint(anchor, () => {
        const applied = applyAnchor(anchor, cy);
        if (applied) showCue(applied.top, applied.height);
      });
      finish('hinted');
    };
    window.addEventListener('scroll', onUserScroll, { passive: true, once: true });
  });
}

/**
 * 接管滚动恢复。
 * 实测 history.scrollRestoration='manual' 只对 reload 生效，
 * back/forward 仍会被浏览器恢复，所以必须在 pageshow/popstate 后再覆盖。
 */
export function takeOverScrollRestoration(): void {
  if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
  }
}
