import { afterAll, describe, expect, test } from "bun:test";

let createBody: Record<string, unknown> = {};
let dailySignBody: Record<string, unknown> = {};
let combineStreamAttempts = 0;
let combineBody: Record<string, unknown> = {};
let baziCheckBody: Record<string, unknown> = {};
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/archive/person/list") {
      return Response.json({ success: true, data: { persons: [
        { person_id: "p1", name: "甲", birthday: "1990-01-01", shichen: 3, sex: "男", latest_ziwei_main_task_id: "z1", latest_bazi_main_task_id: "b1" },
        { person_id: "p2", name: "乙", birthday: "1992-05-06", shichen: 6, sex: "女", latest_ziwei_main_task_id: null, latest_bazi_main_task_id: "b2" },
        { person_id: "p3", name: "丙", birthday: "1995-03-04", shichen: 1, sex: "男", latest_ziwei_main_task_id: null, latest_bazi_main_task_id: null },
      ] } });
    }
    if (url.pathname === "/api/report/query") {
      return Response.json({
        success: true,
        data: [{
          task_id: "z1",
          report_type: "ziwei",
          sub_report_type: "main",
          status: "completed",
          birthday: "1990-01-01",
          result: "这段报告正文不应出现在列表中",
        }, {
          task_id: "g1",
          report_type: "guanxin",
          sub_report_type: "main",
          status: "completed",
          birthday: "1990-01-01",
        }],
      });
    }
    if (url.pathname === "/api/chat/history") {
      const sessionId = url.searchParams.get("session_id") || "explain-session";
      return Response.json({
        success: true,
        data: [{ _id: "h1", session_id: sessionId, report_id: "z1", question: "今年如何？", answer: "稳步推进。", created_at: "2026-08-20T08:00:00Z" }],
        total: 1,
      });
    }
    if (url.pathname === "/api/combine/sessions") {
      return Response.json({
        success: true,
        data: [{ _id: "c1", session_id: "combine-session", name_1: "甲", name_2: "乙", combine_type: "love", created_at: "2026-08-20T08:00:00Z" }],
        total: 1,
      });
    }
    if (url.pathname === "/api/combine/history") {
      const sessionId = url.searchParams.get("session_id");
      if (sessionId === "failed-session") {
        return Response.json({
          success: true,
          data: [{ _id: "c2", session_id: sessionId, question: "甲与乙的姻缘合盘", answer: "", is_initial: true, status: "failed", error: "排盘服务暂时不可用，本次没有扣除通宝，请稍后重新生成合盘。" }],
        });
      }
      return Response.json({
        success: true,
        data: [{ _id: "c1", session_id: sessionId, question: "甲与乙的姻缘合盘", answer: "相处重在沟通。", is_initial: true, status: "completed", created_at: "2026-08-20T08:00:00Z" }],
      });
    }
    if (url.pathname === "/api/combine/bazi_check") {
      baziCheckBody = await request.json() as Record<string, unknown>;
      return Response.json({
        success: true,
        data: [{ slot: 1, has_bazi: true }, { slot: 2, has_bazi: baziCheckBody.report_id_2 !== "z2-nobazi" }],
        same_person: baziCheckBody.report_id_2 === "z2-same",
      });
    }
    if (url.pathname === "/api/combine/sse") {
      combineBody = await request.json() as Record<string, unknown>;
      if (combineBody.session_id !== "retry-session") {
        const chunk = combineBody.session_id === "failed-session" ? "排盘服务暂时不可用，本次没有扣除通宝，请稍后重新生成合盘。" : "合盘报告";
        return new Response(`id: 1\ndata: ${JSON.stringify({ meta: { key_palaces: ["夫妻"] } })}\n\nid: 2\ndata: ${JSON.stringify({ chunk })}\n\nid: 3\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      combineStreamAttempts += 1;
      if (combineStreamAttempts <= 6) {
        return new Response(`id: ${combineStreamAttempts}\ndata: {"chunk":"${combineStreamAttempts}"}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("id: 7\ndata: {\"chunk\":\"完成\"}\n\nid: 8\ndata: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    if (url.pathname === "/api/daxian_age_list") {
      return Response.json({
        success: true,
        data: [{ palaceName: "命宫", ageRange: [4, 13], startYear: 1993, endYear: 2002 }],
      });
    }
    if (url.pathname === "/api/dayun_year_list") {
      return Response.json({
        success: true,
        dayun_info_list: [{ year_start: 1998, year_end: 2007, ganzhi: "甲子" }],
      });
    }
    if (url.pathname === "/api/tongpan/tasks") {
      return Response.json({ success: true, data: [{ task_id: "tp1", report_type: "tongpan", status: "running" }] });
    }
    if (url.pathname === "/api/ziwei/create") {
      createBody = await request.json() as Record<string, unknown>;
      return Response.json({ success: true, task_id: createBody.task_id });
    }
    if (url.pathname === "/api/gui-gua/sse") {
      return new Response("id: 1\ndata: {\"chunk\":\"{\\\"answer\\\":\\\"ok\\\"}\"}\n\nevent: result\nid: 2\ndata: {\"result\":{\"answer\":\"ok\"}}\n\nid: 2\ndata: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    if (url.pathname === "/api/daily/sign" && request.method === "POST") {
      dailySignBody = await request.json() as Record<string, unknown>;
      return Response.json({
        success: true,
        result: { main_star: "紫微", keyword: "稳", score: 88, dos: ["规划"], donts: ["急进"], advice: "稳步前行" },
        today_lunar: { year: "丙午", month: "七月", day: "初一", shichen: "午时" },
      });
    }
    if (url.pathname === "/releases/latest") {
      return Response.json({ tag_name: "v0.2.12", assets: [] });
    }
    return new Response("not found", { status: 404 });
  },
});

afterAll(() => server.stop(true));

async function cli(...args: string[]) {
  const child = Bun.spawn([process.execPath, "src/index.ts", ...args], {
    cwd: import.meta.dir.replace(/\/tests$/, ""),
    env: {
      ...Bun.env,
      STARIVER_TOKEN: "test-token",
      STARIVER_API_URL: `http://127.0.0.1:${server.port}`,
      STARIVER_RELEASE_API_URL: `http://127.0.0.1:${server.port}/releases/latest`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exitCode };
}

describe("CLI 请求映射", () => {
  test("列出档案返回稳定 JSON", async () => {
    const result = await cli("archives", "list", "--json");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).persons[0].person_id).toBe("p1");
  });

  test("报告列表只返回元数据", async () => {
    const result = await cli("reports", "list", "--json");
    expect(result.exitCode).toBe(0);
    const reports = JSON.parse(result.stdout).reports;
    expect(reports[0]).toMatchObject({ report_id: "z1", report_type: "ziwei", status: "completed" });
    expect(result.stdout).not.toContain("报告正文");
  });

  test("紫微流月参数映射到现有创建接口", async () => {
    const result = await cli("ziwei", "liuyue", "--birthday", "1990-01-01", "--sex", "男", "--shichen", "3", "--year", "2026", "--month", "8", "--no-wait", "--json");
    expect(result.exitCode).toBe(0);
    expect(createBody.report_type).toBe("ziwei");
    expect(createBody.sub_report_type).toBe("liuyue");
    expect(createBody.target_liunian).toBe(2026);
    expect(createBody.target_liuyue).toBe(8);
  });

  test("紫微大限只接受根据出生信息生成的区间", async () => {
    const listed = await cli("ziwei", "daxian", "--birthday", "1990-01-01", "--sex", "男", "--shichen", "3", "--list", "--json");
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout).daxian_age_list[0].ageRange).toEqual([4, 13]);

    const rejected = await cli("ziwei", "daxian", "--birthday", "1990-01-01", "--sex", "男", "--shichen", "3", "--ages", "1,10", "--no-wait", "--json");
    expect(rejected.exitCode).toBe(2);
    expect(JSON.parse(rejected.stdout).error).toContain("4,13");
  });

  test("八字大运只使用动态候选中的区间", async () => {
    const result = await cli("bazi", "dayun", "--birthday", "1990-01-01", "--sex", "男", "--shichen", "3", "--dayun", "1998,2007", "--no-wait", "--json");
    expect(result.exitCode).toBe(0);
    expect(createBody.target_dayun_info).toEqual({ year_start: 1998, year_end: 2007, ganzhi: "" });
  });

  test("参数错误在 JSON 模式下返回稳定错误", async () => {
    const result = await cli("explain", "--report", "--json");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error).toContain("--report 缺少值");
    expect(result.stderr).not.toContain("Bun v");
  });

  test("查询同盘任务状态", async () => {
    const result = await cli("reports", "status", "tp1", "--type", "tongpan", "--json");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ task_id: "tp1", status: "running" });
  });

  test("落卦非 JSON 模式只输出一次最终结果", async () => {
    const result = await cli("luogua", "--question", "test");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ answer: "ok" });
  });

  test("生成星河日签", async () => {
    const result = await cli("daily-sign", "--report", "z1", "--json");
    expect(result.exitCode).toBe(0);
    expect(dailySignBody.report_id).toBe("z1");
    expect(typeof dailySignBody.task_id).toBe("string");
    expect(JSON.parse(result.stdout).result.keyword).toBe("稳");
  });

  test("读取解盘与合盘历史", async () => {
    const explain = await cli("history", "explain", "show", "--session", "explain-session", "--json");
    expect(explain.exitCode).toBe(0);
    expect(JSON.parse(explain.stdout).data[0]).toMatchObject({ session_id: "explain-session", answer: "稳步推进。" });

    const combine = await cli("history", "combine", "show", "--session", "combine-session", "--json");
    expect(combine.exitCode).toBe(0);
    expect(JSON.parse(combine.stdout).data[0]).toMatchObject({ session_id: "combine-session", answer: "相处重在沟通。" });
  });

  test("合盘流式连接连续中断后继续续传", async () => {
    combineStreamAttempts = 0;
    const result = await cli(
      "combine", "--report", "z1", "--report-2", "z2", "--session", "retry-session", "--json",
    );
    expect(result.exitCode).toBe(0);
    expect(combineStreamAttempts).toBe(7);
    expect(JSON.parse(result.stdout)).toMatchObject({ content: "123456完成", status: "completed" });
  }, 10_000);

  test("合盘按档案选人，紫微本命优先，没有时用八字本命", async () => {
    const result = await cli("combine", "--person", "p1", "--person-2", "p2", "--session", "person-session", "--json");
    expect(result.exitCode).toBe(0);
    expect(combineBody).toMatchObject({ report_id_1: "z1", report_id_2: "b2", name_1: "甲", name_2: "乙", combine_type: "love", messages: [] });
    expect(JSON.parse(result.stdout)).toMatchObject({ person_id_1: "p1", person_id_2: "p2", content: "合盘报告", status: "completed" });
  });

  test("合盘拒绝没有本命报告的档案、同一档案与观心报告", async () => {
    const noReport = await cli("combine", "--person", "p1", "--person-2", "p3", "--json");
    expect(noReport.exitCode).toBe(2);
    expect(JSON.parse(noReport.stdout).error).toContain("丙");

    const samePerson = await cli("combine", "--person", "p1", "--person-2", "p1", "--json");
    expect(samePerson.exitCode).toBe(2);

    const guanxin = await cli("combine", "--report", "g1", "--person-2", "p2", "--json");
    expect(guanxin.exitCode).toBe(2);
    expect(JSON.parse(guanxin.stdout).error).toContain("不适用");
  });

  test("合盘生成前检查同一人与缺少八字报告", async () => {
    const same = await cli("combine", "--person", "p1", "--report-2", "z2-same", "--json");
    expect(same.exitCode).toBe(2);
    expect(JSON.parse(same.stdout).error).toContain("同盘互参");

    combineBody = {};
    const missing = await cli("combine", "--person", "p1", "--report-2", "z2-nobazi", "--name-2", "丁", "--json");
    expect(missing.exitCode).toBe(2);
    expect(JSON.parse(missing.stdout).error).toContain("--allow-missing-bazi");
    expect(combineBody).toEqual({});

    const allowed = await cli("combine", "--person", "p1", "--report-2", "z2-nobazi", "--name-2", "丁", "--allow-missing-bazi", "--json");
    expect(allowed.exitCode).toBe(0);
    expect(JSON.parse(allowed.stdout).warnings[0]).toContain("丁还没有八字报告");
  });

  test("合盘生成失败时返回失败原因而不是报告内容", async () => {
    const result = await cli("combine", "--person", "p1", "--person-2", "p2", "--session", "failed-session", "--json");
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error).toContain("排盘服务暂时不可用");
  });

  test("检查 CLI 与 skill 更新", async () => {
    const result = await cli("update", "--check", "--json");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ current_version: "0.2.12", latest_version: "0.2.12", release_tag: "v0.2.12" });
  });
});
