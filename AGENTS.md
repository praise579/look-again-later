# look-again-later

## Agent skills

### Issue tracker

GitHub Issues，一律用 `gh` CLI。读写 issue 前先读 `docs/agents/issue-tracker.md`。

### Triage labels

默认五个角色标签，字符串与角色同名。打标签前读 `docs/agents/triage-labels.md`。

### Domain docs

领域文档（`GLOSSARY.md`、`docs/adr/`）的消费规则。探索代码库前先读 `docs/agents/domain.md`。

## 交互方式

提问用 `ask_user_question` 工具，每题给可点选选项并标注推荐项。收到答复后再问下一轮。
