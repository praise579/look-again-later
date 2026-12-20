import type { Anchor } from './anchor';

/**
 * 一个已保存的阅读位置。
 * 键是页面键（见 anchor.ts 的 pageKey），值是它。
 */
export type Saved = {
  anchor: Anchor;
  savedAt: number;
};

/** chrome.storage.local 的键前缀：滚动中异步写，抗崩溃与 tab discard */
const MAIN_PREFIX = 'lal:m:';
/**
 * localStorage 保命写的键前缀：卸载期同步写。
 * 两个卸载事件各写自己的键——实测它们同时注册时会互相覆盖，
 * 分开写才能保证至少一份存活。见 ADR-0002。
 */
const RESCUE_PREFIX = 'lal:r:';

/** 卸载事件来源。两者都要注册，因为各自的可靠性结论互相矛盾 */
export type RescueSource = 'pagehide' | 'hidden';

function mainArea(): chrome.storage.StorageArea | undefined {
  return globalThis.chrome?.storage?.local;
}

/** 滚动中调用：异步写主存储，扛崩溃与 tab discard */
export async function saveMain(pageKey: string, saved: Saved): Promise<void> {
  const area = mainArea();
  if (!area) return;
  try {
    await area.set({ [`${MAIN_PREFIX}${pageKey}`]: saved });
  } catch (err) {
    // 存储写失败不该影响阅读，下次滚动会再写。
    // 留一行痕迹，否则排障时完全看不到。
    console.debug('[look-again-later] 主存储写入失败', err);
  }
}

/**
 * 卸载期调用：同步写 localStorage。
 * 必须是同步的——异步事务在卸载期没有送达保证。
 */
export function saveRescue(
  pageKey: string,
  source: RescueSource,
  saved: Saved,
): void {
  try {
    localStorage.setItem(`${RESCUE_PREFIX}${source}:${pageKey}`, JSON.stringify(saved));
  } catch {
    // 配额满或隐私模式：放弃这次保命写，不打断卸载流程
  }
}

/** 校验一个已解析的值；结构不对当作没有 */
function coerce(v: unknown): Saved | null {
  const s = v as Saved | null | undefined;
  return typeof s?.savedAt === 'number' && s.anchor ? s : null;
}

/** 读 localStorage 里的 JSON 字符串 */
function parse(raw: string | null | undefined): Saved | null {
  if (!raw) return null;
  try {
    return coerce(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 收集三个来源里最新的那份；都没有则返回 null */
export async function loadSaved(pageKey: string): Promise<Saved | null> {
  const candidates: (Saved | null)[] = [];

  for (const source of ['pagehide', 'hidden'] as const) {
    try {
      candidates.push(parse(localStorage.getItem(`${RESCUE_PREFIX}${source}:${pageKey}`)));
    } catch {
      candidates.push(null);
    }
  }

  const area = mainArea();
  if (area) {
    try {
      const key = `${MAIN_PREFIX}${pageKey}`;
      const got = await area.get(key);
      // chrome.storage 返回的已经是解析好的对象，不必再序列化一次
      candidates.push(coerce(got?.[key]));
    } catch {
      candidates.push(null);
    }
  }

  let newest: Saved | null = null;
  for (const c of candidates) {
    if (c && (!newest || c.savedAt > newest.savedAt)) newest = c;
  }
  return newest;
}

// --- 站点级最近位置 ---
//
// 一个文档站常被切成很多"页面"（docsify 用 #/chapter8 区分章节，
// 每章一个 pageKey）。只按页面存的话，从站点根进来时什么都读不到，
// 用户读到 8.2.1 再输入域名，会被扔回首页。
//
// 所以额外按域名存一份"最近读到哪"，站点根上据此提示。
// 只提示不自动跳：从域名进来时自动跳走可能违背用户意图
// （他可能就是想看首页），而提示把决定权留给他。

/** 站点级记录的键前缀，后面接域名 */
const SITE_PREFIX = 'lal:site:';
/** 站点记录的有效期。超过就不提示，避免半年后被弹到旧位置 */
const SITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SiteRecent = {
  anchor: Anchor;
  savedAt: number;
  /** 上次阅读的完整 URL，点击提示时跳到这里 */
  href: string;
};

/** 站点键：按域名（协议 + 主机 + 端口）划分 */
function siteKey(href: string): string {
  const u = new URL(href);
  return `${SITE_PREFIX}${u.origin}`;
}

/** 记下"这个站点最近读到哪"。滚动采样与卸载时调用 */
export async function saveSiteRecent(href: string, recent: SiteRecent): Promise<void> {
  const area = mainArea();
  if (!area) return;
  try {
    await area.set({ [siteKey(href)]: recent });
  } catch (err) {
    console.debug('[look-again-later] 站点记录写入失败', err);
  }
}

/**
 * 读这个站点最近读到哪。
 * 返回 null 的情况：没有记录、记录过期、记录就来自当前页。
 * 最后一条很重要——否则当前页会给自己弹一个"上次读到"的提示。
 */
export async function loadSiteRecent(href: string): Promise<SiteRecent | null> {
  const area = mainArea();
  if (!area) return null;
  try {
    const key = siteKey(href);
    const got = await area.get(key);
    const raw = got?.[key] as SiteRecent | undefined;
    if (!raw || typeof raw.savedAt !== 'number' || !raw.anchor || !raw.href) return null;
    if (Date.now() - raw.savedAt > SITE_TTL_MS) return null;
    // 记录来自当前页：不提示自己
    if (raw.href === href) return null;
    return raw;
  } catch {
    return null;
  }
}
