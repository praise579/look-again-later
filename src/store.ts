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
