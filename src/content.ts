// feat/01 的验收：产物能加载、能注入。逻辑留到后续分支。
// 注入标记同时写控制台与 DOM：控制台供人看，DOM 供自动化验证读。
document.documentElement.dataset.lalInjected = '1';
console.info('[look-again-later] content script 已注入');
