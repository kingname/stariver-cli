# 渡星河 CLI

`stariver` 把渡星河网页里的排盘、报告与流式问答能力带到终端，并随安装包提供 Codex / Claude Code skill。

```bash
bun install
bun run src/index.ts help
bun test
bun run build
```

发布由 `v*` tag 触发，GitHub Actions 会生成 macOS、Linux 和 Windows x64 的独立可执行文件、skill 与 SHA-256 校验文件。

本地调试可通过 `STARIVER_TOKEN` 和 `STARIVER_API_URL` 覆盖配置。不要提交真实 token。

常用命令包括 `stariver daily-sign --report <紫微本命ID>` 生成星河日签，以及 `stariver update` 自动更新 CLI 与随包分发的 Codex / Claude Code skill。

## 中州派紫微报告

`stariver ziwei zhongzhou` 生成中州派·天地人三盘报告，消耗 40 通宝，目前仅支持简体中文。基准年由服务端设为当年，报告覆盖当年及未来五年，无需传入 `--year` 或 `--month`。

```bash
# 取得用户对本次生成的确认后，使用已有档案创建报告
stariver ziwei zhongzhou --person <档案ID> --no-wait --json

# 也可以直接传入出生信息
stariver ziwei zhongzhou --birthday 1990-01-01 --sex 男 --shichen 3 --name 张三 --no-wait --json

# 等待完成并读取完整 Markdown
stariver reports wait <报告ID> --json
stariver reports show <报告ID> --json
```

支持已有的 `--time HH:MM --city <城市>` 或 `--time HH:MM --lng <经度> --lat <纬度>` 钟表时间输入。不加 `--no-wait` 时会等待生成完成并输出报告。`reports list --json` 中可通过 `report_type=ziwei`、`sub_report_type=zhongzhou` 识别中州派报告。

生成后可使用 `stariver explain --report <报告ID> --question <问题>` 解盘。中州派报告暂不适用于合盘、镜中人、同盘互参或星河日签。

## 合盘报告对比

选择两份同类型、恰好包含一个共同人物的已有合盘，例如 A 与 B、A 与 C 的两份姻缘合盘。使用合盘的 `session_id`，与个人报告的 `report_id` 区分。

```bash
# 查找第一份来源合盘
stariver history combine list --session-kind standard --json

# 查询可对比的另一份合盘
stariver combine candidates --source-session <合盘会话ID1> --json

# 生成对比报告
stariver combine compare --source-session <合盘会话ID1> --source-session-2 <合盘会话ID2> --json

# 查看对比历史与完整内容
stariver history combine list --session-kind comparison --json
stariver history combine show --session <返回的对比会话ID> --json
```

在终端中运行 `stariver combine compare` 可交互选择两份合盘，生成后继续追问。`--json` 模式需要明确提供两个来源会话 ID，并返回对比内容、来源 ID 和新的 `session_id`。可用 `--session <ID>` 指定生成会话。

候选查询返回 `next_cursor` 时，用相同的 `--source-session` 加上 `--cursor <next_cursor>` 继续查询；即使当前页没有候选，也应按游标继续。合盘历史每页最多 20 条，下一页使用上一页最后一条记录的 `_id` 作为 `--cursor`。交互选择支持加载更多。
