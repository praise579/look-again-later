# MVP 规格：阅读位置记忆

解决：在在线文档里读了一段时间、关掉网页，再打开时找回"刚才读到哪"。

依据见 `docs/research/` 三份报告。**每个设计决策挂到具体发现上，并标注置信度**（硬 / 弱 / 空白）。

## 成功指标

**再定向时间**（`GLOSSARY.md`）：从页面可交互起，到读者重新找到上次阅读句子所耗的时间。**唯一指标。**

起止点口径：
- 起点 = 恢复动作完成，或判定恢复失败
- 终点 = 用户**首次主动滚动**（滚轮 / 键盘 / 触控）。任何程序性 `scrollTo` 不计入
- 未滚动就离开页面 → 记作**删失**（censored），保留在样本里，不丢弃

不采用"总阅读时长"作指标：Mark, Gudith & Klocke（2008）表明被打断的人可能读得更快，时长会把"更快但更累"误读成改善。

## 范围

**只做位置**（MVP 档 a）。"读到哪"与"读完没"的桥接留作后续分支，本规格不设计其数据结构。

**自用 MV3 扩展，Chrome 优先**。不建选项页、onboarding、隐私政策，不进商店审核。

## 技术选型（已定）

| 项 | 选择 | 理由 / 代价 |
|---|---|---|
| 构建 | Vite 7 + TypeScript | Vite 8 已迁 Rolldown（`rolldownOptions`），生态在迁移期 |
| manifest | 手搓 `public/manifest.json` + `publicDir` | `@crxjs/vite-plugin` dev 模式**强注 background SW** + `web_accessible_resources:["**/*"]`，违反零 SW |
| 产物格式 | IIFE 单入口 | `content_scripts.type="module"` **静默失效**，运行时才炸 |
| 后台 | **无 service worker** | content script 可直接用 `chrome.storage.local`，只需 `permissions:["storage"]` |
| 类型 | `@types/chrome` | `chrome-types` 无 `get<T>` 泛型，重载交叉出 `Promise & void`，strict 下 `TS2339/TS2558` |
| 单测 | vitest + jsdom（纯函数）+ browser mode（几何） | jsdom 的 `caretPositionFromPoint`/`elementFromPoint`/`Range.getBoundingClientRect` **全部 undefined**，几何值恒 0；happy-dom 同样补不上 |
| 对照页 | vite dev 服务（localhost） | 避开 `file://` 需手动勾"允许访问文件网址" |

## 数据结构

```ts
type Anchor = {
  tag: string;        // 最近块级元素标签名
  id: string | null;  // 该元素 id
  probe: string;      // 块开头 48 字文本指纹（空白归一化）
  frac: number;       // 采样点在该块内的相对位置 0..1（采样点在视口上方 15% 处）
};
```

**存储键 = 页面键**：保留 query；hash 以 `#/` 或 `#!` 开头时保留（路由形态），否则剥掉（锚点形态）。见 ADR-0003。
**值**：`{ anchor: Anchor, savedAt: number }`，一个页面只存最新位置（多标签页互相覆盖，接受）。

## 五个分支与验收条件

每个特性一个 `feat/` 分支，合并前必须全绿。

### `feat/01-scaffold`

脚手架与构建产物。

**验收**：
- `npm run build` 出 `dist/content.js`（IIFE、0 个 `import`）+ `dist/manifest.json`，由 `test/build.test.ts` 自动校验
- `npm test` 全绿
- `scripts/verify-inject.mjs` 用 `Extensions.loadUnpacked` 加载 `dist/`，读到页面上的注入标记
- 手动在 chrome://extensions 加载后无报错

### `feat/02-anchor`

锚点算法。`caretPositionFromPoint(cx, cy)` → 向上找最近 block 祖先 → 生成 `Anchor`；恢复时 `id` 优先，否则同 tag 内 `textContent` 以 `probe` **前 32 字**唯一前缀匹配；多处命中视为失败。

**验收**：
- 纯函数（`probeOf` 空白归一化、`pageKey` 去 hash、`nearestBlock` 上溯）单测覆盖
- 几何部分用 browser mode 断言：视口 1280×800 → 420×900、字号 16→22px、正文上方插入 1200px 内容，三种破坏下恢复位置偏差 < 8px
- `scripts/verify-anchor.mjs` 在三个真实站点上验证（容差 24px，见下）

**实现中发现的边界**（已固化为行为）：

- **代码块不作锚点目标**。文档里大量代码块以相同文本开头（`$ cargo test`、`import ...`），前缀匹配必然多处命中。算法跳过 `CODE`/`PRE` 上溯到语义块。
- **超大容器不作锚点，但退回取点所在的块**。超过 4 个视口高的块 `probe` 从页面开头算起、`frac` 在几十万像素里取值，文档一改即失效。但直接拒绝会让整章都不保存（实测 hello-agents 的 `ARTICLE#main` 有 58469px，第七章因此完全无法记录）。正确做法是退回取点所在的块，即使它是 `CODE`/`PRE`。见 ADR-0004。
- **`BODY`/`HTML` 不作锚点**。它们恒唯一命中，恢复时会静默跳到页首。
- **`frac` 夹到 [0,1]**。`caretPositionFromPoint` 返回"最近的 caret 位置"，行首行尾会吸附到相邻行，实测偏差 12px。真实站点容差因此设为 24px；单元测试自造 DOM 故用 8px。

### `feat/03-storage`

双写存储。滚动中每 ~500ms 异步写 `chrome.storage.local`；`pagehide` 与 `visibilitychange→hidden` 里**同步写 `localStorage`** 保命。恢复时取两者较新者。

**验收**：`npm run verify:storage` 全绿——正常关标签页、崩溃（`SIGKILL`）、浏览器重启三种情况下位置都能取回。

**实现中确认的事实**（已写入 `docs/research/local-verification-env.md`）：

- content script 在隔离世界，页面的 `evaluate` 读不到它的 `window` 属性，也读不到 `chrome.storage`。跨世界通信只能走 DOM（`data-*` 属性）。
- 验证崩溃场景必须**先清掉 `lal:r:*` 保命键**再 `SIGKILL`，否则保命写会掩盖主存储的失败。变异测试证实过这一点。
- 重启场景做不到同等隔离（`ctx.close()` 仍会触发卸载写），那条用例只验证"能取回"，"只靠主存储"由崩溃用例负责。

### `feat/04-restore`

恢复逻辑与位置线索。

- `document-start` 设 `history.scrollRestoration='manual'`
- 恢复时机：`pageshow` **与** `popstate` 各一次 + `ResizeObserver` 监听正文长高，**最多重试 3 秒**，超时放弃
- 匹配成功 → **静默恢复**，左边距一条淡出竖线（`.lal-cue`）标记"你上次读到这里"
- 匹配失败 → **不跳转**，右下角提示"上次读到「…前 32 字…」"，点击才跳
- 加载时 URL 带 hash → **hash 优先，不恢复**
- 监听 `pushState`/`replaceState`/`popstate`，URL 变化视为新页面：先存旧页，再试恢复新页

**验收**：`npm run verify:restore` 全绿（7 项）——静默恢复到同一段、位置线索出现、hash 优先、匹配失败不跳转只提示、SPA 路由变化按新页面处理。

**三个真实验证站点实测通过**（滚到页面 45% 处，关标签页再打开）：

| 站点 | 离开 | 回来 |
| --- | --- | --- |
| `hello-agents.datawhale.cc`（docsify hash 路由 SPA） | 3849px | 3849px |
| `docs.opensearch.org.cn`（长文档） | 775px | 775px |
| `kaisery.github.io/trpl-zh-cn`（mdBook） | 1456px | 1461px |

**实现中确认的事实**：

- **事件时序是 DCL → load → pageshow**（实测 1ms / 2ms / 2ms）。`pageshow` 不会早于 `DOMContentLoaded`，所以只挂 `pageshow` 监听即可，**不要在 `start()` 里再补一次**——补了会恢复两次、画出两条线索。
- **SPA 路由必须由主世界的探针拦截**。隔离世界里包装 `history.pushState` 只影响隔离世界自己的对象，页面调用的仍是原生函数（实测页面里 `history.pushState` 仍是 `[native code]`）。所以 `probe.js` 以 `world: "MAIN"` 注入，只负责把路由变化派发成 DOM 自定义事件。
- **`history.scrollRestoration = 'manual'` 要在模块顶层设**，不能放在 `start()` 里（那时已是 `DOMContentLoaded`）。
- **`overflow:auto` 容器必须单独处理**：浏览器对这些容器一律不恢复，`window.scrollBy` 也滚不动。按"可滚动距离 × 视口占比"挑容器，避免选中侧栏。
- **位置线索样式**：左边距 2px 宽、`currentColor` 35% 不透明度、1.5 秒后淡出并移除节点。
- **用户先滚动则放弃恢复**：恢复窗口内用户自己滚了，说明意图明确，不再抢滚动权。
- **hash 场景落在 hash 目标之后一两段是正常的**：浏览器把 `#p5` 滚到视口顶部，采样点在视口 15% 处。断言应验证"没跳到已存位置"，不是"正好落在 p5"。

### `feat/05-harness`

对照页 + 埋点。

**验收**：`npm run verify:harness`（13 项）与 `npm run verify:metrics`（6 项）全绿。

- 对照页含**五种场景**：普通文档流、`overflow:auto` 容器、上方内容晚到、视口变窄、字号变大。后三种对应 `feat/02` 验收里的三种破坏。
- 2×2 变体（恢复 vs 不恢复 × 加/不加前文片段）**只在此页实现**，生产 content script 不含前文片段代码。
- 再定向时间写入 `chrome.storage.local`（不是 `localStorage`：后者按 origin 隔离，读不同文档站的数据要分别打开那些站，没法在一个展示页里聚合）。
- 指标页作为扩展的 `options_page` 打包进 `dist/`，在 `chrome-extension://` 协议下读取真实样本。

**实现中确认的事实**：

- **扩展内页面必须有入口**。manifest 里没有 `options_page`/`action` 时，`dist/metrics.html` 打不开，"只读展示页"这条验收不成立。用 `options_page` 是 MV3 里最简的方式。
- **未打包扩展的 id 由目录路径确定性派生**：`sha256(绝对路径)` 前 32 个 hex 字符映射到 `a-p`。本扩展没有 service worker，`Target.getTargets` 里找不到 `chrome-extension://` target，只能靠这条规则推。
- **对照页的两份容器不能同时渲染**：会产生重复 `id`，`getElementById` 命中隐藏那份，取点与恢复都错。只渲染活动容器。
- **验证必须检查可见性**，不能只数 DOM 节点。`.scroller-mode .doc { display: none }` 曾把 `#scroller-doc`（也带 `.doc` 类）一起隐藏，整页空白而测试全绿。改为断言 `getBoundingClientRect().height > 0` 后立刻抓到。
- **删失要挂两个事件**：`pagehide` 与 `visibilitychange→hidden`。iOS 上 `pagehide` 可能完全不发。
- **`pointerdown` 不算主动滚动**：鼠标点击正文或复制文字会提前结束测量，`ttr` 偏小。只认滚轮、键盘、触控。

## 验证站点

| 站点 | 形态 | 要验的点 |
|---|---|---|
| `hello-agents.datawhale.cc/#/` | hash 路由 SPA | hash 优先不恢复；history 监听 |
| `kaisery.github.io/trpl-zh-cn/` | mdBook 静态站 | 基线场景 |
| `docs.opensearch.org.cn/docs/latest/` | 多版本前缀长文档 | 长页面恢复精度 |

**至少一个站点的正文在 `overflow:auto` 的 div 里**——这是实测四组合全归零的必挂场景，必须亲自过。

## 会咬人的怪癖（合并前逐条核对）

1. `history.scrollRestoration='manual'` **只对 reload 生效**，back/forward 仍会恢复，必须自己在 `pageshow`/`popstate` 后覆盖
2. `scrollend` 到 Safari 26.2 才有，用 `scroll` + 去抖兜底
3. `overflow:auto` div 容器浏览器**一律不恢复**，必须自己找容器写 `scrollTop`
4. `elementFromPoint` / `caretPositionFromPoint` 会被 fixed 侧栏截胡，取点须避开或过滤 `elementsFromPoint`
5. 内容晚到（rAF / 50ms 后撑高）→ UA 恢复彻底失效，且规范说的"周期性重试"**实测未兑现**
6. `caretPositionFromPoint` Safari 26.2 才有，老 Safari 回退 `caretRangeFromPoint`（返回 `Range`）
7. iOS 上 `pagehide` 可能完全不发，只有 `visibilitychange→hidden` 可靠
8. Text Fragments **只写不读**（`:~:` 加载时被剥离），只能做导出分享
9. SPA 与你抢 `history.state` / `scrollTop`（VitePress 写 `scrollPosition`，Next.js 导航时置 0），恢复必须晚于站点 effect
10. `unload` 已死；`beforeunload` 不可无条件挂载
11. `cssCodeSplit: false` 会让样式静默消失（CSS 被抽成外部文件而 manifest 未引用）
12. manifest 的 `css` 指向不存在的文件 → **整个 content script 不注入**，无 pageerror
13. 改代码后必须两步：chrome://extensions 刷新扩展 **+** 刷新宿主页面。只做一步永远是旧代码
14. `<all_urls>` 与 `http://*/* + https://*/*` 安装警告文案完全相同，躲不掉

## 未解决的一处调研冲突

两份实测对"卸载期该用哪个事件"结论不一致：

- `web-platform-capabilities.md` 第 4 节：`visibilitychange → hidden` 是唯一可靠信号，`pagehide` 在 iOS 可能不发
- 同文件第 5 节：两者同时注册时**只有 `pagehide` 的键存活**

**处置**：两个都注册，各自写**不同的键**（而非同一个键），恢复时取较新者。这样既避开"后写覆盖前写"，又不依赖单一事件的可靠性。`feat/03` 的验收须包含"两者都触发时数据不丢"。

## 待验证的空白

最硬的证据（Lovelace & Southall 1983，位置线索使回忆 +38%）来自**静态分页印刷文本、四分之一页精度**，外推到连续滚动长网页是**合理但未被直接验证**的类推。`feat/05` 的 2×2 对照页正是为补这个空白而建。

## 合并闸门

1. `feat/` 分支，合并前全绿
2. 一个可跑的检查（锚点算法单测，覆盖三种破坏场景）
3. 真实站点手工验证 3 个
4. `/code-review` 对照本规格的"会咬人的怪癖"清单
5. squash merge 到 `main`

## 代码纪律

ponytail `full`。阶梯：这需求存在吗 → 本仓库已有吗 → stdlib → 平台原生 → 已装依赖 → 一行能行吗 → 才写最小实现。刻意的简化用 `ponytail:` 注释标出天花板与升级路径。
