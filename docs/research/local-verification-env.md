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
