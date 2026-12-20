// 跑在页面的主世界（world: "MAIN"），只做一件事：
// 把 SPA 路由变化广播给隔离世界的 content script。
//
// 为什么需要它：content script 默认在隔离世界，那里包装 history.pushState
// 只影响隔离世界自己的 history 对象，页面调用的仍是原生函数
// （实测页面里 history.pushState 仍是 [native code]）。
// 主世界是唯一能真正拦到页面路由切换的地方。
//
// 这里刻意保持极小：不发网络请求、不读存储、不碰 DOM 结构。
// 只往 document 上派发一个自定义事件，隔离世界监听它。

(() => {
  const EVENT = 'lal:routechange';

  const notify = () => {
    document.dispatchEvent(new CustomEvent(EVENT));
  };

  const patch = (method: 'pushState' | 'replaceState') => {
    const original = History.prototype[method];
    History.prototype[method] = function patched(
      this: History,
      ...args: Parameters<History['pushState']>
    ) {
      const result = original.apply(this, args);
      notify();
      return result;
    } as History['pushState'];
  };

  patch('pushState');
  patch('replaceState');

  // popstate 本身会跨世界派发，隔离世界能直接监听，
  // 但这里也转发一次，让"路由变化"只有一条通路。
  window.addEventListener('popstate', notify);
})();
