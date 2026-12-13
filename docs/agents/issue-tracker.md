# Issue tracker：GitHub

本仓库的 issue 与 spec 存放在 GitHub Issues，全部操作用 `gh` CLI。

## 仓库

- 目标：`praise579/look-again-later`（public，默认分支 `main`），所有 issue 只提到这里。
- `origin` 为 `git@github.com:praise579/look-again-later.git`；在克隆目录内 `gh` 自动据此解析仓库。

## 约定

- **建 issue**：`gh issue create --title "..." --body "..."`。多行正文用 heredoc。
- **读 issue**：`gh issue view <number> --json number,title,body,labels,comments`。
- **列 issue**：`gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`，按需加 `--label`、`--state` 过滤。
- **建子 issue**：`gh issue create --parent <parent> ...`，或事后 `gh issue edit <parent> --add-sub-issue <child>`（`gh` 2.94+）。旧版：`gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`（数据库 id，见下方**阻塞**）。不支持子 issue 时，在子 issue 正文顶部写 `Part of #<parent>`。
- **阻塞**：用 GitHub 原生的 issue 依赖关系，这是 UI 里可见的规范表示。加边用 `gh issue create --blocked-by <n>,<n> ...` 或 `gh issue edit <child> --add-blocked-by <blocker>`（`gh` 2.94+）。旧版：`gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`，其中 `<blocker-db-id>` 是阻塞方的数字**数据库 id**（`gh api repos/<owner>/<repo>/issues/<n> --jq .id`，不是 `#number`，也不是 `node_id`）。依赖关系不可用时，退化为在子 issue 正文顶部写 `Blocked by: #<n>, #<n>`。所有阻塞方都关闭，即解除阻塞。
- **数未关闭的阻塞**：`gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`（只算未关闭的；为 0 即可以开工）。`gh issue view <n> --json blockedBy` 会把已关闭的也列出来，需过滤：`--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`。
- **评论**：`gh issue comment <number> --body "..."`。
- **打标签 / 撤标签**：`gh issue edit <number> --add-label "..."` / `--remove-label "..."`。
- **关单**：先用 `gh issue comment <number> --body "..."` 说明原因，再 `gh issue close <number>`。对已关闭的 issue，`gh issue close --comment` 会丢掉评论且仍以 0 退出。

## PR 作为分诊入口

**PR 作为请求入口：否。**（若本仓库把外部 PR 当需求入口，改成 `是`；`/triage` 读这个开关。）

设为 `是` 时，PR 走与 issue 相同的标签与状态，用对应的 `gh pr` 命令：

- **读 PR**：`gh pr view <number>`，再 `gh pr view <number> --comments`（非 TTY 下 `--comments` 只打印评论，不打印正文），diff 用 `gh pr diff <number>`。
- **列出待分诊的外部 PR**：`gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`。
- **评论 / 打标签 / 关闭**：`gh pr comment`、`gh pr edit --add-label`/`--remove-label`、`gh pr close`。

GitHub 的 issue 与 PR 共用一个编号空间，所以裸写 `#42` 可能指两者之一：先 `gh pr view 42`，失败再 `gh issue view 42`。

## 技能说「发布到 issue tracker」时

建一个 GitHub issue。

## 技能说「取出相关 ticket」时

按上面**读 issue** 读取。

## Wayfinding（`/wayfinder` 使用）

地图是一个 issue，每个 ticket 是一个子 issue。

- **地图**：一个带 `wayfinder:map` 标签的 issue，正文含 Notes / Decisions-so-far / Fog。`gh issue create --label wayfinder:map`。
- **子 ticket**：把 issue 作为地图的子 issue 关联（见**建子 issue**）。不支持子 issue 时，把子 issue 加进地图正文的任务列表，并在子 issue 正文顶部写 `Part of #<map>`。标签：`wayfinder:<type>`（`research`/`prototype`/`grilling`/`task`）。认领后把 ticket 指派给推进的开发者。
- **阻塞**：见**约定**下的**阻塞**。
- **前沿查询**：按地图顺序列出地图下未关闭、无指派人、无未关闭阻塞的子 issue，第一个即中选。`gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`。不支持子 issue 时，改从地图正文的任务列表读子 issue，并剔除已有指派人、或 `Blocked by` 行里还有未关闭 issue 的。
- **认领**：`gh issue edit <n> --add-assignee @me`，本次会话的第一次写操作。
- **解决**：`gh issue comment <n> --body "<answer>"`，再 `gh issue close <n>`，然后在**地图**的 `## Decisions so far` 标题下补一条上下文指针（要点 + 链接）。
