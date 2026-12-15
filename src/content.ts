// feat/02 只负责锚点算法本身（见 src/anchor.ts）。
// 采样时机、存储与恢复分别属于 feat/03 与 feat/04。
//
// 这里只留注入标记，供 scripts/verify-inject.mjs 判定扩展是否生效。
document.documentElement.dataset.lalInjected = '1';
console.info('[look-again-later] content script 已注入');
