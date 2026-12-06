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

## 按星盘档案查询报告

```bash
stariver archives list --json
stariver archives reports --person <档案ID> --json

# 同样支持通过报告列表按档案查询
stariver reports list --person <档案ID> --json

# 从 reports 中取得观心报告的 report_id 后读取正文
stariver reports show <观心报告ID> --json
```

档案报告查询返回 `person_id`、`reports`（报告元数据）和 `insights`（星河问心历史，含回答与引用依据）。报告由后端按该档案的生日、时辰、性别关联，包含观心等已有报告；观心对应 `report_type=guanxin`、`sub_report_type=main`。问心历史可直接读取 `insights`，无需生成新报告。终端中运行 `archives reports` 可交互选择档案；JSON 模式需提供 `--person`。`archives list` 仍只列出人物及统计。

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

## 星河观心

`stariver guanxin` 根据出生信息生成星河观心报告，消耗 40 通宝，目前仅支持简体中文，无需解盘问答记录。

```bash
# 使用已有档案创建报告
stariver guanxin --person <档案ID> --no-wait --json

# 直接提供出生日期、钟表时间及城市
stariver guanxin --birthday 1990-01-01 --sex 男 --time 06:30 --city 北京 --name 张三 --no-wait --json

# 仅知道时辰也可生成
stariver guanxin --birthday 1990-01-01 --sex 男 --shichen 3 --no-wait --json

# 等待完成并读取完整 Markdown
stariver reports wait <报告ID> --json
stariver reports show <报告ID> --json
```

也支持 `--time HH:MM --lng <经度> --lat <纬度>`。使用 `--person` 时沿用档案的生日、时辰和性别；仅有时辰时，后端以时辰中点估算，并按出生时间为约数生成报告。终端会提示精度影响并要求二次确认，默认取消；JSON 或非交互模式会先报错提示，取得用户确认后才加 `--allow-approximate-time` 重试。上面的档案及时辰示例在 JSON 模式下都会先触发该提示。需要精确时间时请直接提供出生日期、钟表时间及地点。不加 `--no-wait` 会等待生成完成并输出报告。可在 `reports list --json` 中通过 `report_type=guanxin`、`sub_report_type=main` 识别观心报告。

## 星河问心

星河问心汇总当前用户在同一生辰（生日、时辰、性别）下、跨报告与会话的星河解盘问答，指出反复讨论背后的问题。专业版工作台会话不计入。当前至少需要 20 条问答，每次生成消耗 2 通宝；实际门槛和费用以查询接口返回为准。

```bash
# 查询问答数量、生成门槛、费用，以及最近 20 份结果与引用依据
stariver insight list --report <报告ID> --json

# 生成并等待完整结果；也可写成 insight create
stariver insight --report <报告ID> --json

# 使用后端授权可访问的分享报告
stariver insight list --report <分享ID> --report-type share_id --json
stariver insight --report <分享ID> --report-type share_id --json
```

生成命令复用流式断线续传，返回 `report_id`、`report_type` 和 `content`；不需要 `--question`，也不支持 `--no-wait`。终端交互模式下省略 `--report` 可选择已有报告。查询返回 `data.count`、`data.required`、`data.cost` 和 `data.items`；历史结果含 `answer`、`evidence`、`record_count` 和 `created_at`。通过 `insight list` 读取已保存的结果与依据，无需使用 `reports wait/show`。

## 双星映辉合盘

合盘按星盘档案选人：每位命主取档案最新的紫微本命报告，没有时使用八字本命报告，双方的紫微盘与八字盘由服务端重新排出。首轮报告消耗 20 通宝，生成约需 3–5 分钟；之后每次追问消耗 10 通宝。

```bash
# 找到双方的档案 ID
stariver archives list --json

# 生成姻缘合盘（business 为事业合盘，relationship 为关系合盘并需 --relationship <关系描述>）
stariver combine --person <档案ID1> --person-2 <档案ID2> --combine-type love --json

# 读取保存的合盘报告与追问
stariver history combine show --session <返回的会话ID> --json
```

称呼默认使用档案姓名，可用 `--name-1`、`--name-2` 覆盖。仍可用 `--report`、`--report-2` 直接指定报告 ID，但观心、中州派和同盘报告不能用于合盘。终端中省略档案参数可交互选择，生成前会显示费用并要求确认。

生成前会检查双方：两份报告出生信息完全相同时直接拒绝，请改用同盘互参；一方没有八字报告时，合盘不会判断该方的八字旺衰与喜用。终端会提示并要求确认；JSON 或非交互模式会先报错提示，取得用户确认后加 `--allow-missing-bazi` 重试。

报告在后台生成，成功后才扣费。生成失败时命令返回失败原因且不扣费；JSON 结果中的 `status` 为 `completed` 表示已保存。流式连接中断时不要重新生成，用 `history combine show` 查看首轮记录的 `status`（`generating`、`failed` 或 `completed`）。`history combine list` 也会返回每个会话的 `status`。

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
