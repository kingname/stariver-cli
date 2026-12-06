---
name: stariver
description: Use the installed stariver CLI to work with 渡星河 Chinese metaphysics services. Trigger when the user asks to create or read 紫微斗数 natal, 中州派天地人三盘, 大限, 流年, 流月 or 飞星 reports; 八字 natal, 大运 or 流年 reports; 同盘互参, 星河解盘, 星河观心, 星河问心, 双星映辉合盘及合盘报告对比, 梅花易数, 星河落卦, 镜中人 or 星河日签; to list their Stariver archives and reports; or to update the CLI and this skill.
---

# 渡星河 CLI

Call `stariver` instead of reproducing API requests. Never read or print an existing stored token. Only ask for a new token when authentication setup is required.

## 高成本报告确认

生成任何新的紫微、八字、观心、同盘报告或双星映辉合盘前，必须向用户说明将要生成的具体报告，并取得用户对本次生成的明确确认。即使用户最初已经要求生成，也要在执行生成命令前二次确认。未收到肯定答复时停止，不得运行 `stariver ziwei ...`、`stariver bazi ...`、`stariver guanxin ...`、`stariver tongpan ...` 或生成普通合盘的 `stariver combine`。合盘首轮报告消耗 20 通宝，之后每次追问 10 通宝，确认时须说明费用。

先查找是否已有符合人物、体系和时间范围的已完成报告。读取或解读已有报告无需确认；只有创建新报告需要确认。一次确认只适用于当次说明的报告，不要把其他操作的同意视为生成许可。

例如，用户问“2026 年运势如何”时，先查找对应的 2026 流年报告。如果不存在，说明“当前没有对应的 2026 流年报告，生成报告成本较高。是否允许我现在生成？”然后等待用户回答；不可自行生成。

## Workflow

1. Before the first authenticated command, run `stariver auth status --json`.
2. If no token is configured or authentication has expired, tell the user: open https://my.stariver.me, register or sign in, click the avatar in the top-right corner, obtain a new token, then send it to the agent for configuration. Wait for the user to provide it.
3. When the user provides the new token, configure it with `stariver auth set-token --token <token> --json`, verify with `stariver auth status --json`, then continue the original request. Never echo, quote, save it outside the CLI config, or include it in the final response.
4. Run `stariver archives list --json` when the user refers to a person by name but has not supplied a person ID.
5. When a person ID is known, run `stariver archives reports --person <ID> --json` (or `stariver reports list --person <ID> --json`) to obtain that person's `reports` and saved `insights`. Otherwise run `stariver reports list --json` when a report ID is required. Match the requested person, system, period, and completed status; ask only if multiple plausible reports remain. 观心报告匹配 `report_type=guanxin`、`sub_report_type=main`，再用 `reports show <report_id>` 读取正文；问心历史直接读取 `insights` 中的回答与依据。
6. Distinguish generated reports from conversation history. Use `stariver reports ...` for saved 紫微、八字、观心 and 同盘 report files identified by `report_id`; use `stariver history explain ...` or `stariver history combine ...` for saved question-and-answer sessions identified by `session_id`. When the user only says “历史记录”, infer from whether they want a report file or prior conversation, and ask only if the intent remains ambiguous.
7. Before creating 紫微大限 or 八字大运, run the same birth-based command with `--list --json`. These read-only calls dynamically derive the valid periods from the birthday, birth time, and sex. If the user named a target age or year, select the returned period containing it; otherwise ask the user to choose from the returned periods. Never invent or alter period boundaries.
8. Pass complete flags and `--json`. Do not rely on interactive prompts.
9. For long report jobs, prefer `--no-wait`, return the task ID, then use `stariver reports wait <id> --json` and `stariver reports show <id> --json`. Add `--type tongpan` for 同盘 tasks.
10. For 星河解盘、合盘 and 合盘对比, keep the returned `session_id`. If streaming fails or the visible output is incomplete, read the saved conversation with `stariver history explain show --session <ID> --json` or `stariver history combine show --session <ID> --json`. Surface any returned `warnings`, which can indicate that the content was not saved. 合盘报告在后台生成并在成功后才扣费；流式中断时不要重新运行 `stariver combine`（会再扣 20 通宝），而是读取历史中首轮记录的 `status`：`generating` 表示仍在生成，稍后再读；`failed` 表示失败且未扣费，向用户转述 `error`；`completed` 时读取 `answer`。
11. Report quota, validation, and authentication errors verbatim. Do not retry 4xx errors.

## Command map

- 档案报告与问心历史：`stariver archives reports --person <档案ID> --json`
- 紫微：`stariver ziwei natal|zhongzhou|daxian|liunian|liuyue|feixing`
- 八字：`stariver bazi natal|dayun|liunian`
- 星河观心：`stariver guanxin --person <档案ID> --no-wait --json`
- 同盘互参：`stariver tongpan --report <紫微ID> --report-2 <八字ID>`
- 解盘：`stariver explain --report <ID> --question <问题>`
- 星河问心：`stariver insight --report <ID> --json`
- 问心门槛与历史：`stariver insight list --report <ID> --json`
- 合盘：`stariver combine --person <档案ID1> --person-2 <档案ID2> --combine-type love|business|relationship --json`
- 合盘对比候选：`stariver combine candidates --source-session <合盘会话ID1> --json`
- 合盘对比：`stariver combine compare --source-session <合盘会话ID1> --source-session-2 <合盘会话ID2> --json`
- 解盘历史：`stariver history explain list --json`；`stariver history explain show --session <ID> --json`
- 合盘历史：`stariver history combine list --json`；`stariver history combine show --session <ID> --json`
- 对比历史：`stariver history combine list --session-kind comparison --json`；使用相同的 `history combine show` 读取内容
- 梅花：`stariver meihua --question <问题> [--method time|number]`
- 落卦：`stariver luogua --question <现实处境>`
- 镜中人：`stariver mirror --report <ID> --question <问题> --mirror-type past|future`
- 星河日签：`stariver daily-sign --report <紫微本命ID>`
- 更新：`stariver update --json`

Use `--person <档案ID>` for birth-based reports. For direct birth data, pass `--birthday YYYY-MM-DD --sex 男|女` plus either `--shichen 0-12` or `--time HH:MM --city <城市>`.

星河观心使用 `stariver guanxin <birth flags> --no-wait --json`，当前消耗 40 通宝，仅支持简体中文。生成前说明费用并遵守上面的本次报告确认规则。该报告根据出生信息生成，无需解盘问答记录。`--person` 使用档案的生日、时辰和性别；仅有时辰时，后端以时辰中点估算并标记出生时间为约数。须向用户说明精度影响并取得明确确认后，才可加 `--allow-approximate-time`；不得自动加此参数绕过提示。JSON 模式未提供此参数会在创建前返回确认提示，终端模式会交互确认。需要精确时间时直接提供 `--birthday`、`--sex`、`--time` 及 `--city` 或 `--lng --lat`。用 `reports list` 查找 `report_type=guanxin`、`sub_report_type=main` 的已有报告，通过 `reports wait`、`reports show` 等待和读取。

星河问心先运行 `insight list --report <ID> --json`，查询 `data.count`（问答数）、`data.required`（门槛）、`data.cost`（费用）及 `data.items`（最近 20 份结果，含回答和引用依据）。当前门槛为 20 条、费用为 2 通宝，以接口返回为准。记录按同一生辰跨报告、跨会话汇总，专业版工作台会话不计入。已有结果直接读取；用户要求生成时运行 `insight --report <ID> --json`，也可使用 `insight create`。分享报告加 `--report-type share_id`，并将分享 ID 传给 `--report`。该命令不需要问题或出生参数，不支持 `--no-wait`，等待后返回 `content`；已保存结果及依据通过 `insight list` 读取，不使用 `reports wait/show` 或解盘历史命令。

中州派天地人三盘使用 `stariver ziwei zhongzhou <birth flags> --no-wait --json`，目前仅支持简体中文，消耗 40 通宝。生成前说明费用并遵守上面的本次报告确认规则。基准年由服务端确定为当年，无需 `--year` 或 `--month`。查找已有报告时匹配 `report_type=ziwei`、`sub_report_type=zhongzhou`，三合派本命报告对应 `sub_report_type=main`，两者分别匹配。通过 `reports wait`、`reports show` 等待和读取报告，可继续用 `explain` 解盘；中州派报告暂不适用于合盘、镜中人、同盘互参或星河日签。

For 紫微大限, first run `stariver ziwei daxian <birth flags> --list --json`, then pass one returned `ageRange` as `--ages <start,end>`. For 八字大运, first run `stariver bazi dayun <birth flags> --list --json`, then pass one returned period as `--dayun <startYear,endYear>`. The CLI rejects intervals that were not generated from the same birth information. Pass `--year` for 流年 and `--year --month` for 流月.

For 双星映辉合盘, select both people by archive: run `stariver archives list --json`, then pass their `person_id` values to `--person` and `--person-2`. The CLI uses each archive's `latest_ziwei_main_task_id`, falling back to `latest_bazi_main_task_id`, and the backend re-derives both 紫微 and 八字 charts. If an archive has neither, tell the user to create a 紫微 or 八字 natal report first (subject to the confirmation rule). Names default to the archive names; override with `--name-1/--name-2` only when the user asks. For `relationship`, also pass `--relationship <关系描述>`. `--report/--report-2` still accept report IDs, but 观心、中州派 and 同盘 reports cannot be used. Before generating, the CLI checks the pair: two reports with the same birth data are rejected (suggest 同盘互参 instead); if a party has no 八字 report, JSON mode stops with a notice that 八字旺衰与喜用 will not be judged for that person. Relay the notice and ask whether to generate their 八字 report first or continue; only after explicit consent rerun with `--allow-missing-bazi`. Never add that flag on your own. A successful result has `status=completed`; generation failures exit with an error and are not charged. Interactive follow-ups in a terminal cost 10 通宝 each.

For 合盘报告对比, use existing 合盘 `session_id` values. Find the first source with `stariver history combine list --session-kind standard --json` (only rows whose `status` is `completed` can be used), then query `combine candidates` to choose the second source. The backend matches the same 合盘类型 and exactly one common person; use the returned `common_name` and `comparison_name_1/2` to explain the pair. Do not substitute personal report IDs or existing comparison sessions as sources. Keep following `next_cursor` with `--cursor` while searching candidates, including empty pages that still return a cursor. For history pagination, use the last row's `_id` when a page contains 20 rows. Run `combine compare` with both chosen source IDs and retain its returned comparison `session_id` for reading the result later. Read both the initial comparison and later follow-ups with `history combine show`; interactive follow-ups are available when running without `--json` in a terminal.
