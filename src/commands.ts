import { setTimeout as delay } from "node:timers/promises";
import { booleanFlag, numberFlag, stringFlag } from "./args";
import { ApiError, StariverApi } from "./api";
import { clearConfig, configPath, loadConfig, saveConfig } from "./config";
import { ask, choose, eventChunk, isInteractive, output } from "./ui";
import type { ArchivePerson, BirthInput, JsonObject, ParsedArgs, ReportRow } from "./types";
import { checkForUpdate, installUpdate } from "./update";
import { VERSION } from "./version";

type CommandContext = {
  args: ParsedArgs;
  api: StariverApi;
  json: boolean;
};

const ACTIVE_STATUSES = new Set(["queued", "pending", "running", "processing", "created"]);
const STREAM_MAX_RETRIES = 120;

function query(path: string, params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") search.set(key, String(value));
  return `${path}?${search}`;
}

function required(value: string, label: string, json: boolean): Promise<string> {
  if (value) return Promise.resolve(value);
  if (!isInteractive(json)) throw new Error(`缺少 ${label}`);
  return ask(label);
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" ? value as JsonObject : {};
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

async function listArchives(api: StariverApi): Promise<ArchivePerson[]> {
  const body = await api.json<JsonObject>("/api/archive/person/list");
  return asArray<ArchivePerson>(asObject(body.data).persons);
}

function reportListRow(row: ReportRow): ReportRow {
  return {
    task_id: row.task_id,
    report_type: row.report_type,
    sub_report_type: row.sub_report_type,
    status: row.status,
    birthday: row.birthday,
    shichen: row.shichen,
    sex: row.sex,
    comment: row.comment,
    created_at: row.created_at,
  };
}

async function listReports(api: StariverApi): Promise<ReportRow[]> {
  const standardBody = await api.json<unknown>("/api/report/query");
  const standardRows = Array.isArray(standardBody)
    ? standardBody as ReportRow[]
    : asArray<ReportRow>(asObject(standardBody).data);
  const standard = standardRows.map(reportListRow);
  let tongpan: ReportRow[] = [];
  try {
    const body = await api.json<JsonObject>("/api/tongpan/tasks");
    tongpan = asArray<ReportRow>(body.data).map((item) => reportListRow({
      ...item,
      report_type: "tongpan",
      sub_report_type: "tongpan",
    }));
  } catch {
    // 常规报告仍可使用，不让同盘列表故障阻断整个命令。
  }
  return [...standard, ...tongpan];
}

function reportLabel(report: ReportRow): string {
  const kind = report.report_type === "tongpan"
    ? "同盘互参"
    : `${report.report_type || "报告"}/${report.sub_report_type || "main"}`;
  return `${report.comment || report.birthday || "未命名"} · ${kind} · ${report.status || "unknown"} · ${report.task_id}`;
}

async function selectReport(
  ctx: CommandContext,
  flagName = "report",
  completedOnly = true,
  predicate: (report: ReportRow) => boolean = () => true,
): Promise<ReportRow> {
  const id = stringFlag(ctx.args, flagName);
  const rows = await listReports(ctx.api);
  if (id) {
    const found = rows.find((row) => row.task_id === id);
    if (found && !predicate(found)) throw new Error(`报告 ${id} 不适用于当前命令`);
    return found || { task_id: id };
  }
  const candidates = rows.filter((row) => (!completedOnly || row.status === "completed") && predicate(row));
  if (!isInteractive(ctx.json)) throw new Error(`缺少 --${flagName} <报告ID>`);
  return await choose("请选择报告", candidates, reportLabel);
}

async function resolveBirth(ctx: CommandContext): Promise<BirthInput> {
  const personId = stringFlag(ctx.args, "person");
  if (personId) {
    const person = (await listArchives(ctx.api)).find((item) => item.person_id === personId);
    if (!person) throw new Error(`找不到档案：${personId}`);
    return {
      birthday: person.birthday,
      shichen: person.shichen,
      sex: person.sex,
      name: person.name,
      archive_person_id: person.person_id,
    };
  }

  const birthday = await required(stringFlag(ctx.args, "birthday"), "阳历生日 YYYY-MM-DD", ctx.json);
  let sex = stringFlag(ctx.args, "sex");
  if (!sex && isInteractive(ctx.json)) sex = await ask("性别（男/女）");
  if (sex !== "男" && sex !== "女") throw new Error("--sex 仅支持 男 或 女");
  const birth: BirthInput = { birthday, sex, name: stringFlag(ctx.args, "name") };
  const time = stringFlag(ctx.args, "time");
  const city = stringFlag(ctx.args, "city");
  const lng = numberFlag(ctx.args, "lng");
  const lat = numberFlag(ctx.args, "lat");
  const shichen = numberFlag(ctx.args, "shichen");
  if (city || lng !== undefined || lat !== undefined) {
    birth.time = await required(time, "出生钟表时间 HH:MM", ctx.json);
    if (city) birth.city = city;
    else {
      if (lng === undefined || lat === undefined) throw new Error("经纬度时间需要同时提供 --lng 和 --lat");
      birth.lng = lng;
      birth.lat = lat;
    }
  } else {
    let resolved = shichen;
    if (resolved === undefined && isInteractive(ctx.json)) resolved = Number(await ask("时辰编号 0-12"));
    if (resolved === undefined || !Number.isInteger(resolved) || resolved < 0 || resolved > 12) {
      throw new Error("请提供 --shichen 0-12，或 --time 配合 --city / --lng --lat");
    }
    birth.shichen = resolved;
  }
  return birth;
}

function reportSummary(row: ReportRow): JsonObject {
  return {
    report_id: row.task_id,
    report_type: row.report_type,
    sub_report_type: row.sub_report_type,
    status: row.status,
    name: row.comment || "",
    birthday: row.birthday,
    shichen: row.shichen,
    sex: row.sex,
    created_at: row.created_at,
  };
}

async function reportStatus(api: StariverApi, id: string): Promise<JsonObject> {
  return await api.json<JsonObject>(query("/api/ziwei/check", { task_id: id }));
}

async function waitStandardReport(api: StariverApi, id: string): Promise<JsonObject> {
  while (true) {
    const status = await reportStatus(api, id);
    const value = String(status.status || "unknown");
    if (value === "completed") return status;
    if (value === "failed") throw new Error(String(status.error || "报告生成失败"));
    if (!ACTIVE_STATUSES.has(value)) throw new Error(`未知报告状态：${value}`);
    console.error(`报告 ${id} 状态：${value}，继续等待…`);
    await delay(value === "queued" ? 15_000 : 3_000);
  }
}

async function waitTongpan(api: StariverApi, id: string): Promise<ReportRow> {
  while (true) {
    const task = await tongpanStatus(api, id);
    if (task.status === "completed") return task;
    if (task.status === "failed") throw new Error(String(task.error || "同盘报告生成失败"));
    console.error(`同盘 ${id} 状态：${task.status || "unknown"}，继续等待…`);
    await delay(5_000);
  }
}

async function tongpanStatus(api: StariverApi, id: string): Promise<ReportRow> {
  const body = await api.json<JsonObject>("/api/tongpan/tasks");
  const task = asArray<ReportRow>(body.data).find((item) => item.task_id === id);
  if (!task) throw new Error("同盘任务不存在");
  return task;
}

async function reportMarkdown(api: StariverApi, id: string, type = ""): Promise<string> {
  if (type === "tongpan") return await api.text(query("/api/tongpan/report", { task_id: id, format: "markdown" }));
  return await api.text(query("/api/ziwei/download", { task_id: id, pdf: false, report_format: "markdown" }));
}

async function createReport(ctx: CommandContext, reportType: "ziwei" | "bazi" | "guanxin", subType: string): Promise<void> {
  const birth = await resolveBirth(ctx);
  if (reportType === "guanxin" && !birth.time && !booleanFlag(ctx.args, "allow-approximate-time")) {
    const notice = "星河观心仅收到出生时辰，将以时辰中点估算，报告会按出生时间为约数生成，精度可能受影响。";
    if (!isInteractive(ctx.json)) {
      throw new Error(`${notice}请取得用户确认后加 --allow-approximate-time 再执行，或提供 --birthday、--sex、--time 及 --city / --lng --lat。`);
    }
    console.error(notice);
    const answer = await ask("是否按约数继续生成？[y/N]");
    if (!["y", "yes", "是", "确认"].includes(answer.toLowerCase())) throw new Error("已取消星河观心报告生成");
  }
  const body: JsonObject = {
    ...birth,
    task_id: crypto.randomUUID(),
    report_type: reportType,
    sub_report_type: subType,
    lang: "zh-CN",
  };
  if (reportType === "ziwei" && subType === "daxian") {
    const result = await ctx.api.post<JsonObject>("/api/daxian_age_list", { ...birth, report_type: "ziwei", lang: "zh-CN" });
    const daxianList = asArray<JsonObject>(result.data);
    if (booleanFlag(ctx.args, "list")) return output({ daxian_age_list: daxianList }, ctx.json);
    const agesFlag = stringFlag(ctx.args, "ages");
    if (agesFlag) {
      const ages = agesFlag.split(",").map(Number);
      if (ages.length !== 2 || ages.some((value) => !Number.isInteger(value))) throw new Error("--ages 格式应为 起始虚岁,结束虚岁");
      const selected = daxianList.find((item) => {
        const range = asArray<number>(item.ageRange);
        return range[0] === ages[0] && range[1] === ages[1];
      });
      if (!selected) {
        const options = daxianList.map((item) => asArray<number>(item.ageRange).join(",")).filter(Boolean).join("；");
        throw new Error(`--ages 必须选择根据出生信息生成的大限区间：${options || "暂无可选区间"}`);
      }
      body.target_daxian_age = selected.ageRange;
    } else {
      if (!isInteractive(ctx.json)) throw new Error("大限报告需要先运行同一命令并加 --list，随后用 --ages 选择返回的起始虚岁,结束虚岁");
      const selected = await choose<JsonObject>("请选择大限", daxianList, (item) => {
        const range = asArray<number>(item.ageRange);
        return `${range.join("-")}岁 · ${String(item.palaceName || "")}`;
      });
      body.target_daxian_age = selected.ageRange;
    }
  }
  if (subType === "liunian") {
    const year = numberFlag(ctx.args, "year") ?? (isInteractive(ctx.json) ? Number(await ask("目标年份")) : undefined);
    if (!year) throw new Error("流年报告需要 --year");
    body.target_liunian = year;
  }
  if (reportType === "ziwei" && subType === "liuyue") {
    const year = numberFlag(ctx.args, "year") ?? (isInteractive(ctx.json) ? Number(await ask("农历年份")) : undefined);
    const month = numberFlag(ctx.args, "month") ?? (isInteractive(ctx.json) ? Number(await ask("农历月份 1-12")) : undefined);
    if (!year || !month || month < 1 || month > 12) throw new Error("流月报告需要 --year 和 --month 1-12");
    body.target_liunian = year;
    body.target_liuyue = month;
  }
  if (reportType === "ziwei" && subType === "feixing" && numberFlag(ctx.args, "year")) body.target_liunian = numberFlag(ctx.args, "year");
  if (reportType === "bazi" && subType === "dayun") {
    const result = await ctx.api.post<JsonObject>("/api/dayun_year_list", { ...birth, report_type: "bazi", lang: "zh-CN" });
    const dayunList = asArray<JsonObject>(result.dayun_info_list);
    if (booleanFlag(ctx.args, "list")) return output({ dayun_info_list: dayunList }, ctx.json);
    const dayunFlag = stringFlag(ctx.args, "dayun");
    if (dayunFlag) {
      const years = dayunFlag.split(",").map(Number);
      if (years.length !== 2 || years.some((value) => !Number.isInteger(value))) throw new Error("--dayun 格式应为 起始年,结束年");
      const selected = dayunList.find((item) => item.year_start === years[0] && item.year_end === years[1]);
      if (!selected) {
        const options = dayunList.map((item) => `${item.year_start},${item.year_end}`).join("；");
        throw new Error(`--dayun 必须选择根据出生信息生成的大运区间：${options || "暂无可选区间"}`);
      }
      body.target_dayun_info = {
        year_start: selected.year_start,
        year_end: selected.year_end,
        ganzhi: "",
      };
    } else {
      if (!isInteractive(ctx.json)) throw new Error("大运报告需要先运行同一命令并加 --list，随后用 --dayun 选择返回的起始年,结束年");
      const selected = await choose<JsonObject>("请选择大运", dayunList, (item) => `${item.year_start}-${item.year_end} · ${item.ganzhi}`);
      body.target_dayun_info = {
        year_start: selected.year_start,
        year_end: selected.year_end,
        ganzhi: "",
      };
    }
  }
  const created = await ctx.api.post<JsonObject>("/api/ziwei/create", body);
  const taskId = String(created.task_id || body.task_id);
  if (booleanFlag(ctx.args, "no-wait")) return output({ ...created, task_id: taskId, report_id: taskId }, ctx.json);
  console.error(`任务已创建：${taskId}。可随时按 Ctrl-C 离开，稍后运行 stariver reports wait ${taskId}。`);
  await waitStandardReport(ctx.api, taskId);
  const markdown = await reportMarkdown(ctx.api, taskId);
  output(ctx.json ? { task_id: taskId, report_id: taskId, status: "completed", markdown } : markdown, ctx.json);
}

async function commandArchiveReports(ctx: CommandContext): Promise<void> {
  let personId = stringFlag(ctx.args, "person");
  if (!personId) {
    if (!isInteractive(ctx.json)) throw new Error("archives reports 需要 --person <档案ID>");
    const person = await choose("请选择档案", await listArchives(ctx.api), (item) => `${item.name} · ${item.birthday} · ${item.sex} · ${item.person_id}`);
    personId = person.person_id;
  }
  const body = await ctx.api.json<JsonObject>(`/api/archive/person/${encodeURIComponent(personId)}/reports`);
  if (body.success === false) throw new Error(String(body.message || body.error || "档案报告读取失败"));
  const reports = asArray<ReportRow>(body.data).map(reportSummary);
  const insights = asArray<JsonObject>(body.insights);
  if (ctx.json) return output({ person_id: personId, reports, insights }, true);
  if (!reports.length) console.log("该档案暂无报告");
  reports.forEach((row) => console.log(`${row.report_id}\t${row.status}\t${row.report_type}/${row.sub_report_type}\t${row.name || row.birthday || ""}`));
  console.log("\n星河问心历史：");
  printInsightItems(insights);
}

async function commandReports(ctx: CommandContext, action: string): Promise<void> {
  if (action === "list") {
    if (stringFlag(ctx.args, "person")) return await commandArchiveReports(ctx);
    const rows = (await listReports(ctx.api)).map(reportSummary);
    if (ctx.json) return output({ reports: rows }, true);
    rows.forEach((row) => console.log(`${row.report_id}\t${row.status}\t${row.report_type}/${row.sub_report_type}\t${row.name || row.birthday || ""}`));
    return;
  }
  const id = stringFlag(ctx.args, "report") || ctx.args.positionals[2] || "";
  if (!id) throw new Error(`reports ${action} 需要报告 ID`);
  if (action === "status") {
    const status = stringFlag(ctx.args, "type") === "tongpan"
      ? await tongpanStatus(ctx.api, id)
      : await reportStatus(ctx.api, id);
    return output(status, ctx.json);
  }
  if (action === "wait") {
    const type = stringFlag(ctx.args, "type");
    const status = type === "tongpan" ? await waitTongpan(ctx.api, id) : await waitStandardReport(ctx.api, id);
    return output(status, ctx.json);
  }
  if (action === "show") {
    let type = stringFlag(ctx.args, "type");
    if (!type) type = (await listReports(ctx.api)).find((row) => row.task_id === id)?.report_type || "";
    const markdown = await reportMarkdown(ctx.api, id, type);
    return output(ctx.json ? { report_id: id, report_type: type || "standard", markdown } : markdown, ctx.json);
  }
  throw new Error("reports 支持 list、status、wait、show");
}

function historyTranscript(records: JsonObject[]): string {
  return records.map((record) => `问：${String(record.question || "")}\n\n答：${String(record.answer || "")}`).join("\n\n---\n\n");
}

async function commandHistory(ctx: CommandContext, kind: string, requestedAction: string): Promise<void> {
  if (kind !== "explain" && kind !== "combine") throw new Error("history 支持 explain 和 combine");
  const sessionId = stringFlag(ctx.args, "session");
  const action = requestedAction || (sessionId ? "show" : "list");
  if (action !== "list" && action !== "show") throw new Error("history 支持 list 和 show");

  if (kind === "combine") {
    if (action === "list") {
      const sessionKind = stringFlag(ctx.args, "session-kind") || "all";
      if (!["all", "standard", "comparison"].includes(sessionKind)) throw new Error("--session-kind 支持 all、standard 和 comparison");
      const body = await ctx.api.json<JsonObject>(query("/api/combine/sessions", {
        cursor: stringFlag(ctx.args, "cursor"), session_kind: sessionKind,
      }));
      if (body.success === false) throw new Error(String(body.message || "合盘历史读取失败"));
      if (ctx.json) return output(body, true);
      asArray<JsonObject>(body.data).forEach((item) => console.log(combineSessionLine(item)));
      return;
    }
    if (!sessionId) throw new Error("history combine show 需要 --session <会话ID>");
    const body = await ctx.api.json<JsonObject>(query("/api/combine/history", { session_id: sessionId }));
    if (ctx.json) return output(body, true);
    return output(historyTranscript(asArray<JsonObject>(body.data).map((record) => {
      if (record.status === "generating") return { ...record, answer: "（合盘报告仍在后台生成，请稍后再查看）" };
      if (record.status === "failed") return { ...record, answer: `（合盘报告生成失败，没有扣除通宝${record.error ? `：${record.error}` : ""}）` };
      return record;
    })), false);
  }

  if (action === "list") {
    const body = await ctx.api.json<JsonObject>(query("/api/chat/history", {
      report_id: "explain",
      cursor: stringFlag(ctx.args, "cursor"),
    }));
    if (ctx.json) return output(body, true);
    asArray<JsonObject>(body.data).forEach((item) => {
      console.log(`${item.session_id || item.report_id}\t${item.created_at || ""}\t${item.question || ""}`);
    });
    return;
  }
  const reportId = stringFlag(ctx.args, "report");
  if (!sessionId && !reportId) throw new Error("history explain show 需要 --session <会话ID>；旧记录可使用 --report <报告ID>");
  const body = await ctx.api.json<JsonObject>(query("/api/chat/history", {
    report_id: "explain",
    session_id: sessionId,
    filter_report_id: sessionId ? "" : reportId,
  }));
  const records = asArray<JsonObject>(body.data).sort((left, right) => {
    return new Date(String(left.created_at || "")).getTime() - new Date(String(right.created_at || "")).getTime();
  });
  return output(ctx.json ? { ...body, data: records } : historyTranscript(records), ctx.json);
}

async function commandTongpan(ctx: CommandContext): Promise<void> {
  const available = await ctx.api.json<JsonObject>("/api/tongpan/reports");
  const ziwei = asArray<ReportRow>(available.ziwei_reports);
  const bazi = asArray<ReportRow>(available.bazi_reports);
  let ziweiId = stringFlag(ctx.args, "report");
  let baziId = stringFlag(ctx.args, "report-2");
  if (!ziweiId) ziweiId = (await choose("请选择紫微本命报告", ziwei, reportLabel)).task_id;
  const ziweiRow = ziwei.find((item) => item.task_id === ziweiId);
  const matchingBazi = ziweiRow ? bazi.filter((item) => item.birthday === ziweiRow.birthday && item.shichen === ziweiRow.shichen && item.sex === ziweiRow.sex) : bazi;
  if (!baziId) baziId = (await choose("请选择同一生辰的八字本命报告", matchingBazi, reportLabel)).task_id;
  const created = await ctx.api.post<JsonObject>("/api/tongpan/create", { ziwei_task_id: ziweiId, bazi_task_id: baziId });
  const id = String(created.task_id || "");
  if (!id || booleanFlag(ctx.args, "no-wait")) return output(created, ctx.json);
  console.error(`任务已创建：${id}。可随时按 Ctrl-C 离开，稍后运行 stariver reports wait ${id} --type tongpan。`);
  await waitTongpan(ctx.api, id);
  const markdown = await reportMarkdown(ctx.api, id, "tongpan");
  output(ctx.json ? { task_id: id, report_id: id, status: "completed", markdown } : markdown, ctx.json);
}

type StreamResult = { content: string; history_id?: string; result?: unknown; warnings?: string[] };

async function streamRequest(ctx: CommandContext, path: string, body: JsonObject, streamOutput = true): Promise<StreamResult> {
  const eventId = String(body.event_id || crypto.randomUUID());
  let lastEventId = String(body.last_event_id || "");
  let content = "";
  let historyId = "";
  let result: unknown;
  const warnings: string[] = [];
  for (let retry = 0; retry < STREAM_MAX_RETRIES; retry += 1) {
    try {
      await ctx.api.sse(path, { ...body, event_id: eventId, last_event_id: lastEventId }, (event) => {
        if (event.data === "[DONE]") return;
        if (event.id && event.type !== "history" && event.type !== "result") lastEventId = event.id;
        let parsed: JsonObject = {};
        try { parsed = asObject(JSON.parse(event.data)); } catch { /* plain stream chunk */ }
        if (event.type === "history") {
          historyId = String(parsed.history_id || "");
          return;
        }
        if (event.type === "result") {
          result = parsed.result ?? parsed;
          return;
        }
        if (event.type === "meta") return;
        if (event.type === "error") throw new ApiError(String(parsed.message || event.data), 400);
        if (typeof parsed.error === "string" && parsed.error) throw new ApiError(parsed.error, 400);
        if (parsed.error === true) throw new ApiError(String(parsed.message || content || "生成失败，请稍后重试"), 400);
        if (typeof parsed.warning === "string" && parsed.warning) {
          warnings.push(parsed.warning);
          if (!ctx.json) console.error(parsed.warning);
          return;
        }
        const chunk = eventChunk(event.data);
        if (chunk) {
          content += chunk;
          if (!ctx.json && streamOutput) process.stdout.write(chunk);
        }
      });
      if (!ctx.json && streamOutput && content && !content.endsWith("\n")) process.stdout.write("\n");
      return { content, history_id: historyId || undefined, result, warnings: warnings.length ? warnings : undefined };
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
      if (retry === STREAM_MAX_RETRIES - 1) throw error;
      console.error("流式连接中断，正在续传…");
      await delay(1_000);
    }
  }
  throw new Error("流式请求失败");
}

async function commandExplain(ctx: CommandContext): Promise<void> {
  const report = await selectReport(ctx);
  let question = await required(stringFlag(ctx.args, "question"), "想问渡小星什么", ctx.json);
  const messages: JsonObject[] = [];
  const sessionId = stringFlag(ctx.args, "session") || crypto.randomUUID();
  let latest: StreamResult | undefined;
  while (question) {
    messages.push({ role: "user", content: question });
    try {
      latest = await streamRequest(ctx, "/api/explain/sse", {
        report_id: report.task_id,
        report_type: "report_id",
        messages,
        model: stringFlag(ctx.args, "model") || "standard",
        session_id: sessionId,
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}；解盘会话 ID：${sessionId}，可运行 stariver history explain show --session ${sessionId} --json 恢复已保存内容`);
    }
    messages.push({ role: "model", content: latest.content });
    if (!isInteractive(ctx.json)) break;
    question = await ask("继续追问（直接回车退出）");
  }
  if (ctx.json) output({ report_id: report.task_id, session_id: sessionId, ...latest }, true);
}

async function commandMirror(ctx: CommandContext): Promise<void> {
  const report = await selectReport(ctx, "report", true, (row) => row.sub_report_type !== "zhongzhou");
  let question = await required(stringFlag(ctx.args, "question"), "想和镜中人说什么", ctx.json);
  const messages: JsonObject[] = [];
  let latest: StreamResult | undefined;
  while (question) {
    messages.push({ role: "user", content: question });
    latest = await streamRequest(ctx, "/api/mirror/sse", {
      report_id: report.task_id,
      report_type: "report_id",
      mirror_type: stringFlag(ctx.args, "mirror-type") || "past",
      messages,
      fast: booleanFlag(ctx.args, "fast"),
    });
    messages.push({ role: "model", content: latest.content });
    if (!isInteractive(ctx.json)) break;
    question = await ask("继续对话（直接回车退出）");
  }
  if (ctx.json) output({ report_id: report.task_id, ...latest }, true);
}

function printInsightItems(items: JsonObject[]): void {
  if (!items.length) return output("暂无星河问心历史", false);
  for (const item of items) {
    console.log(`\n${item.created_at || ""} · ${item._id} · ${item.record_count} 条问答\n\n${item.answer || ""}`);
    for (const evidence of asArray<JsonObject>(item.evidence)) {
      console.log(`\n依据 #${evidence.no} ${evidence.date || ""}：${evidence.quote || ""}`);
    }
  }
}

async function commandInsight(ctx: CommandContext, action: string): Promise<void> {
  if (!["", "create", "list"].includes(action)) throw new Error("insight 支持 create 和 list，默认生成星河问心");
  const reportType = stringFlag(ctx.args, "report-type") || "report_id";
  if (!["report_id", "share_id"].includes(reportType)) throw new Error("--report-type 支持 report_id 和 share_id");
  let reportId = stringFlag(ctx.args, "report");
  if (!reportId) {
    if (reportType === "share_id") throw new Error("分享报告需要 --report <分享ID>");
    if (!isInteractive(ctx.json)) throw new Error("缺少 --report <报告ID>");
    reportId = (await selectReport(ctx)).task_id;
  }
  const source = { report_id: reportId, report_type: reportType };
  if (action === "list") {
    const body = await ctx.api.json<JsonObject>(query("/api/starriver/insight", source));
    if (body.success === false) throw new Error(String(body.error || "星河问心历史读取失败"));
    if (ctx.json) return output({ ...body, ...source }, true);
    const data = asObject(body.data);
    console.log(`解盘问答：${data.count} 条；开放门槛：${data.required} 条；每次生成：${data.cost} 通宝`);
    return printInsightItems(asArray<JsonObject>(data.items));
  }
  const result = await streamRequest(ctx, "/api/starriver/insight/sse", source, false);
  output(ctx.json ? { ...source, ...result } : result.content, ctx.json);
}

async function commandMeihua(ctx: CommandContext): Promise<void> {
  const question = await required(stringFlag(ctx.args, "question"), "所占何事", ctx.json);
  const method = stringFlag(ctx.args, "method") || "time";
  const body: JsonObject = {
    question,
    mode: stringFlag(ctx.args, "mode") || "standard",
    lang: "zh-CN",
    divination_method: method,
  };
  if (method === "number") {
    body.number1 = numberFlag(ctx.args, "number1") ?? Number(await required("", "第一个数字 1-999", ctx.json));
    body.number2 = numberFlag(ctx.args, "number2") ?? Number(await required("", "第二个数字 1-999", ctx.json));
  }
  const result = await streamRequest(ctx, "/api/ask/sse/v2", body);
  if (ctx.json) return output(result, true);
  if (!result.history_id || !isInteractive(false)) return;
  let followup = await ask("继续追问（直接回车退出）");
  while (followup) {
    await streamRequest(ctx, "/api/meihua/followup/sse", { history_id: result.history_id, question: followup, lang: "zh-CN" });
    followup = await ask("继续追问（直接回车退出）");
  }
}

async function commandLuogua(ctx: CommandContext): Promise<void> {
  const question = await required(stringFlag(ctx.args, "question"), "写下眼下最卡住的现实处境", ctx.json);
  const result = await streamRequest(ctx, "/api/gui-gua/sse", { question, save_history: true }, false);
  if (ctx.json) return output(result, true);
  if (result.result !== undefined) output(result.result, false);
  if (!result.history_id || !isInteractive(false)) return;
  let followup = await ask("继续追问（直接回车退出）");
  while (followup) {
    await streamRequest(ctx, "/api/gui-gua/followup/sse", { history_id: result.history_id, question: followup });
    followup = await ask("继续追问（直接回车退出）");
  }
}

const COMBINE_STATUS_LABELS: Record<string, string> = { generating: "生成中", failed: "生成失败" };

function combinePeopleLabel(item: JsonObject): string {
  if (item.common_name) return `合盘对比 · ${item.common_name} · ${item.comparison_name_1} vs ${item.comparison_name_2}`;
  return `${item.name_1 || "甲方"} × ${item.name_2 || "乙方"}`;
}

function combineSessionLine(item: JsonObject): string {
  const status = COMBINE_STATUS_LABELS[String(item.status || "")];
  return `${item.session_id}\t${item.created_at || ""}\t${status ? `[${status}] ` : ""}${combinePeopleLabel(item)}\t${item.combine_type || ""}`;
}

async function selectCombineSession(ctx: CommandContext, flagName: string, sourceSessionId = ""): Promise<string> {
  const id = stringFlag(ctx.args, flagName);
  if (id) return id;
  if (!isInteractive(ctx.json)) throw new Error(`缺少 --${flagName} <合盘会话ID>`);
  let cursor = "";
  while (true) {
    const path = sourceSessionId ? "/api/combine/comparison/candidates" : "/api/combine/sessions";
    const body = await ctx.api.json<JsonObject>(query(path, {
      source_session_id: sourceSessionId,
      session_kind: sourceSessionId ? "" : "standard",
      cursor,
    }));
    if (body.success === false) throw new Error(String(body.message || "合盘列表读取失败"));
    const page = asArray<JsonObject>(body.data);
    cursor = sourceSessionId
      ? String(body.next_cursor || "")
      : page.length === 20 ? String(page.at(-1)?._id || "") : "";
    // 生成中或失败的合盘不能作为对比来源
    const rows = page.filter((item) => !item.status || item.status === "completed");
    if (!rows.length && cursor) continue;
    const selected = await choose<JsonObject | null>(
      sourceSessionId ? "请选择要对比的另一份合盘" : "请选择来源合盘",
      cursor ? [...rows, null] : rows,
      (item) => item ? `${combinePeopleLabel(item)} · ${item.combine_type} · ${item.created_at || ""} · ${item.session_id}` : "加载更多",
    );
    if (selected) return String(selected.session_id);
  }
}

async function commandCombineCandidates(ctx: CommandContext): Promise<void> {
  const sourceSessionId = await selectCombineSession(ctx, "source-session");
  const body = await ctx.api.json<JsonObject>(query("/api/combine/comparison/candidates", {
    source_session_id: sourceSessionId, cursor: stringFlag(ctx.args, "cursor"),
  }));
  if (body.success === false) throw new Error(String(body.message || "合盘候选读取失败"));
  if (ctx.json) return output(body, true);
  const rows = asArray<JsonObject>(body.data);
  rows.forEach((item) => console.log(combineSessionLine(item)));
  if (!rows.length) console.log("本页没有可对比的合盘。");
  if (body.next_cursor) console.error(`继续查询：stariver combine candidates --source-session ${sourceSessionId} --cursor ${body.next_cursor}`);
}

async function commandCombineCompare(ctx: CommandContext): Promise<void> {
  const first = await selectCombineSession(ctx, "source-session");
  const second = await selectCombineSession(ctx, "source-session-2", first);
  if (first === second) throw new Error("合盘对比需要选择两份不同的合盘");
  const sources = { source_session_id_1: first, source_session_id_2: second };
  await streamCombine(ctx, "/api/combine/comparison/sse", {
    ...sources,
    session_id: stringFlag(ctx.args, "session") || crypto.randomUUID(),
  }, { session_kind: "comparison", ...sources });
}

const COMBINE_COST_INITIAL = 20;
const COMBINE_COST_FOLLOWUP = 10;
const isCombineReport = (report: ReportRow) =>
  !["tongpan", "guanxin"].includes(report.report_type || "") && report.sub_report_type !== "zhongzhou";
// 与网页一致：优先用档案最新的紫微本命，没有才用八字本命；双方的紫微盘与八字盘都由后端重新排出
const personCombineReportId = (person: ArchivePerson) =>
  person.latest_ziwei_main_task_id || person.latest_bazi_main_task_id || "";

type CombineParty = { task_id: string; name: string; person_id?: string };

async function selectCombineParty(ctx: CommandContext, slot: 1 | 2, archives: () => Promise<ArchivePerson[]>): Promise<CombineParty> {
  const personFlag = slot === 1 ? "person" : "person-2";
  const reportFlag = slot === 1 ? "report" : "report-2";
  const personId = stringFlag(ctx.args, personFlag);
  if (!personId && stringFlag(ctx.args, reportFlag)) {
    return { task_id: (await selectReport(ctx, reportFlag, true, isCombineReport)).task_id, name: "" };
  }
  let person: ArchivePerson | undefined;
  if (personId) {
    person = (await archives()).find((item) => item.person_id === personId);
    if (!person) throw new Error(`找不到档案：${personId}`);
  } else {
    if (!isInteractive(ctx.json)) throw new Error(`缺少 --${personFlag} <档案ID>`);
    person = await choose(
      `请选择第${slot === 1 ? "一" : "二"}位命主的档案`,
      (await archives()).filter(personCombineReportId),
      (item) => `${item.name} · ${item.birthday} · 时辰${item.shichen} · ${item.sex} · ${item.person_id}`,
    );
  }
  const taskId = personCombineReportId(person);
  if (!taskId) throw new Error(`档案「${person.name}」还没有已完成的紫微或八字本命报告，请先生成后再合盘`);
  return { task_id: taskId, name: person.name, person_id: person.person_id };
}

async function confirmCombine(ctx: CommandContext, notices: string[]): Promise<void> {
  if (!ctx.json) for (const notice of notices) console.error(notice);
  if (!isInteractive(ctx.json)) return;
  console.error(`双星映辉合盘首轮报告消耗 ${COMBINE_COST_INITIAL} 通宝，之后每次追问 ${COMBINE_COST_FOLLOWUP} 通宝，生成约需 3–5 分钟。`);
  const answer = await ask("确认生成合盘？[y/N]");
  if (!["y", "yes", "是", "确认"].includes(answer.toLowerCase())) throw new Error("已取消合盘生成");
}

// 生成前检查：同一人的两份报告直接拒绝；缺八字报告的一方需要用户知情后才继续
async function checkCombinePremise(ctx: CommandContext, ids: JsonObject, names: [string, string]): Promise<string[]> {
  let check: JsonObject;
  try {
    check = await ctx.api.post<JsonObject>("/api/combine/bazi_check", ids);
  } catch {
    return []; // 与网页一致，检查失败不拦截合盘
  }
  if (check.same_person) {
    throw new Error("两份报告的出生日期、时辰和性别完全相同，看起来是同一个人，无法做双人合盘。请选择两位不同的命主；想对照同一个人的紫微与八字，请使用同盘互参（stariver tongpan）。");
  }
  return asArray<JsonObject>(check.data)
    .filter((item) => item.has_bazi === false)
    .map((item) => {
      const name = names[Number(item.slot) === 2 ? 1 : 0];
      return `${name}还没有八字报告：合盘会照常分析双方的紫微盘与八字干支关系，但不会判断${name}的八字旺衰与喜用。先为${name}生成八字本命报告，合盘会更完整。`;
    });
}

async function commandCombine(ctx: CommandContext, action: string): Promise<void> {
  if (action === "candidates") return await commandCombineCandidates(ctx);
  if (action === "compare") return await commandCombineCompare(ctx);
  if (action) throw new Error("combine 支持 candidates 和 compare；生成普通合盘时无需子命令");
  let archiveCache: Promise<ArchivePerson[]> | undefined;
  const archives = () => archiveCache ??= listArchives(ctx.api);
  const first = await selectCombineParty(ctx, 1, archives);
  const second = await selectCombineParty(ctx, 2, archives);
  if (first.person_id && first.person_id === second.person_id) throw new Error("合盘需要选择两位不同的命主档案");
  if (first.task_id === second.task_id) throw new Error("合盘需要选择两份不同的报告");
  const combineType = stringFlag(ctx.args, "combine-type") || "love";
  if (!["love", "business", "relationship"].includes(combineType)) throw new Error("--combine-type 支持 love、business 和 relationship");
  const name1 = stringFlag(ctx.args, "name-1") || first.name || "甲方";
  const name2 = stringFlag(ctx.args, "name-2") || second.name || "乙方";
  const ids = { report_id_1: first.task_id, report_id_1_type: "report_id", report_id_2: second.task_id, report_id_2_type: "report_id" };
  const baziNotices = await checkCombinePremise(ctx, ids, [name1, name2]);
  if (baziNotices.length && !isInteractive(ctx.json) && !booleanFlag(ctx.args, "allow-missing-bazi")) {
    throw new Error(`${baziNotices.join("")}请取得用户确认后加 --allow-missing-bazi 再执行，或先生成八字本命报告。`);
  }
  await confirmCombine(ctx, baziNotices);
  const sessionId = stringFlag(ctx.args, "session") || crypto.randomUUID();
  const baseBody: JsonObject = {
    ...ids,
    combine_type: combineType,
    relationship: combineType === "relationship" ? stringFlag(ctx.args, "relationship") : "",
    session_id: sessionId,
    name_1: name1,
    name_2: name2,
  };
  await streamCombine(ctx, "/api/combine/sse", baseBody, {
    report_id_1: first.task_id,
    report_id_2: second.task_id,
    ...(first.person_id ? { person_id_1: first.person_id } : {}),
    ...(second.person_id ? { person_id_2: second.person_id } : {}),
  }, baziNotices);
}

async function readCombineHistory(ctx: CommandContext, sessionId: string): Promise<JsonObject[]> {
  return asArray<JsonObject>((await ctx.api.json<JsonObject>(query("/api/combine/history", { session_id: sessionId }))).data);
}

// 合盘在后台生成并保存，失败原因也会作为正文推送；结束后读回保存状态，避免把报错当成报告
async function verifyCombineSaved(
  ctx: CommandContext, sessionId: string, content: string, previousCount: number,
): Promise<{ count: number; status: string; warning?: string }> {
  let records: JsonObject[];
  try {
    records = await readCombineHistory(ctx, sessionId);
  } catch {
    return { count: previousCount + 1, status: "unknown", warning: `无法确认合盘保存状态，请运行 stariver history combine show --session ${sessionId} --json 查看。` };
  }
  const reason = content.trim();
  if (previousCount === 0) {
    const initial = records.find((item) => item.is_initial);
    if (!initial) return { count: records.length, status: "unknown", warning: "合盘内容未保存，请稍后查看合盘历史。" };
    const status = String(initial.status || "completed");
    if (status === "failed") throw new Error(`合盘报告生成失败，没有扣除通宝：${String(initial.error || reason || "请重新生成合盘。")}`);
    if (status === "generating") {
      return { count: records.length, status, warning: `合盘报告仍在后台生成，请稍后运行 stariver history combine show --session ${sessionId} --json 查看，不要重新生成。` };
    }
    return { count: records.length, status };
  }
  if (records.length <= previousCount) throw new Error(`追问失败，没有扣除通宝：${reason || "请稍后重试。"}`);
  return { count: records.length, status: "completed" };
}

async function streamCombine(
  ctx: CommandContext, path: string, baseBody: JsonObject, metadata: JsonObject, notices: string[] = [],
): Promise<void> {
  const sessionId = String(baseBody.session_id);
  const comparison = metadata.session_kind === "comparison";
  const label = comparison ? "合盘对比" : "合盘";
  const messages: JsonObject[] = [];
  let savedCount = 0;
  if (!ctx.json) console.error(`${label}会话 ID：${sessionId}`);
  while (true) {
    let result: StreamResult;
    try {
      result = await streamRequest(ctx, path, { ...baseBody, messages });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const hint = comparison
        ? `可运行 stariver history combine show --session ${sessionId} --json 恢复已保存内容`
        : `合盘会在后台继续生成，请稍后运行 stariver history combine show --session ${sessionId} --json 查看，不要重新生成以免重复扣费`;
      throw new Error(`${message}；${label}会话 ID：${sessionId}，${hint}`);
    }
    let status: string | undefined;
    const warnings = [...(messages.length ? [] : notices), ...(result.warnings || [])];
    if (!comparison) {
      const saved = await verifyCombineSaved(ctx, sessionId, result.content, savedCount);
      savedCount = saved.count;
      status = saved.status;
      if (saved.warning) {
        warnings.push(saved.warning);
        if (!ctx.json) console.error(saved.warning);
      }
    }
    if (ctx.json) {
      return output({ ...metadata, session_id: sessionId, ...result, ...(status ? { status } : {}), warnings: warnings.length ? warnings : undefined }, true);
    }
    if (!isInteractive(false) || (status && status !== "completed")) return;
    messages.push({ role: "model", content: result.content });
    const followup = await ask(comparison ? "继续追问（直接回车退出）" : `继续追问（每次 ${COMBINE_COST_FOLLOWUP} 通宝，直接回车退出）`);
    if (!followup) return;
    messages.push({ role: "user", content: followup });
  }
}

async function commandDailySign(ctx: CommandContext): Promise<void> {
  const report = await selectReport(
    ctx,
    "report",
    true,
    (row) => row.report_type === "ziwei" && row.sub_report_type === "main",
  );
  const taskId = crypto.randomUUID();
  const created = await ctx.api.post<JsonObject>("/api/daily/sign", { report_id: report.task_id, task_id: taskId });
  if (created.success === false) throw new Error(String(created.message || "星河日签生成失败"));
  if (created.result) return output({ ...created, task_id: taskId, report_id: report.task_id }, ctx.json);
  if (booleanFlag(ctx.args, "no-wait")) {
    return output({ ...created, task_id: taskId, report_id: report.task_id }, ctx.json);
  }

  console.error(`日签任务已创建：${taskId}，正在生成…`);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await delay(3_000);
    const result = await ctx.api.json<JsonObject>(query("/api/daily/sign", { task_id: taskId }));
    if (result.success && result.result) {
      return output({ ...result, task_id: taskId, report_id: report.task_id }, ctx.json);
    }
  }
  throw new Error("星河日签生成超时，请稍后重试");
}

async function commandUpdate(ctx: CommandContext): Promise<void> {
  const status = await checkForUpdate();
  if (!status.update_available) {
    return output(ctx.json ? status : `当前已是最新版本：${status.current_version}`, ctx.json);
  }
  if (booleanFlag(ctx.args, "check")) {
    return output(ctx.json ? status : `发现新版本 ${status.latest_version}，运行 stariver update 即可更新。`, ctx.json);
  }
  const updateTarget = status.cli_update_available
    ? `CLI ${status.current_version} → ${status.latest_version} 与 skill`
    : `skill ${status.latest_version}`;
  console.error(`发现可用更新：${updateTarget}，正在安装…`);
  const installed = await installUpdate(status, ctx.json);
  const result = {
    ...status,
    success: true,
    updated: !installed.deferred,
    update_started: installed.deferred,
    message: installed.deferred ? "更新将在当前进程退出后完成，请稍后重新打开终端" : "CLI 与 skill 已更新完成",
  };
  output(ctx.json ? result : result.message, ctx.json);
}

async function commandAuth(ctx: CommandContext, action: string): Promise<void> {
  if (action === "logout") {
    clearConfig();
    return output({ success: true, message: "CLI 登录凭据已删除" }, ctx.json);
  }
  if (action === "set-token") {
    const token = await required(stringFlag(ctx.args, "token") || process.env.STARIVER_TOKEN || "", "渡星河 token", ctx.json);
    const testApi = new StariverApi(ctx.api.baseUrl, token);
    const user = await testApi.json<JsonObject>("/api/user");
    saveConfig({ ...loadConfig(), token, apiUrl: ctx.api.baseUrl });
    return output({ success: true, config_path: configPath(), user }, ctx.json);
  }
  if (action === "status") {
    const user = await ctx.api.json<JsonObject>("/api/user");
    return output({ authenticated: true, config_path: configPath(), user }, ctx.json);
  }
  throw new Error("auth 支持 status、set-token、logout");
}

export async function runCommand(ctx: CommandContext): Promise<void> {
  const [positionalCommand = "help", action = "", subAction = ""] = ctx.args.positionals;
  const command = booleanFlag(ctx.args, "version") ? "version" : positionalCommand;
  if (command === "help" || command === "--help") return output(HELP, false);
  if (command === "version") return output(`stariver ${VERSION}`, false);
  if (command === "update") return await commandUpdate(ctx);
  if (command === "auth") return await commandAuth(ctx, action);
  if (command === "archives" && action === "list") {
    const persons = await listArchives(ctx.api);
    if (ctx.json) return output({ persons }, true);
    persons.forEach((person) => console.log(`${person.person_id}\t${person.name}\t${person.birthday}\t${person.shichen}\t${person.sex}\t${person.report_count || 0}份报告`));
    return;
  }
  if (command === "archives" && action === "reports") return await commandArchiveReports(ctx);
  if (command === "reports") return await commandReports(ctx, action || "list");
  if (command === "history") return await commandHistory(ctx, action, subAction);
  if (command === "ziwei") {
    const map: Record<string, string> = { natal: "main", zhongzhou: "zhongzhou", daxian: "daxian", liunian: "liunian", liuyue: "liuyue", feixing: "feixing" };
    if (!map[action]) throw new Error("ziwei 支持 natal、zhongzhou、daxian、liunian、liuyue、feixing");
    return await createReport(ctx, "ziwei", map[action]);
  }
  if (command === "bazi") {
    const map: Record<string, string> = { natal: "main", dayun: "dayun", liunian: "liunian" };
    if (!map[action]) throw new Error("bazi 支持 natal、dayun、liunian");
    return await createReport(ctx, "bazi", map[action]);
  }
  if (command === "guanxin") {
    if (action) throw new Error("guanxin 无需子命令，请直接提供出生信息或 --person <档案ID>");
    return await createReport(ctx, "guanxin", "main");
  }
  if (command === "tongpan") return await commandTongpan(ctx);
  if (command === "explain") return await commandExplain(ctx);
  if (command === "combine") return await commandCombine(ctx, action);
  if (command === "meihua") return await commandMeihua(ctx);
  if (command === "luogua") return await commandLuogua(ctx);
  if (command === "mirror") return await commandMirror(ctx);
  if (command === "insight") return await commandInsight(ctx, action);
  if (command === "daily-sign") return await commandDailySign(ctx);
  throw new Error(`未知命令：${command}\n\n${HELP}`);
}

export const HELP = `渡星河 CLI

用法：stariver <命令> [子命令] [参数]

  ziwei natal|zhongzhou|daxian|liunian|liuyue|feixing  紫微报告
  bazi natal|dayun|liunian                   八字报告
  guanxin                                    星河观心报告，40 通宝，仅简体中文
  tongpan                                    同盘互参
  explain                                    星河解盘
  combine --person <档案ID> --person-2 <档案ID>  双星映辉合盘，首轮 20 通宝，追问每次 10 通宝
  combine candidates|compare                 查询合盘对比候选或生成对比报告
  meihua                                     梅花易数
  luogua                                     星河落卦
  mirror                                     镜中人
  insight [create|list]                      生成星河问心或查询门槛与历史
  daily-sign                                 星河日签
  update                                     更新 CLI 与 skill
  archives list                              列出档案
  archives reports --person <档案ID>        查询该档案的报告与问心历史
  reports list|status|wait|show              管理报告
  history explain|combine list|show          读取解盘与合盘历史
  auth status|set-token|logout               管理登录凭据

中州派报告：
  ziwei zhongzhou                            中州派·天地人三盘，40 通宝，仅简体中文
  提供出生信息即可，基准年由服务端确定，无需 --year 或 --month。

星河问心：
  insight --report <报告ID>                  汇总同生辰解盘问答，当前需 20 条、2 通宝
  insight list --report <报告ID>             查询当前门槛、费用及最近 20 份结果与依据
  --report-type share_id                    使用 --report 指定分享ID，默认 report_id

通用参数：
  --person <档案ID>                          从档案读取出生信息，或按档案查询报告
  --birthday YYYY-MM-DD --sex 男|女          直接输入出生信息
  --shichen 0-12                             使用真太阳时时辰
  --time HH:MM --city 城市                   使用城市钟表时间
  --list                                     动态列出大限或大运候选，不创建报告
  --ages 起始虚岁,结束虚岁                   选择 --list 返回的紫微大限
  --dayun 起始年,结束年                      选择 --list 返回的八字大运
  --person-2 <档案ID>                        合盘的第二位命主档案
  --combine-type love|business|relationship  合盘类型，默认 love
  --allow-missing-bazi                       已确认在一方或双方缺八字报告时继续合盘
  --source-session <合盘会话ID>              合盘对比的第一份来源
  --source-session-2 <合盘会话ID>            合盘对比的第二份来源
  --session <会话ID>                          指定生成会话或读取历史
  --session-kind all|standard|comparison     筛选合盘历史，默认 all
  --cursor <游标>                            查询下一页历史或对比候选
  --json                                     JSON 输出且不进行交互询问
  --no-wait                                  创建长任务后立即返回
  --allow-approximate-time                   已确认观心报告使用时辰估算出生时间

示例：
  stariver archives list
  stariver archives reports --person <id> --json
  stariver reports list --person <id> --json
  stariver ziwei zhongzhou --person <id> --no-wait --json
  stariver guanxin --person <id> --no-wait --json
  stariver ziwei daxian --person <id> --list --json
  stariver bazi dayun --person <id> --list --json
  stariver ziwei liuyue --person <id> --year 2026 --month 8
  stariver explain --report <id> --question "今年适合换工作吗？"
  stariver insight list --report <id> --json
  stariver insight --report <id> --json
  stariver history explain show --session <id> --json
  stariver combine --person <id1> --person-2 <id2> --combine-type love --json
  stariver history combine show --session <id> --json
  stariver history combine list --session-kind standard --json
  stariver combine candidates --source-session <id1> --json
  stariver combine compare --source-session <id1> --source-session-2 <id2> --json
`;
