// 指标展示页：只读聚合 + 清空。
// 从 chrome.storage.local 读 lal:metrics，按 GLOSSARY.md 的口径展示。

import { clearMetrics, readMetrics, type Sample } from '../src/metrics';

const els = {
  count: document.getElementById('count') as HTMLElement,
  median: document.getElementById('median') as HTMLElement,
  censored: document.getElementById('censored') as HTMLElement,
  table: document.getElementById('table') as HTMLElement,
  clear: document.getElementById('clear') as HTMLButtonElement,
};

/** 中位数。删失样本 ttr 为 null，不参与计算 */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
    : (sorted[mid] ?? 0);
}

function render(samples: Sample[]): void {
  const valid = samples.filter(s => !s.censored && typeof s.ttr === 'number');
  const censored = samples.length - valid.length;

  els.count.textContent = String(samples.length);
  const med = median(valid.map(s => s.ttr as number));
  els.median.innerHTML = med === null ? '—' : `${med}<span class="u"> ms</span>`;
  els.censored.textContent = String(censored);

  if (samples.length === 0) {
    els.table.innerHTML = '<p class="empty">还没有样本。装好扩展后正常读几篇文档，再回来看。</p>';
    return;
  }

  const rows = samples.map(s => {
    const ttr = s.censored
      ? '<span class="censored">删失</span>'
      : `${s.ttr} ms`;
    const when = new Date(s.at).toLocaleString('zh-CN', { hour12: false });
    const page = s.pageKey.replace(/^https?:\/\//, '').slice(0, 48);
    return `<tr><td class="num">${ttr}</td><td>${page}</td><td>${when}</td></tr>`;
  }).join('');

  els.table.innerHTML = `
    <table>
      <thead><tr><th>再定向时间</th><th>页面</th><th>时间</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

async function refresh(): Promise<void> {
  render(await readMetrics());
}

els.clear.addEventListener('click', async () => {
  await clearMetrics();
  // 记一行，确认指标页本身跑起来了（出问题时能区分"没数据"与"页面没跑"）
const diag = document.createElement('p');
diag.style.cssText = 'color:var(--muted);font-size:12px;margin:8px 0 0';
diag.textContent = `指标页已加载 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · ` +
  `chrome.storage ${typeof globalThis.chrome?.storage?.local === 'undefined' ? '不可用（不在扩展内）' : '可用'}`;
document.querySelector('.wrap')?.appendChild(diag);

await refresh();
});

// 记一行，确认指标页本身跑起来了（出问题时能区分"没数据"与"页面没跑"）
const diag = document.createElement('p');
diag.style.cssText = 'color:var(--muted);font-size:12px;margin:8px 0 0';
diag.textContent = `指标页已加载 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · ` +
  `chrome.storage ${typeof globalThis.chrome?.storage?.local === 'undefined' ? '不可用（不在扩展内）' : '可用'}`;
document.querySelector('.wrap')?.appendChild(diag);

await refresh();
