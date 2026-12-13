# 卸载期双写存储，且两个事件写不同的键

滚动中每 ~500ms 异步写 `chrome.storage.local`（抗崩溃与 tab discard）；`pagehide` 与 `visibilitychange→hidden` 里**同步写 `localStorage`** 保命。两份实测对"哪个事件才可靠"结论相反：一处说 `visibilitychange→hidden` 是唯一可靠信号（`pagehide` 在 iOS 可能不发），另一处说两者同时注册时只有 `pagehide` 的键存活（前一个事务被覆盖）。所以两个都注册，但**各写不同的键**，恢复时取较新者——既避开覆盖，又不押注单一事件。代价是多一套合并逻辑与两处存储；若只用 `localStorage` 单写，崩溃与 discard 会丢位置，而若只依赖异步写，卸载期写入没有送达保证（平台只提供 `sendBeacon`/`keepalive` 把数据送出去，不能写本地存储）。

## Considered Options

只用 `localStorage` 同步写：最简单，也不会丢在卸载期，但浏览器清缓存或存储压力下可能被逐出，且崩溃前最后一次写入之后的位置会丢。

只用 `chrome.storage.local` 异步写：容量大、抗 discard，但卸载期的异步事务可能被中止，实测同时注册两个事件时前一个键直接消失。

内容脚本 → service worker → 存储：官方推荐的扩展存储路径，但卸载期这条链路没有送达保证，且为此要引入一个我们本不需要的 background worker。
