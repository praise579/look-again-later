import { anchorAt, pageKey, SAMPLE_RATIO } from './anchor';
import { info } from './log';
import { beginReorientMeasure } from './metrics';
import { restore, showHint, takeOverScrollRestoration } from './restore';
import { loadSaved, loadSiteRecent, saveMain, saveRescue, saveSiteRecent, type Saved } from './store';

// 滚动中采样的节流间隔。500ms 是规格值：
// 更密没有意义（用户还在读同一段），更疏会丢掉最后停留的位置。
const SAMPLE_INTERVAL_MS = 500;

let lastSampleAt = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function currentPageKey(): string {
  return pageKey(location.href);
}

/** 采样当前阅读位置。只读 DOM 与视口，不写存储 */
function sampleNow(): Saved | null {
  const x = Math.round(window.innerWidth * 0.5);
  const y = Math.round(window.innerHeight * SAMPLE_RATIO);
  const anchor = anchorAt(document, x, y);
  if (!anchor) {
    // 取不到锚点很常见（取点落在空白/超大容器/代码块），
    // 但连续取不到说明页面结构不受支持，值得记下来。
    info('采样未取到锚点', { x, y, scrollY: Math.round(window.scrollY) });
    return null;
  }
  info('采样成功', {
    tag: anchor.tag,
    id: anchor.id,
    frac: Number(anchor.frac.toFixed(3)),
    scrollY: Math.round(window.scrollY),
    docHeight: document.documentElement.scrollHeight,
  });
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

  // 站点级记录只在真实滚动时更新：从域名进来时据此提示上次读到哪。
  // 不在路由变化时写——那时 DOM 与 URL 可能错位，实测会把站点根
  // 记成"读到 DIV#app"，覆盖掉真正的阅读位置。
  void saveSiteRecent(location.href, {
    anchor: saved.anchor,
    savedAt: saved.savedAt,
    href: location.href,
  });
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

/**
 * 恢复当前页面的阅读位置。
 * 每次 SPA 路由变化都要重新做一遍：URL 变了就是另一篇文档。
 */
// 当前进行中的再定向测量。SPA 换页时要丢弃旧的，避免记到错误页上。
let cancelMeasure: (() => void) | null = null;

/**
 * 站点根上的跨章节提示。
 *
 * 一个文档站常被切成很多"页面"（docsify 用 #/chapter8 区分章节），
 * 只按页面存的话，从域名进来时什么都读不到——用户读到 8.2.1 再输入
 * 域名会被扔回首页。
 *
 * 这里不自动跳：从域名进来时自动跳走可能违背用户意图（他可能就是想看
 * 首页），所以只给一条提示，点击才过去。
 */
function maybeShowSiteHint(): void {
  info('检查站点级最近位置');
  void loadSiteRecent(location.href).then(recent => {
    if (!recent) {
      info('站点级最近位置不可用（无记录/已过期/就是当前页）');
      return;
    }
    info('站点有更近的阅读位置', {
      href: recent.href.slice(0, 80),
      ageMin: Math.round((Date.now() - recent.savedAt) / 60000),
    });
    showHint(recent.anchor, () => {
      location.href = recent.href;
    });
  });
}

function restoreCurrent(): void {
  const key = currentPageKey();
  info('开始恢复当前页面', { url: location.href.slice(0, 100), readyState: document.readyState });
  void restore(key).then(result => {
    info('恢复结果', result);
    // 本页没有自己的记录时，看站点里是否有更近的阅读位置
    if (result === 'skipped') maybeShowSiteHint();
    // skipped 表示压根没有已存位置或 hash 优先，不是"恢复失败"，
    // 这种情况下没有"重新定向"可言，不测量。
    if (result === 'skipped') return;

    void publishSaved();
    // restored 与 hinted 都测量：规格的起点是"恢复动作完成，
    // 或判定恢复失败"——失败时用户同样要花时间重新定向。
    cancelMeasure?.();
    cancelMeasure = beginReorientMeasure(key);
  });
}

/**
 * 监听 SPA 路由变化。
 *
 * pushState / replaceState 必须由主世界的 probe.js 转发：
 * 隔离世界里包装 history 只影响隔离世界自己的对象，页面调用的
 * 仍是原生函数（实测页面里 history.pushState 仍是 [native code]）。
 */
function watchRouteChanges(): void {
  // 记住上一次的页面键。路由变化时旧键在这里，不能现取——
  // 事件到达时 location.href 已经是新地址了。
  let lastKey = currentPageKey();

  const onRouteChange = () => {
    const key = currentPageKey();
    if (key === lastKey) return;

    // 换页了，上一页的测量不再有效
    cancelMeasure?.();
    cancelMeasure = null;

    // 先用旧键把当前位置存下来，再切到新键去恢复。
    // 顺序反了会把旧页的锚点写进新页的键。
    //
    // 这里必须显式传旧 href：DOM 还是旧页内容，但 location 已经是新地址。
    // 用 location.href 会把旧页的锚点记到新页名下（实测站点记录因此失效）。
    const saved = sampleNow();
    if (saved) {
      void saveMain(lastKey, saved);
      saveRescue(lastKey, 'hidden', saved);
    }

    lastKey = key;
    restoreCurrent();
  };

  document.addEventListener('lal:routechange', onRouteChange);
  window.addEventListener('popstate', onRouteChange);
}

// 必须在站点脚本之前接管。run_at 是 document_start，模块顶层此刻
// 就执行，满足规格"document-start 设 manual"。
takeOverScrollRestoration();

function start(): void {
  window.addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') rescue('hidden');
  });
  window.addEventListener('pagehide', () => rescue('pagehide'));

  // 恢复时机：pageshow 覆盖普通加载与 bfcache 复活。
  // 实测时序是 DCL → load → pageshow，所以 pageshow 不会早于 start()，
  // 不需要额外补一次（补了会恢复两次、画出两条线索）。
  // 实测 manual 只对 reload 生效，back/forward 仍会被浏览器恢复，
  // 所以这里必须再覆盖一次。
  window.addEventListener('pageshow', restoreCurrent);

  watchRouteChanges();

  // 不在加载时采样。首次采样会把页首锚点写进主存储，
  // 覆盖上次留下的位置——恢复就再也读不到它了。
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
info('content script 已注入', {
  url: location.href.slice(0, 100),
  viewport: `${window.innerWidth}x${window.innerHeight}`,
  docHeight: document.documentElement.scrollHeight,
});
