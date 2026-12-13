# 现有方案调研

基于一手来源（Chrome Web Store 详情页、Firefox AMO API、npm registry、GitHub API、Chromium 源码、WHATWG 规范、各产品定价页），取样 40+ 扩展、6 个 read-later 服务、5 个文档平台、8 个开源仓库。

## Read-later 服务

| 产品 | 记住位置 | 支持未保存页面 | 价格 |
|---|---|---|---|
| Readwise Reader | 是（仅其阅读器内） | 否 | $9.99/月（年付） |
| Pocket | — | — | **已关停**（2025-05-22 宣布，07-08 下线） |
| Instapaper | 是（阅读器内） | 否 | 免费；Premium $5.99/月 |
| Omnivore | 是 | 否 | **云端 2024-11 关停**，仅自托管 |
| Raindrop.io | 否 | 否 | 免费；Pro 加全文搜索 |
| Matter | 是 | 否 | $5/月（年付） |

**关键结论**：这类服务的"记住位置"只作用于**主动保存进它阅读器的那份内容**，不跟踪随手打开的任意文档页。这是架构限制，不是实现缺陷。

## 浏览器原生能力

**Chrome Reading List 不做位置记忆。** Chromium 同步协议 `reading_list_specifics.proto` 字段仅 `entry_id / title / url / created_time_us / update_time_us / first_read_time_us / update_title_time_us / estimated_read_time_seconds / status`，`status` 是 `UNREAD | READ | UNSEEN` 三态。**没有滚动位置字段。**

**Chrome 会话恢复存了滚动偏移**：`serialized_navigation_entry.h` 持有 `encoded_page_state_`，`page_state_serialization.cc` 含 `scroll_offset`、`visual_viewport_scroll_offset`、`scroll_restoration_type` 与序列化 scroll anchor。所以**关标签页再恢复、前进后退能回来**。

**但硬刷新不可靠**，且这是规范语义而非 bug：WHATWG HTML 中 reload 与 traversal 是两条独立路径，`scroll restoration mode: auto` 只承诺在 traversal 时生效；且规范写明若页面在滚动前未长到目标高度，UA 放弃恢复。Safari Reading List 无位置记忆；Firefox "Resume browsing" 与 Chrome 同源能力。

## 浏览器扩展

Chrome Web Store 主要玩家：

| 扩展 | 用户 | 评分 | 最后更新 | 状态 |
|---|---|---|---|---|
| Scrroll In | 3,000 | 4.1 | 2021-07-18 | 开源，**停更** |
| ScrollSaver | 816 | 3.5 | 2025-01-27 | 免费+试用，功能最全 |
| Scroll Position Saver | 297 | 5.0 | 2026-03-05 | — |
| Scroll marker | 243 | 4.0 | 2024-06-18 | 视觉标记，非记忆 |
| Reading Position Bookmark | 75 | **2.3** | 2024-06-21 | 大量失效报告 |
| Scroll Sync | 86 | 4.5 | 2026-07-14 | 唯一跨设备 |
| Lastline | 0 评分 | — | 2026-08-03 | ⚠️ 声明采集 Web history |

另有 30+ 个 **0–20 用户、0 评分**的同名克隆（`Where Was I` 有 3 个不同 ID），多为 2025–2026 新发布、命名高度雷同，典型 AI 批量生成痕迹。Firefox 侧 `Scrollmark`（67 用户）2021-08 后未更新。

**用户真实抱怨（原文）**，集中在三类：

1. 完全不工作 — "Doesn't work at all on Windows 10... Clicking the button does nothing"
2. 懒加载页面停在中途 — "On pages that load as you scroll, it stops before reaching the saved spot—forcing me to reopen the extension, find that same save again, and click 'Fetch' over and over"
3. 存了但找不回 — "Saved a scroll and the next time I opened the website there was nothing saved"

一条有说服力的证词：*"There are several of these scroll-position-saver extensions on the chrome store and this is the ONLY one that actually works!"* —— 品类**基线质量极低**，用户已在反复试错。

**核心判断**：不缺供给，缺**可用**供给。十年的老牌工具停更三年；用户量最大的免费工具需手动两次点击；唯一号称自动的 3.5★ 且 freemium；剩下 30 多个全是零用户幽灵。

## 文档站原生功能

- **roadmap.sh**：有。接口 `/v1-update-resource-progress`，`{topicId, resourceType, resourceId, progress}`，`progress` 为 **`done | learning | skipped` 三态**，服务端存储、需登录
- **freeCodeCamp**：`completedChallenges: CompletedChallenge[]`，**二元完成 + 时间戳**
- **MDN**：**无阅读位置**。MDN Plus Collections 只做保存 + 笔记 + 跨设备同步
- **Docusaurus / VitePress**：**无内置**。npm 上只有 `vuepress-plugin-reading-progress`（2020/2022），且是**进度条**（视觉指示），不是持久化
- **GitBook / Read the Docs**：未发现进度功能

**共同模式**：所有真正做进度的平台都选**离散完成态**，没有一家用滚动偏移。原因：偏移量不可审计、不可分享、不跨设备、内容一变即失效；完成态可直接驱动徽章/排行榜/证书/同步。

## 开源实现

| 仓库 | 协议 | Star | 核心代码量 |
|---|---|---|---|
| claudiabdm/scrollmark | MIT | 8 | **29 行**（content script） |
| prateek3255/scrroll-in | MIT | 69 | ~250 行 |
| chmouel/liseur-sync | MIT | 32 | 服务端同步架构 |

**存在规范级最小实现**：`scrollmark` 的 content script 全文 29 行——监听消息存 `documentElement.scrollTop`，恢复用 `scrollTo({behavior:'smooth'})`。技术内核真的只有 30 行。

`scrroll-in` 数据模型 `{offset, total, title, date, scrollName, uuid}`，以 URL 为键存 `chrome.storage.local`，但暴露两个典型缺陷：URL 归一化用 `url.split('?')[0]` 粗暴截断；`offset` 是裸像素值，内容一变即失效。

**这两点正是所有差评的技术根因。** 问题不是"能不能存一个数字"，而是**存什么、什么时候存才可靠**。

## 空白点判断

免费、自动、可靠、保护隐私——现有工具最多满足两项：

- Scrroll In 免费开源，但**手动**、停更三年、懒加载必挂
- ScrollSaver 自动，但 freemium、3.5★
- Chrome 原生免费自动，但只跨会话不跨硬刷新，且无法知道是否读完
- 最新那批克隆免费自动，但采集 Web history，零用户零验证

三处未服务的空白，同一技术根因：

1. **锚点式而非像素式定位**。现存实现全存裸 `scrollTop`。正确做法是"最近标题锚点 + 块内相对偏移 + 文本指纹"——这正是 Chromium 自己在 `page_state_serialization.cc` 里做 serialized scroll anchor 的原因。**没有一个扩展这么做。**
2. **零点击 + 无感恢复**。唯一自动方案付费；唯一免费自动的评分最低。
3. **"读到哪"与"读完没"的桥接**。文档平台证明离散完成态才可聚合，扩展证明偏移量才可自动采集，**没人把两者连起来**。

**天花板**：这品类最好的免费工具做五年只有 3,000 用户——多数人靠标签页不关就绕过了。Chrome 补齐硬刷新场景只是时间问题。这是**高质量小工具**的机会，不是产品公司的机会；护城河不在功能，在"现有替代品全都坏掉了"这个窗口期。
