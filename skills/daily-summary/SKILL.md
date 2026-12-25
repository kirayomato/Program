---
name: daily-summary
description: 汇总用户在某一天通过 WorkBuddy 做了什么，输出按项目分组的工作日志，包含产出文件、关键结论和待接手事项。当用户要求「总结今天/昨天用 AI 干了什么」「生成每日总结」「回顾今天的工作」时使用；也适用于补写某个日期的工作记录。
agent_created: true
---

# 每日总结

把一天的会话记录还原成可读的工作日志。

## 数据来源与优先级

会话正文不在 `workbuddy.db` 里（`sessions` 表只有标题、目录、时间、模型），所以详情必须从下面几处取：

1. **会话清单**：`~/.workbuddy/workbuddy.db` 的 `sessions` 表——时间、标题、工作目录、模型、状态。
2. **项目 memory 日志**：`<cwd>/.workbuddy/memory/YYYY-MM-DD.md`——**信息密度最高，是主要事实来源**。通常记录了改了什么文件、关键结论、踩的坑。
3. **会话原始记录**：`~/.workbuddy/projects/<cwd 规范化目录>/<session-id>.jsonl`——完整对话流，一行一个事件。目录名由 cwd 把 `:`、`\`、`/` 等替换成 `-`（如 `D:/Program/GitLab/sop_sw` → `D-Program-GitLab-sop_sw`），文件名即 `sessions` 表的 id；盘符大小写可能不固定，`Temp` 下的临时目录多为小写 `c-`，找不到时按 session id 在 `projects/` 下搜更稳。每行带毫秒时间戳和 `type`/`role`：`message`（`role=user` 是用户输入，`role=assistant` 的 `output_text` 是回复正文）、`function_call`/`function_call_result`（工具名与参数），另有大量 `reasoning`，体量大，**不要整段读**，只在 memory 日志缺失、需要确认用户原话或最终结论时按需抽取。
4. **文件改动时间**：仅作补充证据，用于确认某个会话确实动了哪些文件。
5. `conversation_search` 工具：索引常常是空的（返回 0 条），不要当主力；只在脚本结果明显缺细节时试一次。

`~/.workbuddy/sessions/*.json` 是进程心跳（pid/端口/当前 cwd），不是会话记录，别当数据源。

## 执行步骤

1. 先跑收集脚本，拿到当天全部素材：

```bash
python ~/.workbuddy/skills/daily-summary/scripts/collect_daily.py --files
```

指定日期补写时加 `--date YYYY-MM-DD`。Windows 上用完整路径调用：`python "C:/Users/<用户>/.workbuddy/skills/daily-summary/scripts/collect_daily.py" --files`。

脚本输出包含：会话清单（含时间跨度）、每个仓库当天的 memory 日志正文、当天改动的文件列表。数据库路径可用 `--db` 覆盖，或用环境变量 `WORKBUDDY_DB`。

2. 逐个仓库读 memory 日志，提炼成结论。日志里已写清楚的内容直接采信，不要重新推理。

3. 对没有 memory 日志但有会话的仓库，用改动文件 + 文件名反推做了什么（例如 `main.go` 新增 `signal.Notify` 说明加了中断处理），推断要在措辞上标明是推断。

4. 组织输出。

## 输出要求

- 中文，按**时间线顺序**分项目成节，每节标题写「项目名 — 干了什么」。
- 每节内容：具体产出文件路径、关键结论（尤其是查出的 bug、回滚的决定、没跑的验证）。
- 会话标题只是入口，不要直接照抄成结论。
- 末尾单独一节「待接手 / 没做完」，列出未提交、未推送、未验证、已回滚待重议的事项。这一节是总结最有价值的部分，不能省。
- 用户在自动化任务里时，输出直接放在回复正文；用户要文件时，再落一份 Markdown。

## 必须注意的坑

- **时间跨度不等于工作时长**：会话的 `created_at`~`updated_at` 可能横跨数小时（中途挂起），不要写成「工作了 259 分钟」。
- **同一分钟批量改动是假信号**：几十个文件挤在同一分钟，通常是 git checkout / rebase / 整体检出，不是逐个编辑。脚本会给出 `注意:` 提示，遇到就别把它当编辑证据。
- **不要把「已回滚」写成「已完成」**：memory 日志里常记着方案实施后又被要求还原，措辞要准确。
- **跳过自动化会话**：`is_background_automation=1` 的是定时任务本身，不算用户的工作内容，可在开头提一句数量，不要展开。
- **不虚构**：当天没有任何记录就直说没有，不要用泛泛的「学习了新技术」凑内容。
