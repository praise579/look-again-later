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
