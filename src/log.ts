// 运行日志。
//
// 目的：出问题时能定位到具体环节，而不是只看"没生效"。
// 日志写到两个地方：
// - console：开发时直接在页面控制台看
// - documentElement.dataset.lalLog：content script 在隔离世界，
//   页面的 console 看不到它；dataset 是两个世界共享的，
//   出问题时可让用户复制这段文本给我们。
//
// 级别：error 一定记；info 记关键决策点。默认只记最近 N 条，
// 避免在长会话里无限增长。

const MAX_ENTRIES = 60;
const PREFIX = '[look-again-later]';

export type LogLevel = 'info' | 'warn' | 'error';

const entries: string[] = [];

function stamp(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** 记一条日志。message 之后可跟任意可序列化的上下文 */
export function log(level: LogLevel, message: string, ...ctx: unknown[]): void {
  const detail = ctx.length > 0 ? ` ${ctx.map(shorten).join(' ')}` : '';
  const line = `${stamp()} ${level.toUpperCase()} ${message}${detail}`;

  entries.push(line);
  if (entries.length > MAX_ENTRIES) entries.shift();

  // 同步到 DOM，供用户复制
  try {
    document.documentElement.dataset.lalLog = entries.join('\n');
  } catch {
    // dataset 写失败不该影响阅读
  }

  // 同时打到 console，开发时方便
  const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  sink(`${PREFIX} ${message}${detail}`);
}

/** 把上下文压成一行，太长就截断 */
function shorten(v: unknown): string {
  let s: string;
  if (typeof v === 'string') s = v;
  else if (v instanceof Error) s = `${v.name}: ${v.message}`;
  else {
    try {
      s = JSON.stringify(v);
    } catch {
      s = String(v);
    }
  }
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

export const info = (msg: string, ...ctx: unknown[]) => log('info', msg, ...ctx);
export const warn = (msg: string, ...ctx: unknown[]) => log('warn', msg, ...ctx);
export const error = (msg: string, ...ctx: unknown[]) => log('error', msg, ...ctx);

/** 读全部日志，供诊断脚本与用户复制 */
export function readLog(): string {
  return entries.join('\n');
}

/** 清空日志 */
export function clearLog(): void {
  entries.length = 0;
  try {
    document.documentElement.dataset.lalLog = '';
  } catch {
    // 忽略
  }
}
