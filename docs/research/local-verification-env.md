# 本机验证环境

自动化验证扩展时踩到的坑，与产品设计无关，只记录怎么把验证跑起来。

## `--load-extension` 在 Chrome 137+ 已被忽略

**正式版 Chrome 158 与 Chrome for Testing 159 都实测失效**：带上 `--load-extension` 启动后，`/json/list` 里只有 Chrome 自带的内置组件扩展（`admccjkmockfdflocgggjfgdacdodkdf`、`glbjnfimcajjenihimblfaponejbkoph`），我们自己的扩展从未出现，content script 不注入。

试过 `--disable-features=DisableLoadExtensionCommandLineSwitch` 与 `--disable-extensions-except`，均无效。

**唯一可用方式**是 CDP 的 `Extensions.loadUnpacked`（Chrome 137+ 引入），它返回真实的扩展 id：

```js
await browser.send('Extensions.loadUnpacked', { path: '<dist 绝对路径>' })
// → { result: { id: 'hklklcnihjcmgahmaigfabcigejmkona' } }
```

手动在 chrome://extensions 里"加载已解压的扩展程序"不受影响。

## 非 headless 下 page target 会崩

本机非 headless 启动时，连上 page 的 CDP websocket 立刻收到 `{"method":"Inspector.targetCrashed"}`，随后连接关闭。加 `--headless=new` 后正常。

**表象是"控制台什么都没有"**，极易误读成"扩展没注入"。所以脚本显式监听 `Inspector.targetCrashed`，崩溃时单独报错。

## `Target.createTarget` 的 url 参数不导航

`Target.createTarget({url})` 返回后，target 的 `url` 字段显示请求地址，但页面里 `location.href` 仍是 `about:blank`。必须在页面 target 上再发一次 `Page.navigate`。

## `Page.navigate` 不回响应

在本机 CFT 159 上 `Page.navigate` 会让等待方一直挂到超时，**但导航实际发生了**。所以脚本 fire-and-forget 发出它，再轮询 `location.href` 确认到达。

## 控制台日志捕获不可靠

`Runtime.consoleAPICalled` 事件在该 CDP 连接下收不到。**判定注入与否改读 DOM**：content script 在 `<html>` 上写 `data-lal-injected="1"`，脚本用 `Runtime.evaluate` 读取。这也让验证不依赖日志格式。

## 用法约束

`CFT_PATH` 必须指到可执行文件本身，不是 `.app` 目录——指向 `.app` 会 `EACCES spawn`。脚本对"不存在 / 不是文件 / 不可执行"三种情况分别报错。

脚本不依赖当前工作目录（按 `import.meta.url` 解析仓库根），`dist/` 不存在时提示先 `npm run build`。

端口默认 CDP `9911`、fixture HTTP `8765`，可用 `CDP_PORT` / `FIXTURE_PORT` 覆盖；端口被占用时明确报错而不是静默挂起。

## Playwright 浏览器必须装在仓库内

`~/Library/Caches/ms-playwright` 不可写（`EPERM mkdir`）。用环境变量把浏览器装到工作区：

```
PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright" npx playwright install chromium
```

之后每次跑 browser 测试都要带同一个环境变量。

## window.resizeTo 对普通窗口无效

实测 `window.resizeTo(420, 900)` 前后 `innerWidth`/`innerHeight` 完全不变（414×896 → 414×896）。所以**任何靠 `resizeTo` 模拟视口变化的测试都是空测试**。必须用 Vitest 的 `page.viewport(width, height)`，它改的是 iframe 视口，实测 414 → 420 生效。

## 采样点位置决定 frac 是否有意义

`scrollIntoView({block:'start'})` 会把块顶对齐视口顶，此时在视口 15% 高度处采样，落在块最开头，**frac 恒为 0**。这样的测试只验证了块定位，验证不到 frac。

两条对策，都已在 `test/anchor.browser.test.ts` 里落地：

1. 滚动后再下移半个块高，让采样点落在块中部
2. 加一条守卫断言 `frac > 0.02`，一旦退化立刻红

## 容差必须小于被测效应

最初用 50px 容差，而 frac≈0.07 × 块高 192px 只产生 14px 位移——**忽略 frac 的变异体照样全绿**。收紧到 8px 并把测试块撑高到约 600px 后，变异体产生 2086px 偏差，稳定被抓到。

教训：断言容差要从"被测效应的最小可观测值"倒推，不能凭手感定。

## Playwright 自带 chromium 支持 --load-extension

Playwright 下载的 chromium 不忽略 `--load-extension`，实测能加载本扩展（`data-lal-injected` 为 `1`）。这与 Chrome 137+ 正式版 / Chrome for Testing 的行为不同。

所以有两条可用的验证路径：

- `scripts/verify-inject.mjs`：CDP `Extensions.loadUnpacked`，用 Chrome for Testing
- `scripts/probe-anchor.mjs`：Playwright + `--load-extension`，跑真实站点

Playwright 的 CDP session 连的是 page target，**调不到 `Extensions.loadUnpacked`**（`Method not available`），必须用 browser 端点。

## 手写 CDP 在导航后 Runtime.evaluate 长期不可用

用 CDP 打开真实站点时，`Page.navigate` 之后 `Runtime.evaluate` 一直超时，即使 target 列表显示 URL 已正确。这是本机 CDP 连接的问题，与扩展无关。

**结论：跑真实站点用 Playwright，别手写 CDP。**

## 单次采样取不到锚点

`document_start` 注入时页面还没有内容，`DOMContentLoaded` 时滚动位置是 0、采样点在页首。两者都取不到有意义的锚点。

**采样必须由滚动触发**（feat/03 落地），单次采样是错的。

## 真实文档站的滚动容器可能不是正文

mdBook 站点上按"可滚动且高度差 >100px"找容器，命中的是 `MDBOOK-SIDEBAR-SCROLLBOX`（侧栏），不是正文。正文在普通文档流里。

这印证了调研的警告：**找滚动容器不能只靠启发式，还要按视口占比排序**，否则会认错容器。feat/04 实现恢复时必须处理。

## content script 在隔离世界，页面 evaluate 看不到它的 window

content script 跑在 isolated world，`window.foo = ...` 设的属性，页面的
`page.evaluate()` 读不到（那个跑在 MAIN world）。同理 `chrome.storage`
在页面侧也是 `undefined`。

**跨世界通信只能走 DOM**：content script 把结果写到
`document.documentElement.dataset.lalSaved`，验证脚本读这个属性。
`data-*` 属性是两个世界共享的。

`feat/02` 里曾观察到 `chrome.runtime` 为 `false`，同一个原因。

## Playwright 自带 chromium 会忽略 --load-extension

实测同一份代码：

| 浏览器 | `--load-extension` 结果 |
|---|---|
| Playwright 自带 chromium | `data-lal-injected` 为 **null**，扩展不加载 |
| Chrome for Testing（`executablePath`） | `data-lal-injected` 为 **"1"**，扩展加载 |

**跑真实扩展验证必须显式指定 `executablePath` 指向 Chrome for Testing。**
`feat/02` 的 `verify-anchor.mjs` 内联了算法、不依赖扩展，所以当时没暴露这个问题。

## 崩溃场景必须隔离两个存储层

`feat/03` 双写存储，验证"崩溃后能取回"时如果不清掉 `localStorage`
的保命键，保命数据会掩盖主存储的失败——变异测试证实了这点：
把主存储写成空锚点后，崩溃用例照样 PASS。

正确做法：崩溃前删掉所有 `lal:r:*` 键，再用 `SIGKILL` 杀掉浏览器进程
（不给卸载事件机会），这样只剩 `chrome.storage.local` 在起作用。

重启场景做不到同等隔离：`ctx.close()` 仍会触发卸载写，把保命键补回来。
那条用例因此只验证"重启后能取回"，"只靠主存储"由崩溃用例负责。

## 验证脚本不要制造滚动

`feat/03` 的验证脚本最初在 `readSaved` 里 `scrollBy(0, 1)` 来"触发刷新"。
后果：新页面加载后这个滚动会把**页首**位置写进存储，覆盖掉要验证的数据，
于是崩溃/重启用例拿到 `p2` 而不是 `p50`——**测试假绿**。

正确做法：让 content script 在加载时只**发布**已有状态（只读），
不采样、不写入。采样只由真实滚动触发。

## 断言必须比较身份，不能只判非空

`Boolean(after?.anchor)` 这种断言在两种存储都写数据时永远为真。
变异实验：把主存储写成空锚点后，崩溃用例照样 PASS。

改成比较 `anchor.id` 前后是否一致，变异立刻变红。

## pageshow 在 document_start 下会错过

`run_at: document_start` 时 `readyState` 是 `loading`，`start()` 被推迟到
`DOMContentLoaded` 才执行。但 `pageshow` 在 `DOMContentLoaded` **之前**就
触发过了，此时监听器还没注册。

**症状**：恢复完全没生效，`scrollY` 恒为 0，既没有线索也没有提示，
但 `dataset.lalSaved` 有值（说明 `start()` 确实跑了）。

**修法**：在 `start()` 里主动调用一次恢复，不能只依赖 `pageshow` 事件。

## Playwright 每次 launchPersistentContext 要复用同一个目录

`chrome.storage.local` 存在 profile 目录里。验证脚本若每次 `launch()` 都
传一个新的临时目录，重开后就读不到上次的数据——**看起来像恢复失败，
其实是存储根本没持久化**。

同一场景内的多次 launch 必须传同一个目录。

## 隔离世界拦不到页面的 history 调用

content script 默认在隔离世界，那里包装 `history.pushState` 只影响隔离世界
自己的 `history` 对象。页面调用的仍是原生函数——实测页面里
`history.pushState.toString()` 仍是 `[native code]`，
`hasOwnProperty('pushState')` 为 `false`。

**后果**：SPA 文档站的 pushState 路由完全监听不到，只剩 popstate。

**解法**：再加一个 `world: "MAIN"` 的 content script（`probe.js`），它能看到
真实的 `History.prototype`，包装后把路由变化派发成 DOM 自定义事件，
隔离世界监听那个事件。主世界拿不到 `chrome.storage`，所以探针只转发、不存储。

验证方式：在页面里读 `history.pushState.toString()`，应不再是 `[native code]`。

## iife 不接受多入口

`build.rollupOptions.output.format: 'iife'` 配多个 `input` 会直接报错
（`multiple inputs are not supported when output.codeSplitting is false`）。
两个产物要用 `ENTRY` 环境变量分两次构建：

```
ENTRY=content vite build && ENTRY=probe vite build --emptyOutDir false
```

## 事件时序实测

`DOMContentLoaded` → `load` → `pageshow`，实测约 1ms / 2ms / 2ms。
`pageshow` **不会**早于 `DOMContentLoaded`，所以不必为它补一次主动调用。

## 真实站点的三个容器陷阱

`scrollToAnchor` 找滚动容器时，`overflow:auto` 的启发式在真实站点上三次认错：

1. **侧栏**：opensearch 文档站上唯一符合"可滚动且高度差 >100"的是
   `NAV#site-nav`，按分数选中它，滚它正文不动。
   → 加硬约束：容器必须是目标块的祖先。
2. **BODY**：docsify 站点给 `BODY` 加了 `overflow-y:auto`（`sticky` 类），
   分数最高。但标准模式下文档滚动由 `scrollingElement`（HTML）负责，
   给 BODY 设 `scrollTop` 是**静默无效**的，`window.scrollY` 始终为 0。
   → 排除 `BODY` / `HTML`，它们不算独立容器。
3. **mdBook 的侧栏**：`MDBOOK-SIDEBAR-SCROLLBOX` 同样会盖过正文，
   祖先约束一并解决。

教训：只按"可滚动距离 × 视口占比"排序不够，必须再加"确实包含目标块"
与"不是 body/html"两条硬约束。

## hash 路由站点的默认路由

`hello-agents.datawhale.cc` 的 URL 恒为 `.../#/`（docsify 的默认路由）。
若把"URL 带 hash 就不恢复"照字面执行，这个站点永远不恢复。

`#` 与 `#/` 要排除在"锚点意图"之外。

## 位置线索会按时消失

线索 1.5 秒后开始淡出、3 秒后从 DOM 移除。**在恢复 3 秒后才检查
`.lal-cue` 会得到 0**，看起来像没画。验证要在加载后头 1 秒内轮询。
