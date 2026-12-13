# 阅读位置保存与恢复：Web 平台与扩展能力调研

> 2026-12 调研。「实测」= Chrome 158.0.8127.108 headless 经 CDP 驱动真实浏览器所得（本地 HTTP 测试页）。

## 1. `history.scrollRestoration`

只有 `auto` / `manual` 两值（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/History/scrollRestoration)，Chrome 46 / FF 46 / Safari 11）。它不是开关，而是「谁负责恢复」的归属声明。

规范语义（[HTML §7.4.6.5](https://html.spec.whatwg.org/multipage/browsing-the-web.html#persisted-history-entry-state)）：每个 history entry 存 `scroll position data`，覆盖 viewport **及所有 scrollable regions**；恢复时若 `has been scrolled by the user` 为真直接返回，否则「may continue to attempt periodically」。

**实测的关键结论**：

| 场景 | `auto` | `manual` |
|---|---|---|
| Reload | ✅ 恢复 | ❌ 归零 |
| Back/Forward（bfcache 命中 / 未命中） | ✅ | ✅ **仍恢复** |

即 **`manual` 只对 reload 生效，对 back/forward 无效**——与大量博客说法相反。要真正接管，必须在 `pageshow` / `popstate` 后再 `scrollTo` 覆盖一次。

**失败模式（实测）**：内容若在 `requestAnimationFrame` 或 50ms `setTimeout` 后才撑高，reload 后 `scrollY` 一律为 0；只有在 `load` 里同步撑高（或 `setTimeout(0)` 碰巧）才能恢复。说明 Chrome 的重试窗口极窄，**不会等异步数据**。另外脚本在 `DOMContentLoaded` 里 `scrollTo(0,0)` 也拦不住 `auto` 恢复（UA 在更后面执行）。

**SPA 文档站的头号杀手**：`overflow:auto` 的 `<div>` 容器，reload / back / bfcache 四种组合实测 `scrollTop` **全为 0**，完全不恢复。此外 Docusaurus / VitePress / Next.js 会与你抢控制权：VitePress 把 `scrollPosition` 写进 `history.state`（[源码](https://github.com/vuejs/vitepress/blob/main/src/client/app/router.ts)），Next.js 导航时 `htmlElement.scrollTop = 0`（[源码](https://github.com/vercel/next.js/blob/canary/packages/next/src/client/components/layout-router.tsx)）。你的恢复必须晚于它们的 effect。

## 2. 找真正的滚动容器

`document.scrollingElement`（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Document/scrollingElement)，Chrome 44 / FF 48 / Safari 9）只解决 document 级滚动。找 div 容器**没有标准 API**，唯一可靠做法是启发式：遍历元素，过滤 `scrollHeight > clientHeight + 1` 且 `overflow-y ∈ {auto,scroll,overlay}` 且可见者，取「视口占比最大」或「可滚动距离最大」。

需额外处理：**嵌套容器**（实测 `#outer` 与 fixed `#nested` 可独立滚动，须按视口占比排序）；**虚拟化列表**（react-window / TanStack Virtual，DOM 只有可视区十余节点，DOM 锚点随滚动失效，必须记 `scrollTop` + item 高度推算索引）；**`content-visibility: auto`**（实测 `scrollHeight` 稳定、滚动正常，但被跳过子树内 `getBoundingClientRect()` 是估算值，且其文本不在 find-in-page 默认范围内）。

## 3. 如何表达「读到哪」

| 手段 | 支持 |
|---|---|
| `elementFromPoint` | Chrome 1 / FF 3 / Safari 4 |
| `caretPositionFromPoint` | Chrome 128 / FF 20 / **Safari 26.2** |
| `caretRangeFromPoint`（WebKit 老 API） | Chrome 4 / Safari 5 / FF 150 |
| `scrollend` | Chrome 114 / FF 109 / **Safari 26.2**（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Element/scrollend_event)，Baseline 2025-12） |
| CSS scroll anchoring | Chrome 56 / FF 66 / **Safari 27** |

**overlay 陷阱（实测）**：带 260px fixed 侧栏时，`elementFromPoint(100,200)` 返回 `NAV#side`，`caretPositionFromPoint` 返回侧栏里的 `<a>`，完全不是正文。取点须避开侧栏或过滤 `elementsFromPoint`。

**实测通过的锚点方案**：`caretPositionFromPoint(cx, cy)` → 向上找最近 block 祖先 → 记 `{tag, id, probe: 前 48 字文本, frac: (cy - rect.top)/rect.height}`；恢复时优先 `getElementById`，否则遍历同 tag 找 `textContent` 以 `probe` 开头者，再 `scrollBy(0, rect.top + rect.height*frac - cy)`。

三种破坏后全部通过：视口 1280×800 → 420×900（raw `scrollY` 漂到 3614，锚点恢复后 heading 回到 197px）；字号 16→22px（197px）；正文上方插入 1200px（raw 漂到 4200，恢复到 172px）。要点是 **`frac` 比绝对 `scrollTop` 稳**，`probe` 用文本所以能扛文档编辑；文档被改写时降级到「顶部 heading id」——这正是 `IntersectionObserver` 路线的价值。

## 4. 保存时机

**唯一可靠信号是 `visibilitychange → hidden`**。MDN 的 [`pagehide`](https://developer.mozilla.org/en-US/docs/Web/API/Window/pagehide_event) 明说它「not reliably fired, especially on mobile」，并给出反例：移动端切 App 后再从任务管理器关闭浏览器，`pagehide` 完全不触发；同页结论是「best event to use to signal the end of a user's session is the `visibilitychange` event」。Chrome [Page Lifecycle API](https://developer.chrome.com/docs/web-platform/page-lifecycle-api) 补充：`hidden` 常是「last state change that is reliably observable」，依赖 `beforeunload`/`pagehide`/`unload` 的开发者「are likely losing data」。

实测（桌面 Chrome）：导航离开时 `pagehide` / `visibilitychange` / `beforeunload` 均触发，`unload` 已不触发；真实 `Target.closeTarget` 关标签页时 `visibilitychange` + `pagehide` 都触发且落盘成功。但这只是桌面；iOS 上按文档可能全不发。

`beforeunload`：MDN 明确「Never add unconditionally or use as an end-of-session signal」；Safari 桌面需用户交互，iOS 完全不支持（BCD `safari_ios: false`）。`freeze`/`resume`/`wasDiscarded` **仅 Chromium**（Chrome 68+）。

## 5. 存储

`localStorage` / `sessionStorage` 各 5 MiB per origin（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)，总上限 10 MiB），同步；`IndexedDB` 异步、配额大；`chrome.storage.local` 10 MB（`unlimitedStorage` 可扩），`session` 10 MB，`sync` 约 100 KB / 每项 8 KB。

**卸载期异步写会不会丢（实测，3 轮重复）**：`visibilitychange` 里的 IDB 写 ✅ 落盘，`pagehide` 里的 ✅ 落盘，但两者同时注册时**只有 `pagehide` 的键存活**（前一个事务被覆盖/中止）。结论：**卸载期只用 `localStorage` 做同步保命写**；IDB / `chrome.storage` 用于滚动过程中的节流持久化（每 ~500ms 或 `scrollend`）。

平台对「离场时异步工作」的正式答案只有 `navigator.sendBeacon()`（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon)，队列上限 64 KiB，仅 POST，返回 `true` 仅表示入队）与 `fetch(..., {keepalive: true})`（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/Request/keepalive)，Baseline 2024-11，同样 64 KiB 上限）。**两者都只能把数据送出去，不能写本地存储**——所以「内容脚本 → service worker → 存储」这条链路在卸载期没有送达保证，这是扩展方案的结构性风险。

## 6. 扩展 / 用户脚本 / bookmarklet

**MV3 约束**：service worker 30 秒空闲即终止、单请求超 5 分钟、`fetch` 超 30 秒终止，全局变量随时丢失（[官方文档](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)）；Web Storage 在 SW 中不可用，内容脚本的 `localStorage` 与宿主页面共享，不能当扩展存储。**Firefox 不支持 `background.service_worker`**（[bug 1573659](https://bugzilla.mozilla.org/show_bug.cgi?id=1573659)），用 event page，需同时写 `scripts` + `service_worker` 才能跨浏览器（[MDN](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)）。Safari 需 Xcode 打包签名。

**用户脚本**：部署最轻，`@match` 限定站点，`GM_setValue` 异步但卸载期同样不可靠，须退回 `localStorage`。缺点是要用户先装管理器，iOS 需付费 App。

**bookmarklet 结构上不可能跨页面持久化**：它在当前页面 JS 上下文跑一次，没有后台，`localStorage` 只能读写当前 origin，一导航全消失。所以它只能做「生成深链」（把位置编码成 `#:~:text=` 写进地址栏），不能做「自动恢复」。

## 7. 已有的原生能力

Chrome / Safari Reading List 只「保存页面供稍后读」，**不记页内滚动位置**。Firefox 会话恢复会带回滚动位置，但只在浏览器重启的整会话粒度。`:target` / `#id` 是最便宜的深链（heading 通常有 `id`），但只到标题粒度且 slug 随标题变化。

**Text Fragments**（`#:~:text=`，Chrome 80 / FF 131 / Safari 16.1）作为「标记阅读位置」**只写不读**：`:~:` 加载时被剥离，`location.hash` 读不到；只对用户发起的导航生效、只作用主框架；匹配失败静默跳页首；站点可用 `Document-Policy: force-load-at-top` 禁用（[MDN](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Text_fragments)）。适合导出/分享，不适合自动恢复，文本一改即失效。

## 最小可行技术路线

**A（推荐）MV3 扩展 + 双写存储 + 文本锚点**
内容脚本在 `document-start` 设 `scrollRestoration = 'manual'`；滚动时节流记录「顶部 heading」（`IntersectionObserver`）+ 块级文本锚点 `{id, probe, frac}`。持久化两层：滚动中每 ~500ms 异步写 `chrome.storage.local`（抗崩溃/抗 discard）；`visibilitychange → hidden` 与 `pagehide` 里**同步写 `localStorage`** 保命。恢复在 `pageshow` **和** `popstate` 各做一次，挂 `ResizeObserver` + 最多 ~3 秒重试等懒加载撑高。代价：需上架、Safari 需额外打包。

**B 用户脚本（Tampermonkey）**
算法同 A，`GM_setValue` 换 `chrome.storage.local`，卸载期全部退回 `localStorage`。零审核、`@match` 限定站点、迭代最快。代价：需装管理器、iOS 付费、部分站点 `document-start` 仍晚于站内脚本。

**C bookmarklet：只做「生成深链」**
点击时读当前锚点，生成 `url#:~:text=<probe>` 或 `url#<heading-id>`。不保存、不自动恢复——无法跨页面存活。

### 会咬人的怪癖

1. **`manual` 不拦 back/forward**，只在 reload 生效，必须自己在 `pageshow`/`popstate` 后覆盖。
2. **`scrollend` 到 Safari 26.2 才有**，2025 年前的 Safari 完全没有；必须用 `scroll` + 去抖兜底。
3. **div 滚动容器 100% 不被恢复**（实测四组合全 0），必须自己找容器写 `scrollTop`。
4. **`elementFromPoint` 被 fixed 侧栏截胡**（实测命中导航 `<a>`），取点须避开或过滤。
5. **内容晚到 → UA 恢复彻底失效**，rAF/50ms 后撑高即回 0，且不能只重试一次。
6. **`caretPositionFromPoint` 在 Safari 26.2 前不存在**，老 Safari 回退 `caretRangeFromPoint`（返回 `Range`，签名不同）。
7. **iOS 上 `pagehide` 可能完全不发**，只有 `visibilitychange → hidden` 可靠。
8. **Text Fragments 只写不读**，匹配失败静默跳页首。
9. **SPA 与你抢 `history.state` / 抢 `scrollTop`**，恢复逻辑必须晚于站点 effect。
10. **`unload` 已死**（Chrome 155 / 2026-10 起默认不触发）；`beforeunload` 不可无条件挂载。
