// @external-acceptance-file
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "rebrowser-puppeteer-core";
import type { BackendApp } from "../src/server";
import { operatorCredentialKey } from "../src/operator-credential-delegation";
import { businessResourceSignal } from "../src/business-resource-grants";
import { loginSpec } from "../src/browser-authorization";
import type { Bootstrap } from "../../frontend/src/types";
import { chromeFramePoint, fitChromeFrame } from "../../frontend/src/components/chrome-projection";
import { basicConstitutionText } from "../src/constitution-text";
import { defaultPlatformSettings, type PlatformContainerRuntime, type PlatformLocale } from "../src/platform-settings";
import { localeNames, locales } from "../../shared/locales";

// Resolve the same React instance as the Web app, outside the backend's non-JSX TypeScript project.
const { createRequire } = await import("node:module" as string);
const fromWeb = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { createElement } = fromWeb("react");
const { renderToStaticMarkup } = fromWeb("react-dom/server");
const { SettingsPage } = fromWeb("./src/components/SettingsPage.tsx");
const { BrowserPreferences } = fromWeb("./src/components/BrowserWorkbench.tsx");
const { LocaleContext } = fromWeb("./src/locale.ts");
const { t } = fromWeb("./src/i18n.ts");
const { tr } = fromWeb("./src/translations.ts");

test("production canvas shows the bound Machine and contract without changing released edges or mixing versions", () => {
  const { ProductionCard, ProductionDetails, RunDesign, stationHistory, productionCanvas } = fromWeb("./src/components/ProductionGraph.tsx");
  const design = { rationale: "选择规则引擎", failurePolicy: "遇到验证时停止", validation: "回放样本", changeNote: "修正交付" };
  const stage = { id: "collect", operatorId: "op", operatorName: "采集员", operatorStatus: "ready", machineId: "producer", ready: true,
    purpose: "采集主题", design, skills: [{ name: "dedup", version: "v1" }], resources: [{ name: "login", kind: "browser_account" }],
    inactiveSkills: [{ name: "candidate", version: "v2", createdAt: "2026-12-18T12:00:00Z" }],
    inputs: [{ id: "topic", label: "主题", required: true }],
    outputs: [{ id: "dataset", label: "数据集", kind: "table", phaseKey: "capture", required: true, acceptance: [{ criteria: "count >= 1" }] }] };
  const view = { revisionId: "v2", stations: [stage, { ...stage, id: "check", operatorId: "check" }],
    machines: [{ id: "producer", name: "采集器", status: "ready", tools: ["collect"], resources: [] },
      { id: "helper", name: "辅助工具", status: "ready", tools: [], resources: [] }] };
  const graph = { id: "system", scope: "workarea", metadata: { productionView: view },
    nodes: [{ id: "op", type: "operator" }, { id: "check", type: "operator" }], edges: [{ source: "op", target: "check", kind: "material" }] };
  const canvas = productionCanvas(graph);
  expect(graph.nodes).toHaveLength(2);
  expect(graph.edges[0].source).toBe("op");
  expect(canvas.nodes).toHaveLength(4);
  expect(canvas.nodes[1].id).not.toBe(canvas.nodes[3].id);
  expect(canvas.nodes[1].position.x).toBeLessThan(canvas.nodes[2].position.x);
  expect(canvas.edges[2]).toMatchObject({ source: canvas.nodes[1].id, target: "check", kind: "material" });
  const stacked = productionCanvas(graph, true);
  expect(stacked.nodes[1].position.x).toBe(stacked.nodes[0].position.x);
  expect(stacked.nodes[1].position.y).toBeGreaterThan(stacked.nodes[0].position.y);
  expect(stacked.nodes[1].position.y).toBeLessThan(stacked.nodes[2].position.y);
  expect(stacked.edges).toEqual(canvas.edges);
  const html = canvas.nodes.slice(0, 2).map((node: unknown) => renderToStaticMarkup(createElement(ProductionCard, { node, tone: "good" }))).join("");
  for (const label of ["采集员", "Operator", "主 Machine", "采集器"]) expect(html).toContain(label);
  for (const label of ["输入", "输出", "数据集", "技能", "资源", "验收", "辅助工具", "历史发布版本"]) expect(html).not.toContain(label);
  for (const node of canvas.nodes.slice(0, 2)) {
    const detail = renderToStaticMarkup(createElement(ProductionDetails, { graph, view, node, locale: "zh-CN" }));
    for (const label of ["采集主题", "辅助工具", "输入", "主题 · 必填", "数据集", "输出与验收", "login", "dedup", "必交", "count &gt;= 1",
      "生效技能", "其他技能版本 · 未生效", "candidate", "Operator 资源", "历史发布版本", ...Object.values(design)]) expect(detail).toContain(label);
  }
  const past = { unitId: "collect", primaryMachineId: "old", purpose: "旧版职责" };
  const published = { id: "before", publishedAt: "2026-02-01", graph: { productionArchitecture: { units: [past] } } };
  expect(stationHistory({ activeReleaseId: "now", items: [published, { ...published, id: "now" },
    { ...published, id: "draft", publishedAt: undefined }] }, "collect")).toEqual([{ ...past, id: "before", publishedAt: "2026-02-01" }]);
  const run = renderToStaticMarkup(createElement(RunDesign, { summary: { ...past, inputs: [], outputs: [], revisionId: "v1" } }));
  expect(run).toContain("旧版职责");
  expect(run).not.toContain("修正交付");
  expect(productionCanvas({ ...graph, metadata: {} }).nodes).toBe(graph.nodes);
});

test("work log orders visible Operator speech and separates calls by attempt and session", () => {
  const { groupCalls } = fromWeb("./src/components/RunWorkLog.tsx");
  const message = { unitRunId: "u", sessionId: "s", type: "message", attempt: 2, status: "completed", phase: "finished" };
  const tool = { ...message, type: "tool", callId: "call" };
  const calls = groupCalls([{ ...message, id: "6", output: "付" }, { ...message, id: "5", output: "交" },
    { ...tool, id: "4", output: "done" }, { ...tool, id: "3", phase: "started", input: "run" },
    { ...message, id: "2", output: "检查" }, { ...tool, id: "1", attempt: 1, phase: "started" },
    { ...tool, id: "0", attempt: 1, sessionId: "another", phase: "started" }]);
  expect(calls).toHaveLength(5);
  expect(calls[0].last.output).toBe("交付");
  expect(calls[1].first.input).toBe("run");
  expect(calls[1].last.output).toBe("done");
  expect(calls[2].last.output).toBe("检查");
});

test("workbench fits the full Chrome frame without stretching or resizing its backing pixels", () => {
  const canvas = { width: 1600, height: 900, style: {} } as HTMLCanvasElement;
  for (const [width, height, expectedWidth, expectedHeight] of [
    [2000, 720, 1280, 720], [720, 1280, 720, 405], [1920, 1080, 1920, 1080],
    [373, 500, 373, 209.8125], [1979, 480, 480 * 16 / 9, 480],
  ]) {
    fitChromeFrame(canvas, width, height);
    expect(parseFloat(canvas.style.width)).toBeCloseTo(expectedWidth, 6);
    expect(parseFloat(canvas.style.height)).toBeCloseTo(expectedHeight, 6);
    expect([canvas.width, canvas.height]).toEqual([1600, 900]);
  }
  canvas.width = 900;
  canvas.height = 1600;
  fitChromeFrame(canvas, 2000, 720);
  expect(canvas.style).toEqual({ width: "405px", height: "720px" });
});

test("workbench pointer coordinates follow the fitted frame and captured drags stop at its edges", () => {
  const box = { left: 370, top: 100, width: 1280, height: 720 };
  const canvas = { getBoundingClientRect: () => box } as HTMLCanvasElement;
  expect(chromeFramePoint(canvas, 690, 640)).toEqual({ normalized: true, x: 0.25, y: 0.75 });
  expect(chromeFramePoint(canvas, 40, 460)).toEqual({ normalized: true, x: 0, y: 0.5 });
  Object.assign(box, { left: 10, top: 311.5, width: 720, height: 405 });
  expect(chromeFramePoint(canvas, 370, 514)).toEqual({ normalized: true, x: 0.5, y: 0.5 });
  expect(chromeFramePoint(canvas, 370, 940)?.y).toBe(404 / 405);
  box.height = 0;
  expect(chromeFramePoint(canvas, 55, 70)).toBeUndefined();
});

function renderSettings(provider: PlatformContainerRuntime, locale: PlatformLocale): string {
  const bootstrap: Pick<Bootstrap, "harnesses" | "foreman" | "dependencies" | "constitution" | "platform_settings"> = {
    harnesses: [{ id: "codex", name: "Codex", enabled: true, execution_scope: "container" }],
    foreman: { configured: false },
    dependencies: { harnesses: [], [provider]: { state: "online", provider }, storage: { mode: "local" } },
    constitution: { limits: [] },
    platform_settings: defaultPlatformSettings({
      MAO_CONTAINER_RUNTIME: provider,
      MAO_PODMAN_EXECUTABLE: "/fixture/podman",
      MAO_KIRI_SOCKET: "/fixture/kiri.sock",
    }),
  };
  const value = { link: {}, status: { enabled: true, showWorkbench: true, state: "ready" } };
  return renderToStaticMarkup(createElement(LocaleContext.Provider, { value: locale },
    createElement(BrowserPreferences.Provider, { value }, createElement(SettingsPage, { bootstrap, locale }))));
}

test("settings offer every README language independently with translated browser controls", () => {
  for (const locale of locales) {
    const html = renderSettings("local", locale);
    expect(html).toContain("<h1>" + t(locale, "settings") + "</h1>");
    expect(html).toContain('aria-label="' + tr(locale, "启用内置浏览器") + '"');
    for (const field of ["ui_locale", "prompt_locale"]) {
      const select = html.split('name="' + field + '"')[1].split("</select>")[0];
      expect(select.match(/<option /g)).toHaveLength(locales.length);
      for (const id of locales) {
        expect(select).toContain('lang="' + id + '" value="' + id + '"');
        expect(select).toContain(">" + localeNames[id] + "</option>");
      }
      expect(select).toContain('value="' + (field === "ui_locale" ? locale : "zh-CN") + '" selected=""');
    }
    if (locale !== "zh-CN") {
      expect(html).not.toContain("存储与密钥");
      expect(html).not.toContain("内置浏览器");
      expect(html).not.toContain("点击修改自然语言");
    }
  }
});

test("keeps runtime controls in one panel and explains the selected execution boundary", () => {
  for (const provider of ["local", "podman", "kiri"] as const) {
    const html = renderSettings(provider, "zh-CN");
    const panels = [...html.matchAll(/<section\b[^>]*aria-labelledby="runtime-heading"[^>]*>([\s\S]*?)<\/section>/g)];
    expect(panels).toHaveLength(1);
    const [panel, content] = panels[0];
    expect(html.slice(0, panels[0].index)).toContain('aria-label="启用内置浏览器"');
    expect(html.replace(panel, "")).toContain("存储与密钥");
    expect(content).not.toContain("存储与密钥");
    expect(content).not.toContain('aria-label="启用内置浏览器"');
    expect(content).not.toMatch(/class="(?:[^"]* )?panel(?: |")/);

    const local = provider === "local";
    const engine = provider === "podman" ? "Podman" : "Kiri";
    let previous = -1;
    for (const marker of [
      'id="runtime-heading"', 'id="runtime-provider"', `value="${provider}" selected=""`,
      local ? "请只运行可信代码" : `使用 ${engine} 容器`,
      "切换不会迁移运行中的应用", "内置浏览器始终在宿主机上独立运行",
      ...(local ? [] : [provider === "podman" ? "Podman 可执行文件路径" : "Kiri Unix Socket 路径"]),
      'id="harness-heading"', "安装与升级", "编辑厂长参数", "配置 Operator Harness", "管理 Harness 凭据", 'id="machine-gateway-heading"',
    ]) {
      const position = content.indexOf(marker);
      expect(position).toBeGreaterThan(previous);
      previous = position;
    }
    expect(content.includes('value="/fixture/podman"')).toBe(provider === "podman");
    expect(content.includes('value="/fixture/kiri.sock"')).toBe(provider === "kiri");
    expect(content).toContain("网关在宿主机监听端口");
    expect(content.includes("允许出网的域名")).toBe(!local);
    expect(content.includes("Codex 升级到最新版")).toBe(!local);
    expect(content).toContain(local ? "保留已有的容器镜像绑定" : "移除该 Harness 的镜像绑定");
    const location = content.match(/<select[^>]*aria-label="Codex 默认运行位置"[^>]*>[\s\S]*?<\/select>/)?.[0];
    expect(location).toContain(`value="${local ? "local" : "container"}" selected=""`);
    expect(location?.includes("disabled")).toBe(local);
  }
  const english = renderSettings("kiri", "en-US");
  expect(english).toContain("run in Kiri containers");
  expect(english).toContain("built-in browser runs independently on the MAO host");
});

test("factory run history offers input only for the waiting source in both languages", () => {
  const { FactoryRunRecords } = fromWeb("./src/components/FactoryJoin.tsx");
  const item = { rootRunId: "origin", policy: "all_success", sourceSystemId: "reports", sourceSystemName: "Reports", sourceRunIds: ["first", "second"] };
  for (const locale of ["zh-CN", "en-US"]) {
    const html = renderToStaticMarkup(createElement(FactoryRunRecords, { locale, items: [
      { ...item, sourceRunId: "first", status: "waiting_inputs" },
      { ...item, sourceRunId: "second", status: "skipped" },
      { ...item, sourceRunId: "third", status: "waiting_join" },
      { ...item, sourceRunId: "fourth", status: "failed", reason: "FACTORY_SOURCE_FAILED" },
      { ...item, sourceRunId: "fifth", status: "failed", reason: "BUSINESS_RUN_CONTRACT_INVALID" },
    ] }));
    expect(html).toContain("Reports");
    expect(html).toContain("first, second");
    expect(html).toContain(locale === "zh-CN" ? "补充输入" : "Supply inputs");
    expect(html).toContain(locale === "zh-CN" ? "等待其他上游" : "Waiting for other sources");
    expect(html).toContain(locale === "zh-CN" ? "上游运行失败" : "Upstream run failed");
    expect(html).toContain(locale === "zh-CN" ? "请厂长核对目标的端口和质检配置" : "Ask the Foreman to check the destination ports and review settings");
    expect(html.match(/<button/g)).toHaveLength(1);
  }
});

test("Foreman traces localize tool and mailbox states without changing call identity or failures", () => {
  const { collectForemanTimeline } = fromWeb("./src/components/ForemanCopilotDock.tsx");
  const { ForemanTrace } = fromWeb("./src/components/ForemanTrace.tsx");
  const render = (trace: unknown, locale = "zh-CN") => renderToStaticMarkup(createElement(ForemanTrace, { trace, locale }));
  const tool = { inboxId: "thread", toolCallId: "call-1", toolName: "exec_command" };
  const start = { id: "start", kind: "foreman.session.tool.started", at: "2026-01-01T00:00:00Z", data: tool };
  const finish = { id: "end", kind: "foreman.session.tool.finished", at: "2026-01-01T00:00:01Z" };
  const pending = { ...start, id: "pending", data: { ...tool, toolStatus: "pending" } };
  expect(render(collectForemanTimeline([pending]).get("thread")[0])).toContain(">待处理<");
  expect(render(collectForemanTimeline([pending, start]).get("thread")[0])).toContain(">执行中<");
  for (const [toolStatus, label, failed] of [
    ["completed", "已完成", false], [undefined, "已完成", false], ["failed", "失败", true],
    ["denied", "已拒绝", true], ["cancelled", "已取消", false],
  ] as const) {
    const end = { ...finish, data: { ...tool, toolStatus } };
    const traces = collectForemanTimeline([pending, start, end]).get("thread");
    expect(traces).toHaveLength(1);
    expect(traces[0]).toMatchObject({ callId: "call-1", at: start.at, completedAt: end.at, failed });
    const html = render(traces[0]);
    expect(html).toContain("工具调用: exec_command");
    expect(html).toContain("耗时 1 秒");
    expect(html).toContain(`class="trace-status${failed ? " failed" : ""}">${label}<`);
    expect(render(collectForemanTimeline([end]).get("thread")[0])).toContain(`>${label}<`);
    if (toolStatus === "completed") expect(render(traces[0], "en-US")).toContain(">Completed<");
  }
  const mailbox = (data: object) => render(collectForemanTimeline([{
    id: "mail", kind: "foreman.mailbox.op", data: { inboxId: "thread", op: "management.help", ...data },
  }]).get("thread")[0]);
  expect(mailbox({ ok: true, effect: "read" })).toContain(">已查询<");
  expect(mailbox({ ok: true, effect: "pending" })).toContain(">已受理<");
  expect(mailbox({ ok: false, code: "FOREMAN_PLAN_READ_ONLY" })).toContain('class="trace-status failed" title="FOREMAN_PLAN_READ_ONLY">失败<');
});

test("Web status labels cover actions, runs, packages and deliveries while preserving identifiers", () => {
  const { statusLabel, runTriggerLabel, improvementDecisionLabel } = fromWeb("./src/status-labels.ts");
  const { foremanReasonLabel } = fromWeb("./src/foreman-turn-presentation.ts");
  const { PassiveActionCard } = fromWeb("./src/components/PassiveActionCard.tsx");
  const render = (status: string, locale = "zh-CN") => renderToStaticMarkup(createElement(PassiveActionCard, {
    locale, card: { id: "card", kind: "foreman_question", status, title: "completed", summary: "原始内容", payload: {},
      answer: { action: "auto_resolved" }, answeredBy: "platform" },
  }));
  for (const [state, label] of Object.entries({
    answered: "已答复", validated: "已验证", applied: "已应用", cancelled: "已取消", rejected: "已拒绝", expired: "已过期",
  })) {
    const html = render(state);
    expect(html).toContain(`class="status-badge good">${label}<`);
    expect(html).toContain("由 系统 处理");
    expect(html).toContain("<strong>completed</strong>");
  }
  expect(render("cancelled", "en-US")).toContain(">Cancelled<");
  expect(renderSettings("local", "zh-CN")).toContain(">本地存储<");
  expect(renderSettings("local", "en-US")).toContain(">Local storage<");
  for (const [state, label] of Object.entries({
    completed: "已完成", SUCCEEDED: "已成功", waiting_resources: "等待资源", active: "已启用", acknowledged: "已确认",
    needs_acceptance: "待验收", accepted: "验收通过", rolled_back: "已回滚", authenticated: "认证通过",
    materializing: "正在生成物料", delivering: "投递中", delivered: "已投递", inconclusive: "无法判定",
  })) expect(statusLabel(state, "zh-CN")).toBe(label);
  expect(statusLabel("needs_acceptance", "en-US")).toBe("Awaiting acceptance");
  expect(statusLabel("Custom_State", "zh-CN")).toBe("Custom_State");
  expect(statusLabel(undefined, "zh-CN", "待配置")).toBe("待配置");
  expect(runTriggerLabel("factory-line", "zh-CN")).toBe("上游产线触发");
  expect(runTriggerLabel("Import.A", "zh-CN")).toBe("Import.A");
  expect(improvementDecisionLabel("new_run", "zh-CN")).toBe("重新运行");
  expect(foremanReasonLabel("waiting-question")).toBe("等待答复");
  expect(foremanReasonLabel("operator-execution-fault")).toBe("工位执行故障");
  expect(foremanReasonLabel("custom error: completed")).toBe("custom error: completed");
});

const chrome = process.env.MAO_ACCEPTANCE_CHROME ?? process.env.MAO_TEST_CHROME;
if (chrome) {
  const withPage = async (run: (page: Page, url: string, app: BackendApp) => Promise<void>, browser?: { executable: string; allowLoopback: true }) => {
    const { startServer } = await import("../src/server");
    const puppeteer = fromWeb("rebrowser-puppeteer-core").default;
    const root = mkdtempSync(join(tmpdir(), "mao-settings-ui-"));
    const dbPath = join(root, "factory.db");
    const app = startServer({ storageRoot: root, dbPath, legacyPath: dbPath, port: 0, hostname: "127.0.0.1", dispatchWork: false, browser });
    try {
      const browser = await puppeteer.launch({ executablePath: chrome, headless: true, userDataDir: join(root, "chrome") });
      try {
        await run(await browser.newPage(), String(app.server.url), app);
      } finally {
        await browser.close();
      }
    } finally {
      await app.shutdown();
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  };

  test("the workbench watches by default and only explicit control can create, type or hand back", { timeout: 60_000 }, () =>
    withPage(async (page, url, app) => {
      const requests: string[] = [];
      const site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: req => {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/proof/")) requests.push(decodeURIComponent(path.slice(7)));
        return new Response(`<title>Demo</title><input autofocus style="position:fixed;inset:0;width:100%;height:100%" oninput="fetch('/proof/'+encodeURIComponent(this.value))" onclick="fetch('/proof/click')">`, {headers:{"content-type":"text/html;charset=utf-8"}});
      }});
      try {
        const post = (path:string, body:object) => app.fetch(new Request(url+"api/v1/browser/"+path, {
          method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body),
        }));
        expect((await post("settings", { enabled:true, showWorkbench:true })).status).toBe(200);
        expect((await post("accounts/workspace-default/tabs", {url:site.url.origin})).status).toBe(403);
        expect((await post("accounts/workspace-default/tabs/fake/claim", {clientId:"browser-test",takeover:true})).status).toBe(403);
        const enter = async () => {
          await page.goto(url, { waitUntil:"domcontentloaded" });
          await page.waitForSelector('button[aria-label="打开浏览器工作台"]');
          await page.click('button[aria-label="打开浏览器工作台"]');
          await page.waitForSelector(".browser-control button:enabled");
        };
        const take = async () => {
          await page.focus(".browser-control button");
          await page.keyboard.press("Enter");
          await page.waitForSelector(".browser-control .secondary-button:enabled");
        };
        await enter();
        expect(await page.$(".browser-tab-add:disabled")).not.toBeNull();
        await take();
        await page.focus(".browser-omnibox input");
        await page.keyboard.sendCharacter(site.url.origin);
        await page.keyboard.press("Enter");
        const canvas = ".browser-viewport canvas:not([hidden])";
        await page.waitForSelector(canvas);
        await page.waitForSelector(".browser-control .primary-button:enabled");
        expect(await page.$(".browser-upload-button:disabled")).not.toBeNull();
        await page.click(canvas);
        await page.mouse.wheel({deltaY:400});
        await page.keyboard.sendCharacter("watch");
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(requests).toEqual([]);
        await take();
        await page.click(canvas);
        await page.keyboard.sendCharacter("中文");
        await new Promise(resolve => setTimeout(resolve, 1300));
        expect(requests).toContain("click");
        expect(requests).toContain("中文");
        expect(await page.$(".browser-control .secondary-button:enabled")).not.toBeNull();
        await enter();
        await page.waitForFunction(() => document.querySelector(".browser-control [role=status]")?.textContent === "已暂停");
        await take();
        await page.click(".browser-control button");
        await page.waitForFunction(() => document.querySelector(".browser-control [role=status]")?.textContent === "仅观看");
        expect(await page.$(".browser-keyboard:disabled")).not.toBeNull();
        const before = requests.length;
        await page.click(canvas);
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(requests).toHaveLength(before);
      } finally { await site.stop(true); }
    }, { executable:chrome, allowLoopback:true }));

  const openSidebar = async (page: Page) => {
    await page.waitForSelector(".mao-float");
    await page.click(".mao-float");
    await page.waitForSelector(".sidebar.is-open:not([inert])");
    await page.waitForFunction(() => !document.querySelector(".sidebar")!.getAnimations().length);
  };

  const expectFormFields = async (page: Page, selector: string, count: number) => {
    const fields = await page.$$eval(selector, elements => elements.map(el => {
      const style = getComputedStyle(el);
      return {
        height: el.getBoundingClientRect().height,
        radius: parseFloat(style.borderRadius),
        background: style.backgroundColor,
        arrow: el.tagName === "SELECT" ? style.backgroundImage : undefined,
      };
    }));
    expect(fields).toHaveLength(count);
    for (const field of fields) {
      expect(field.height).toBeGreaterThanOrEqual(36);
      expect(field.radius).toBeGreaterThanOrEqual(6);
      expect(field.background).not.toBe("rgba(0, 0, 0, 0)");
      if (field.arrow) expect(field.arrow).not.toBe("none");
    }
  };

  test("run details show the frozen release and verified multi-hop lineage in the existing drawer",{timeout:45_000},()=>withPage(async(page,url,app)=>{
    const system=app.store.createBusinessSystem({name:"批次核对"});
    app.store.createIntake({business_system_id:system.id,name:"班组日志"});
    app.store.createBusinessUnit({id:"reader",businessSystemId:system.id,name:"Log reader",kind:"operator",metadata:{},status:"ready"});
    const run=app.store.createBusinessRun(system.id)!;
    const frozen=app.store.db.query<{release_id:string}>("SELECT release_id FROM management_releases WHERE run_id=?").get(run.id);
    expect(frozen?.release_id).toStartWith("sha256:");
    await page.setViewport({width:1440,height:900});
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await page.waitForSelector(".workarea-row");
    await page.click(".workarea-row");
    const button=".business-runs-panel .panel-head button[aria-expanded]";
    await page.waitForSelector(button);
    if(await page.$eval(button,el=>el.getAttribute("aria-expanded")==="false"))await page.click(button);
    await page.waitForSelector(".business-run-actions button");
    await page.click(".business-run-actions button");
    const drawer=".run-detail-drawer .resource-lineage";
    await page.waitForSelector(drawer+" summary");
    await page.click(drawer+" summary");
    await page.waitForSelector(drawer+" li");
    expect(await page.$eval(drawer+" .context-line strong",el=>el.textContent)).toBe(frozen!.release_id);
    const links=await page.$$eval(drawer+" li code",elements=>elements.map(el=>el.getAttribute("title")));
    expect(links).toContain("release:"+frozen!.release_id);
    expect(links).toContain("run:"+run.id);
    expect(links).toContain("business:"+system.id);
    expect(links).toContain("operator:reader");
  }));

  test("web switches through nine languages without rewriting user content or resetting the prompt language", { timeout: 60_000 }, () => withPage(async (page, url, app) => {
    // A real unit deliberately has the same name as a built-in label.
    app.store.createBusinessSystem({ name: "名称" });
    await page.setViewport({ width: 1366, height: 800 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openSidebar(page);
    const navigate = (index: number) => page.evaluate((i: number) => {
      document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item")[i].click();
    }, index);
    const ui = 'select[name="ui_locale"]';
    const prompt = 'select[name="prompt_locale"]';
    const select = async (field: string, id: string) => {
      await page.waitForSelector(field + ":enabled");
      const saved = page.waitForResponse(r => r.url().endsWith("/api/v1/platform/settings") && r.request().method() === "PATCH");
      await page.select(field, id);
      expect((await saved).status()).toBe(200);
      await page.waitForFunction((selector: string, value: string) => {
        const element = document.querySelector<HTMLSelectElement>(selector);
        return element && !element.disabled && element.value === value;
      }, {}, field, id);
    };
    await navigate(4);
    await select(prompt, "ja-JP");
    for (const id of [...locales.slice(1), "zh-CN"] as const) {
      await select(ui, id);
      await page.waitForFunction((lang: string) => document.documentElement.lang === lang, {}, id);
      const snapshot = await page.evaluate(() => ({
        heading: document.querySelector(".settings-page h1")?.textContent,
        prompt: document.querySelector<HTMLSelectElement>('select[name="prompt_locale"]')?.value,
        title: document.title, text: document.querySelector(".settings-page")?.textContent,
      }));
      expect(snapshot.heading).toBe(t(id, "settings"));
      expect(snapshot.title).toContain(t(id, "dashboardHint"));
      expect(snapshot.prompt).toBe("ja-JP");
      expect(snapshot.text).toContain(tr(id, "存储与密钥"));
      expect(snapshot.text).toContain(tr(id, "界面语言已保存"));
      await page.setViewport({ width: 320, height: 800 });
      await page.waitForFunction(() => !document.querySelector(".app-main")!.getAnimations().length);
      expect(await page.$$eval(".settings-page .panel-head, .harness-table tr", rows =>
        rows.filter(row => row.scrollWidth > row.clientWidth + 1).map(row => row.textContent))).toEqual([]);
      expect(await page.$$eval(".harness-table select", fields =>
        fields.length > 0 && fields.every(field => field.getBoundingClientRect().width >= 110))).toBe(true);
      await page.setViewport({ width: 1366, height: 800 });
      if (id === "en-US" || id === "zh-CN") {
        await navigate(0);
        await page.waitForSelector(".overview-panel");
        expect(await page.$eval(".overview-panel", node => node.textContent)).toContain("名称");
        expect(await page.$eval(".dashboard-page h1", node => node.textContent)).toBe(t(id, "navDashboard"));
        await navigate(4);
      }
    }
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".metric-card");
    expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");
    const saved = await (await app.fetch(new Request(url + "api/v1/platform/settings"))).json();
    expect(saved).toMatchObject({ uiLocale: "zh-CN", promptLocale: "ja-JP" });
  }));

  test("browser authorization dialog localizes its accessible name and keeps the account label", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    app.store.createHumanActionCard({ kind: "browser_authorization", title: "浏览器授权", summary: "名称",
      idempotencyKey: "localized-browser-card", payload: {}, answerSchema: {} });
    await page.evaluateOnNewDocument(() => localStorage.setItem("mao-m18-web-layout", JSON.stringify({ uiLocale: "ko-KR" })));
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".browser-authorization-modal");
    expect(await page.$eval(".browser-authorization-modal", dialog =>
      document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent)).toBe(tr("ko-KR", "浏览器授权"));
    expect(await page.$eval(".browser-authorization-modal .passive-card-summary", item => item.textContent)).toBe("名称");
  }));

  test("browser authorization opens settings and keeps workbench actions reachable at desktop and mobile widths", { timeout: 60_000 }, () => withPage(async (page, url, app) => {
    const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () =>
      new Response("<title>Local sign in</title>", { headers: { "content-type": "text/html" } }) });
    try {
      const { store } = app;
      const system = store.createBusinessSystem({ name: "Local warehouse" });
      const project = store.createIntake({ name: "Login", business_system_id: system.id, skip_default_units: true });
      const unit = store.createBusinessUnit({ id: "login", businessSystemId: system.id, projectId: project.id,
        kind: "operator", name: "Inventory", status: "ready", metadata: {} });
      const run = store.createBusinessRun(system.id, "manual", {}, [], true)!;
      const pending = store.listUnitRuns(run.id)[0];
      const queued = store.enqueueOperatorSignal({ ...businessResourceSignal(unit, pending, new Map([["WAREHOUSE", "Login"]])), dedupeKey: "login-ui" });
      store.db.query("UPDATE unit_runs SET status='waiting_resources',error='waiting-foreman-action',waiting_foreman_id=? WHERE id=?")
        .run(queued.envelope.id, pending.id);
      const account = await (await app.fetch(new Request(url + "api/v1/browser/accounts", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Warehouse" }),
      }))).json();
      const origin = site.url.origin;
      const ticket = await app.browserWorkbench.auth.start(loginSpec({ mode: "web", projectId: project.id, signalId: queued.signal.id,
        accountId: account.id, name: "WAREHOUSE", entry: origin + "/login", match: { origin, pathPrefix: "/profile", selector: "#account" },
      }, origin + "/callback", true));
      await page.setViewport({ width: 1366, height: 800 });
      await page.goto(url, { waitUntil: "domcontentloaded" });
      const modal = ".browser-authorization-modal ";
      await page.waitForSelector(modal + '[data-stage="disabled"] .auth-open-site');
      await page.click(modal + ".auth-open-site");
      await page.waitForSelector('#browser-settings button[role="switch"]:enabled');
      expect(await page.$(".browser-authorization-modal")).toBeNull();
      expect(await page.evaluate(() => document.activeElement?.closest("#browser-settings") != null)).toBe(true);
      await page.click('#browser-settings button[role="switch"]');
      await page.waitForSelector('#browser-settings button[aria-checked="true"]');
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector(modal + '[data-stage="waiting"] .auth-confirm-login');
      await page.click(modal + ".auth-open-site");
      const actions = ".browser-auth-actions";
      await page.waitForSelector(actions + " .browser-confirm-login");
      const buttons = await page.$$eval(actions + " button", items => items.map(item => {
        const rect = item.getBoundingClientRect();
        return { y: rect.y, height: rect.height, x: rect.x, radius: parseFloat(getComputedStyle(item).borderRadius) };
      }));
      expect(buttons).toHaveLength(3);
      expect(buttons.every(b => b.y === buttons[0].y && b.height >= 40 && b.radius >= 8 && b.x > 683)).toBe(true);
      await page.focus(actions + " .browser-cancel");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.matches(".browser-confirm-login:focus-visible"))).toBe(true);
      await page.setViewport({ width: 375, height: 800 });
      expect(await page.$eval(actions, group => Array.from(group.querySelectorAll("button")).every(button => {
        const rect = button.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && rect.height >= 40
          && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }))).toBe(true);
      await page.click(actions + " .browser-cancel");
      await page.waitForSelector(actions, { hidden: true });
      expect((await app.browserWorkbench.auth.find(ticket.id))?.status).toBe("cancelled");
    } finally {
      site.stop(true);
    }
  }, { executable: chrome, allowLoopback: true }));

  test("recovers failed bootstrap and keeps keyboard and mobile navigation reachable", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.setViewport({ width: 1366, height: 768 });
    await page.evaluateOnNewDocument(() => localStorage.setItem("mao-m18-web-layout", JSON.stringify({ maoTop: 918 })));
    let offline = true;
    await page.setRequestInterception(true);
    page.on("request", request => offline && new URL(request.url()).pathname === "/api/web/bootstrap"
      ? request.respond({ status: 503, contentType: "application/json", body: '{"message":"unavailable"}' })
      : request.continue());
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".boot-screen [role=alert]");
    expect(await page.$eval(".boot-screen button", button => button.textContent)).toContain("重新加载");
    offline = false;
    await page.click(".boot-screen button");
    await page.waitForSelector(".metric-card");
    expect(await page.$(".boot-screen")).toBeNull();
    expect(await page.evaluate(() => Array.from(document.querySelectorAll(".metric-card"))
      .find(card => card.textContent?.includes("项目资源") && !card.matches("button,[role=button]"))?.textContent)).toContain("暂无资源请求");
    expect(await page.$eval(".sidebar", sidebar => sidebar.hasAttribute("inert"))).toBe(true);
    expect(await page.$eval(".mao-float", button => button.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.matches(".mao-float"))).toBe(true);
    await page.keyboard.press("Enter");
    await page.waitForSelector(".sidebar.is-open:not([inert])");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".mao-float:focus");
    await openSidebar(page);
    await page.click(".sidebar-brand button");
    await page.waitForSelector(".mao-float:focus");

    await page.setViewport({ width: 390, height: 844 });
    expect(await page.$eval(".mao-float", button => {
      const box = button.getBoundingClientRect();
      return box.top >= 0 && box.top < 68 && box.left >= 0 && box.left < 68 &&
        Array.from(document.querySelectorAll(".metric-card")).every(card => card.getBoundingClientRect().top >= box.bottom);
    })).toBe(true);
    await openSidebar(page);
    await page.click(".sidebar .nav-item:nth-child(3)");
    await page.waitForSelector(".filter-pill-group");
    await page.waitForSelector(".sidebar[inert]");
    expect(await page.$(".mao-float")).not.toBeNull();
  }));

  test("dashboard scrolling stops at the last visible panel after folding completed actions", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    await page.setRequestInterception(true);
    page.on("request", async request => {
      if (new URL(request.url()).pathname !== "/api/web/bootstrap") return request.continue();
      const snapshot = await (await app.fetch(new Request(request.url()))).json() as Bootstrap;
      const cards = Array.from({ length: 8 }, (_, i) => ({
        id: `done-${i}`, kind: "foreman_question", status: "answered", title: `已处理事项 ${i}`,
        summary: "已核对交付记录。", answer: { value: "确认" }, payload: {}, answerSchema: {},
        createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z",
      }));
      return request.respond({ contentType: "application/json", body: JSON.stringify({ ...snapshot, human_action_cards: cards }) });
    });
    await page.setViewport({ width: 1495, height: 792, deviceScaleFactor: 1.25 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".dashboard-page .recent-panel");
    await page.evaluate(() => document.fonts.ready);
    const atEnd = async () => {
      const bounds = await page.evaluate(async () => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        const last = document.querySelector(".dashboard-page .recent-panel")!.getBoundingClientRect();
        return { scroll: window.scrollY, bottom: last.bottom, height: innerHeight };
      });
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.height + 1);
      if (bounds.scroll > 0) expect(bounds.height - bounds.bottom).toBeLessThanOrEqual(17);
      return bounds.scroll;
    };
    await openSidebar(page);
    for (const [width, height] of [[1495, 792], [390, 844]]) {
      await page.setViewport({ width, height, deviceScaleFactor: 1.25 });
      if (width <= 720) {
        await page.click(".sidebar-brand button");
        await page.waitForFunction(() => !document.querySelector(".sidebar")!.getAnimations().length);
      }
      const initial = await atEnd();
      expect(initial).toBeGreaterThan(0);
      const toggle = ".human-actions-history > summary";
      await page.$eval(toggle, el => el.scrollIntoView({ block: "center" }));
      await page.click(toggle);
      await page.waitForSelector(".human-actions-history[open] .passive-card", { visible: true });
      expect(await page.$eval(".human-actions-history .status-badge", el => el.textContent)).toBe("已答复");
      expect(await atEnd()).toBeGreaterThan(initial + height);
      await page.$eval(toggle, el => el.scrollIntoView({ block: "center" }));
      await page.click(toggle);
      await page.waitForSelector(".human-actions-history:not([open])");
      expect(await page.$eval(".human-actions-history-list", el => el.getBoundingClientRect().height)).toBe(0);
      expect(await atEnd()).toBeCloseTo(initial, 0);
      // A hidden, out-of-flow layer below the last panel must not extend the page.
      const overflow = await page.addStyleTag({ content: `
        .recent-panel { position: relative; }
        .recent-panel::after { content: ""; position: absolute; top: 100%; width: 1px; height: 100vh; visibility: hidden; }
      ` });
      expect(await atEnd()).toBeCloseTo(initial, 0);
      await overflow.evaluate(style => style.remove());
    }
    await page.setViewport({ width: 1600, height: 1400 });
    expect(await atEnd()).toBe(0);
  }));

  test("page scrolling stays within current content after closing overlays and switching workspaces", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.setViewport({ width: 1366, height: 768 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".metric-card");
    await openSidebar(page);
    const visit = async (label: string, selector: string) => {
      await page.evaluate(name => Array.from(document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item"))
        .find(button => button.textContent?.includes(name))!.click(), label);
      await page.waitForSelector(selector, { visible: true });
    };
    const bounds = () => page.evaluate(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const last = document.querySelector("main > .page, main > .compose-page")!.getBoundingClientRect();
      return { bottomGap: Math.round(innerHeight - last.bottom), scroll: window.scrollY, max: document.documentElement.scrollHeight - innerHeight };
    });
    await visit("设置", "#runtime-provider");
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".runtime-settings button"))
      .find(button => button.textContent === "编辑厂长参数")!.click());
    await page.waitForSelector('[aria-label="关闭 Harness 配置"]');
    await page.click('[aria-label="关闭 Harness 配置"]');
    await page.keyboard.press("End");
    await page.waitForFunction(() => Math.abs(document.documentElement.scrollHeight - innerHeight - window.scrollY) < 1);
    const settings = await bounds();
    expect(settings.scroll).toBeGreaterThan(0);
    expect(settings.bottomGap).toBe(16);
    await page.waitForSelector(".top-bar.scrolled");
    // An overlay may retain a coordinate from a longer page after navigation.
    await page.evaluate(() => {
      const layer = document.createElement("div");
      layer.style.cssText = "position:absolute; visibility:hidden; height:300px; width:1px";
      layer.style.top = document.getElementById("root")!.scrollHeight + "px";
      document.body.append(layer);
    });
    await visit("资产", ".list-head");
    await page.waitForSelector(".top-bar:not(.scrolled)");
    expect(await bounds()).toMatchObject({ scroll: 0, max: 0 });
    await visit("日志", ".log-list");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const logs = await bounds();
    expect(logs.bottomGap).toBeGreaterThanOrEqual(0);
    if (logs.scroll) expect(logs.bottomGap).toBe(16);
    await visit("编排", ".compose-page");
    expect(await bounds()).toEqual({ scroll: 0, max: 0, bottomGap: 0 });
    await visit("看板", ".recent-panel");
    await page.click('[aria-label="打开厂长副驾"]');
    await page.waitForSelector(".foreman-history-toggle");
    await page.click(".foreman-history-toggle");
    await page.waitForSelector(".foreman-history-list");
    await page.click('[aria-label="关闭厂长对话"]');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const dashboard = await bounds();
    expect(dashboard.bottomGap).toBe(16);
    await page.mouse.move(950, 620);
    await page.mouse.wheel({ deltaY: 3000 });
    expect(await bounds()).toEqual(dashboard);
    expect(dashboard.scroll).toBe(dashboard.max);
  }));

  test("local constitution editor retries in Foreman chat without creating a governance request", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.setViewport({ width: 1366, height: 768 });
    const writes: string[] = [];
    await page.setRequestInterception(true);
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET" && (path === "/api/web/talk" || path.startsWith("/api/v1/constitution"))) {
        writes.push(path);
        if (writes.length === 1) return request.respond({ status: 503, contentType: "application/json", body: '{"message":"暂时无法发送"}' });
      }
      return request.continue();
    });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    const panel = "button.constitution-panel";
    const editor = '.constitution-drawer textarea[aria-label="修改方案"]';
    const send = ".constitution-drawer .primary-button";
    await page.waitForSelector(panel, { visible: true });
    expect(await page.$eval(panel + " .constitution-title", el => el.textContent)).toBe("宪法");
    expect(await page.$eval(panel + " .constitution-text", el => el.textContent)).toBe(basicConstitutionText);
    expect(await page.$eval(panel, el => el.textContent?.replace(/\s/g, ""))).toBe("宪法" + basicConstitutionText.replace(/\s/g, ""));
    await page.click(panel);
    await page.waitForSelector(editor, { visible: true });
    expect(await page.$$eval(".constitution-drawer input, .constitution-drawer select, .constitution-drawer textarea", els => els.length)).toBe(1);
    expect(await page.$eval(editor, el => (el as HTMLTextAreaElement).value)).toBe("");
    expect(await page.$eval(editor, el => (el as HTMLTextAreaElement).rows)).toBe(2);
    expect(await page.$eval(editor, el => el.getBoundingClientRect().height)).toBeLessThan(70);
    expect(await page.$eval(send, el => (el as HTMLButtonElement).disabled)).toBe(true);
    expect(await page.$eval(send, el => el.textContent)).toBe("发送给厂长");
    await page.focus(editor);
    await page.$eval(editor, el => (el as HTMLTextAreaElement).select());
    await page.keyboard.press("Space");
    await page.waitForSelector(send + ":disabled");
    const revision = "请加一条，发布后保留三个月的回执。";
    await page.$eval(editor, el => (el as HTMLTextAreaElement).select());
    await page.keyboard.sendCharacter(revision);
    await page.waitForSelector(send + ":enabled");
    const failure = page.waitForResponse(response => response.status() === 503 && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(send);
    await failure;
    await page.waitForSelector(send + ":enabled");
    expect(await page.$eval(editor, el => (el as HTMLTextAreaElement).value)).toBe(revision);
    expect(await page.$(".global-foreman-overlay")).toBeNull();
    await page.click(send);
    const human = ".global-foreman-overlay .talk-message.human";
    await page.waitForSelector(human, { visible: true });
    expect(await page.$(".constitution-drawer")).toBeNull();
    expect(await page.$$eval(human + " .markdown-renderer", els => els.map(el => el.textContent))).toEqual([revision]);
    expect(await page.$eval(human + " .reference-chip", el => el.textContent)).toContain("宪法");
    expect(writes).toEqual(["/api/web/talk", "/api/web/talk"]);
    expect(await page.$eval(panel + " .constitution-text", el => el.textContent)).toBe(basicConstitutionText);
  }));

  // Only the browser sees a configured profile. All conversations use the isolated local server.
  const enableForemanComposer = async (page: Page, app: BackendApp) => {
    await page.setRequestInterception(true);
    page.on("request", async request => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/web/harnesses/thinking") return request.respond({ contentType: "application/json", body: '{"options":[]}' });
      if (path !== "/api/web/bootstrap") return request.continue();
      const snapshot = await (await app.fetch(new Request(request.url()))).json() as Bootstrap;
      const foreman = { configured: true, runtime: "codex", model: "fixture", profile: { runtime: "codex", model: "fixture", local_configured: true } };
      return request.respond({ contentType: "application/json", body: JSON.stringify({ ...snapshot, foreman }) });
    });
  };

  test("named sessions switch drafts and stream only the selected inbox", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    await enableForemanComposer(page, app);
    const composer = ".talk-form textarea";
    await page.setViewport({ width: 1366, height: 800 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".metric-card");
    await page.click('[aria-label="打开厂长副驾"]');
    await page.waitForSelector(composer);
    await page.type(composer, "default draft");
    await page.click(".session-create");
    await page.type(".foreman-session-list input", "Development");
    await expectFormFields(page, ".foreman-session-list input", 1);
    await page.click(".foreman-session-list .primary-button");
    await page.waitForFunction(() => document.querySelector(".session-picker")?.textContent?.includes("Development"));
    expect(await page.$eval(composer, el => (el as HTMLTextAreaElement).value)).toBe("");
    await page.type(composer, "check data");
    const sent = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(".talk-form .composer-submit");
    const response = await sent;
    expect(response.ok()).toBe(true);
    const sessionId = JSON.parse(response.request().postData()!).foreman_session_id;
    expect(sessionId).toMatch(/^fs-/);
    const { foremanTurn: { id } } = await response.json();
    const turn = `.talk-turn[data-inbox-id="${id}"]`;
    await page.waitForSelector(turn);
    app.events.publish("foreman.reply.delta", { inboxId: id, text: "private progress" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("private progress"), {}, turn);
    await page.type(composer, "named draft");
    const switchTo = async (name: string) => {
      await page.click(".session-picker");
      await page.waitForFunction(value => [...document.querySelectorAll(".session-option")].some(el => el.textContent?.includes(value)), {}, name);
      await page.evaluate(value => Array.from(document.querySelectorAll<HTMLButtonElement>(".session-option")).find(el => el.textContent?.includes(value))!.click(), name);
      await page.waitForSelector(".foreman-session-list", { hidden: true });
    };
    await switchTo("默认会话");
    expect(await page.$eval(composer, el => (el as HTMLTextAreaElement).value)).toBe("default draft");
    expect(await page.$(turn)).toBeNull();
    await switchTo("Development");
    await page.waitForSelector(turn);
    expect(await page.$eval(composer, el => (el as HTMLTextAreaElement).value)).toBe("named draft");
    expect(await page.$eval(turn, el => el.textContent)).toContain("private progress");
  }));

  test("host selectors show the approved Operator action and do not fall back after a Git grant disappears", {timeout:45_000},()=>withPage(async(page,url,app)=>{
    const scope=app.store.createBusinessSystem({name:"Sales"}).id;
    const registration={resourceId:"harness:operator:reports",scope,action:"harness.operator",ownerVersion:"approved"};
    const choice={hostId:"node-1",name:"Office",scope,resourceId:"git:report",version:4,branch:"orders",login:"ssh-agent",action:"git.push"};
    let granted=true;
    await page.setRequestInterception(true);
    page.on("request",async request=>{
      const path=new URL(request.url()).pathname;
      const reply=(data:unknown)=>request.respond({status:200,contentType:"application/json",body:JSON.stringify(data)});
      if(path==="/api/v1/hosts")return reply({remote:true,items:[{hostId:"node-1",homeScope:scope,name:"Office",local:false,state:"ready",
        capability:{cpu:2,memoryMiB:1024,platform:"linux",arch:"x64",bun:"1",capabilities:["host.harness.1"],gpus:[],
          ownerResources:[registration,{...registration,scope:"other",ownerVersion:"not-approved"}]}}]});
      if(path==="/api/v1/business-systems/"+scope+"/units")return reply({items:[{id:"reports",kind:"operator",name:"报表工位"}]});
      if(path==="/api/v1/git/repositories")return reply({gitAvailable:true,repositories:[{repoId:"ui",tokens:[],hostBindings:granted?[choice]:[]}]});
      return request.continue();
    });
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await openSidebar(page);
    await page.evaluate(()=>document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item")[4].click());
    const root=".execution-hosts details.control-form";
    await page.waitForSelector(root+" summary");
    await page.click(root+" summary");
    const kind=await page.waitForSelector(root+" select:has(option[value=harness])");
    await kind!.select("harness");
    const registrationField=root+" select[name=registration]";
    await page.waitForFunction((selector)=>document.querySelector(selector)?.textContent?.includes("工位执行 · 报表工位"),{},registrationField);
    expect(await page.$$eval(registrationField+" option",list=>list.map(row=>(row as HTMLOptionElement).value))).toEqual(["","approved"]);
    await page.select(registrationField,"approved");
    expect(await page.$eval(root+" .config-grid",el=>el.textContent)).toContain("允许动作工位执行");
    await page.click(".git-connections summary");
    const picker=".git-connections .session-actions select";
    await page.waitForFunction(selector=>document.querySelector(selector)?.textContent?.includes("ui"),{},picker);
    await page.select(picker,"ui");
    const form=".git-connections .floor-form";
    const target=form+" select:has(option[value=local])";
    await page.waitForSelector(target);
    const branch=await page.$eval(target,el=>Array.from((el as HTMLSelectElement).options).find(o=>o.text.includes("Office · orders · 推送"))!.value);
    await page.select(target,branch);
    expect(await page.$eval(form,el=>el.textContent)).toContain("允许动作推送");
    expect(await page.$eval(form+" input[name=interval]",el=>(el as HTMLInputElement).disabled)).toBe(true);
    expect(await page.$$(form+" input[name=token]")).toHaveLength(0);
    granted=false;
    await page.click(".git-connections > .session-actions button");
    await page.waitForSelector(form+" button[type=submit]:disabled");
    expect(await page.$eval(target,el=>(el as HTMLSelectElement).value)).toBe(branch);
    await page.select(target,"local");
    await page.waitForSelector(form+" button[type=submit]:enabled");
  }));

  test("Git settings register a repository and isolate revoked client tokens from remote login", { timeout: 45_000 }, () => withPage(async (page,url) => {
    await page.evaluateOnNewDocument(() => localStorage.setItem("mao-m18-web-layout", JSON.stringify({ theme: "dark" })));
    await page.setViewport({width:375,height:800});
    await page.goto(url,{waitUntil:"domcontentloaded"});
    await openSidebar(page);
    await page.evaluate(()=>document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item")[4].click());
    await page.waitForSelector(".git-connections summary");
    await page.click(".git-connections summary");
    await page.waitForSelector(".git-connections input[name=name]");
    await expectFormFields(page, ".git-connections input, .git-connections select", 2);
    const rows = await page.$$eval(".git-connections > .session-actions", groups => groups.map(group => {
      const field = group.querySelector("input,select")!;
      const button = group.querySelector("button")!;
      return {
        label: field.closest("label")?.querySelector("span")?.textContent,
        color: getComputedStyle(field).backgroundColor,
        fits: group.scrollWidth <= group.clientWidth,
        aligned: field.getBoundingClientRect().height === button.getBoundingClientRect().height,
      };
    }));
    expect(rows.map(row => row.label)).toEqual(["代码仓库", "名称"]);
    for (const row of rows) {
      expect(row.color).not.toBe("rgb(255, 255, 255)");
      expect(row.fits && row.aligned).toBe(true);
    }
    await page.type(".git-connections input[name=name]","ui-repo");
    await page.waitForFunction(() => document.activeElement?.matches(".git-connections input[name=name]") &&
      getComputedStyle(document.activeElement).boxShadow !== "none");
    await page.setViewport({width:1366,height:800});
    const created=page.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/git/repositories"));
    await page.click(".git-connections button[type=submit]");
    expect((await created).ok()).toBe(true);
    await page.waitForSelector(".git-connections .control-entry details summary");
    await page.click(".git-connections .control-entry details summary");
    await expectFormFields(page, ".git-connections details :is(input,select)", 2);
    const granted=page.waitForResponse(r=>r.url().endsWith("/git/tokens"));
    await page.click(".git-connections details button[type=submit]");
    expect((await granted).ok()).toBe(true);
    await page.waitForSelector(".git-connections details input[readonly]");
    await expectFormFields(page, ".git-connections details input[readonly]", 1);
    expect(await page.$eval(".git-connections details input[readonly]",el=>(el as HTMLInputElement).value.startsWith("mao_git_"))).toBe(true);
    await page.waitForSelector(".git-connections details .text-button:enabled");
    page.once("dialog",dialog=>void dialog.accept());
    const revoked=page.waitForResponse(r=>r.url().endsWith("/git/revoke"));
    await page.click(".git-connections details .text-button");
    expect((await revoked).ok()).toBe(true);
    await page.waitForSelector(".git-connections details input[readonly]",{hidden:true});
    const inventory=await page.evaluate(async()=>await (await fetch("/api/v1/git/repositories")).json());
    expect(inventory.repositories[0]).toMatchObject({repoId:"ui-repo",tokens:[],remote:null});
    expect(JSON.stringify(inventory)).not.toContain("mao_git_");
  }));

  test("Foreman restore review keeps the old turn paused until explicit verified continuation",{timeout:45_000},()=>withPage(async(page,url,app)=>{
    const {ledger}=await app.management.start();
    const {id,messageId,text}=app.store.enqueueForemanTalk({body:"核对这笔业务后继续"},true).envelope;
    app.store.pauseForemanTurn(id,"queued",undefined,undefined,"restore-review");
    const target="foreman:"+id;
    const effect={kind:"foreman.restore",target,payload:[messageId,text]};
    const {result}=await ledger.run({scope:target,actor:"maintenance",operation:"restore.hold",requestId:"restore",input:{}},
      async tx=>({result:await tx.effect(effect)}));
    const claim=await ledger.claimEffect(result,effect,async()=>{});
    await ledger.finishEffect(claim,"uncertain");
    await page.setViewport({width:1440,height:900});
    await page.goto(url,{waitUntil:"domcontentloaded"});
    const entry=".human-actions-panel .control-entry";
    await page.waitForSelector(entry+" summary");
    expect(await page.$eval(entry+" summary",el=>el.textContent)).toBe("厂长对话 · "+id);
    await page.click(entry+" summary");
    await page.select(entry+" select","not_applied");
    await page.type(entry+" input[name=reference]","orders-018");
    await page.type(entry+" textarea[name=conclusion]","No matching order");
    let dialogText="";
    page.once("dialog",dialog=>{dialogText=dialog.message();void dialog.accept();});
    const settled=page.waitForResponse(response=>response.request().method()==="POST"&&response.url().endsWith("/reconcile"));
    await page.click(entry+" button[type=submit]");
    expect((await settled).ok()).toBe(true);
    expect(dialogText).toContain("厂长对话 · "+id+" · 未生效");
    await page.waitForSelector(entry,{hidden:true});
    expect(app.store.getForemanMessage(id)).toMatchObject({status:"paused",businessReason:"restore-not-applied"});
    await page.click('[aria-label="打开厂长副驾"]');
    const turn='.talk-turn[data-inbox-id="'+id+'"]';
    await page.waitForFunction(selector=>document.querySelector(selector)?.textContent?.includes("未生效"),{},turn);
    const resumed=page.waitForResponse(r=>r.url().endsWith("/"+id+"/resume"));
    await page.$eval(turn,el=>[...el.querySelectorAll("button")].find(b=>b.textContent==="继续会话")!.click());
    expect((await resumed).ok()).toBe(true);
    expect(app.store.getForemanMessage(id)?.status).toBe("queued");
  }));

  test("browser recovery identifies the Operator and settles one submission with the original evidence key", {timeout:45_000},()=>withPage(async(page,url,app)=>{
    const {ledger,db,resources}=await app.management.start();
    const target="browser:operator:reports:submit:archive";
    const effect={kind:"browser.operator.submit",target,payload:{request:"daily-report"}};
    const {result}=await ledger.run({scope:"studio",actor:"operator:reports",operation:effect.kind,requestId:"daily-report",input:effect.payload},
      async tx=>({result:await tx.effect(effect)}));
    const claim=await ledger.claimEffect(result,effect,async()=>{});
    await ledger.finishEffect(claim,"uncertain");
    const get=()=>db.query("SELECT * FROM management_effects WHERE effect_id=?").get(result);
    const before=(await get())!;
    await page.goto(url,{waitUntil:"domcontentloaded"});
    const entry=".human-actions-panel .control-entry";
    await page.waitForSelector(entry+" summary");
    expect(await page.$eval(entry+" summary",el=>el.textContent)).toBe("reports · archive · 提交表单");
    await page.click(entry+" summary");
    const text=await page.$eval(entry,el=>el.textContent);
    for(const value of [target,result,before.spec_hash])expect(text).toContain(value);
    expect(await page.$(entry+" input[name=requeue]")).toBeNull();
    await expectFormFields(page, entry+" select", 1);
    await page.select(entry+" select","applied");
    await page.type(entry+" input[name=reference]","report-018");
    await page.type(entry+" textarea[name=conclusion]","receipt verified");
    let dialogText="";
    page.once("dialog",dialog=>{dialogText=dialog.message();void dialog.accept();});
    const settled=page.waitForResponse(response=>response.request().method()==="POST"&&response.url().endsWith("/reconcile"));
    await page.click(entry+" button[type=submit]");
    const response=await settled;
    expect(response.ok()).toBe(true);
    expect(dialogText).toContain("reports · archive · 提交表单 · 已生效");
    expect(dialogText).toContain(result);
    expect(decodeURIComponent(new URL(response.url()).pathname)).toBe("/api/v1/effects/"+result+"/reconcile");
    expect(JSON.parse(response.request().postData()!)).toMatchObject({state:"confirmed",target,fence:claim.fence,
      specHash:before.spec_hash,evidence:{reference:"report-018",conclusion:"receipt verified"}});
    await page.waitForSelector(entry,{hidden:true});
    const after=(await get())!;
    expect(after.state).toBe("confirmed");
    const proof=JSON.parse(new TextDecoder().decode(await resources.blob.get(String(after.result_ref).slice(6))));
    expect(proof).toMatchObject({format:"mao.browser-review/1",effectId:result,target,reference:"report-018",state:"confirmed"});
  }));

  test("Foreman conflict review claims and decides the selected candidate through the management API", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const post = async (path: string, input: object) => {
      const response = await app.fetch(new Request(new URL("/api/v1/" + path, url), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      }));
      expect(response.ok).toBe(true);
      return (await response.json()).result;
    };
    const resourceId = "project:fixture";
    const draftA = await post("workspaces", { requestId: "draft-a", resourceId });
    const draftB = await post("workspaces", { requestId: "draft-b", resourceId });
    const write = (workspaceId: string, requestId: string) => post("revisions", {
      requestId, workspaceId, expectedDraft: null, submit: true, changes: { "README.md": requestId },
    });
    expect((await write(draftA.workspaceId, "version-a")).status).toBe("committed");
    const competing = await write(draftB.workspaceId, "version-b");
    expect(competing.status).toBe("conflict");
    await page.setViewport({ width: 1366, height: 800 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".metric-card");
    await page.click('[aria-label="打开厂长副驾"]');
    await page.click(".session-picker");
    await page.waitForSelector(".session-option span");
    await page.click(".session-option span");
    await page.waitForSelector(".conflict-review form");
    await expectFormFields(page, ".conflict-review form select", 2);
    expect(await page.$(".talk-form")).toBeNull();
    expect(await page.$eval(".conflict-review", el => el.textContent)).toContain(resourceId);
    await page.select('.conflict-review select[aria-label="冲突裁决"]', "adopt");
    expect(await page.$eval(".conflict-review .primary-button", el => (el as HTMLButtonElement).disabled)).toBe(true);
    await page.select('.conflict-review select[aria-label="候选"]', competing.revisionId);
    await page.click(".conflict-review details summary");
    await page.waitForSelector(".conflict-review .control-entry");
    expect(await page.$eval(".conflict-review .control-entry",el=>el.textContent)).toContain("README.md");
    await page.click(".conflict-review .control-entry details summary");
    await page.waitForSelector(".conflict-review pre");
    const differences=await page.$eval(".conflict-review .control-entry",node=>node.textContent);
    expect(differences).toContain("− version-a");
    expect(differences).toContain("+ version-b");
    const decided = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/decide"));
    await page.click(".conflict-review .primary-button");
    const response = await decided;
    expect(response.ok()).toBe(true);
    expect(JSON.parse(response.request().postData()!)).toMatchObject({ decision: "adopt", candidate: competing.revisionId });
    await page.waitForSelector(".conflict-review form", { hidden: true });
    expect(await page.$eval(".conflict-review", el => el.textContent)).toContain(competing.revisionId);
  }));

  test("Foreman keeps factory history, drafts and live replies across workarea navigation", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const { id: inboxId } = app.store.enqueueForemanTalk({ body: "准备采集任务" }, true).envelope;
    expect(app.store.claimForemanMessage(inboxId)?.status).toBe("claimed");
    const system = app.store.createBusinessSystem({ name: "主题采集" });
    app.store.createIntake({ business_system_id: system.id, name: "主题采集项目" });
    const turn = `.talk-turn[data-inbox-id="${inboxId}"]`;
    const composer = ".talk-form textarea";
    const draft = () => page.$eval(composer, el => (el as HTMLTextAreaElement).value);
    await enableForemanComposer(page, app);
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".workarea-row");
    await page.click('[aria-label="打开厂长副驾"]');
    await page.waitForSelector(`${turn}[data-turn-status="claimed"]`);
    app.events.publish("foreman.reply.delta", { inboxId, text: "开始采集" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("开始采集"), {}, turn);
    await page.type(composer, "export CSV");
    await page.click(".workarea-row");
    await page.waitForSelector(".workarea-compose-page .compose-head-context");
    expect(await draft()).toBe("export CSV");
    expect(await page.$eval(turn, el => el.getAttribute("data-turn-status"))).toBe("claimed");
    expect(await page.$eval(turn, el => el.textContent)).toContain("开始采集");
    app.events.publish("foreman.reply.delta", { inboxId, text: "，已就绪" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("开始采集，已就绪"), {}, turn);
    const tool = { inboxId, toolName: "exec_command", toolCallId: "call-1" };
    const toolStatus = `${turn} .foreman-timeline-tool .trace-status`;
    app.events.publish("foreman.session.tool.started", { ...tool, toolStatus: "in_progress" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent === "执行中", {}, toolStatus);
    app.events.publish("foreman.session.tool.finished", { ...tool, toolStatus: "completed" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent === "已完成", {}, toolStatus);
    app.events.publish("foreman.mailbox.op", { inboxId, op: "project.register", effect: "written", ok: true });
    for (const event of app.store.finishForemanTurn(inboxId, { reply: { body: "开始采集，已就绪", metadata: {} } })) {
      app.events.notifyCommitted(event);
    }
    await page.waitForSelector(`${turn}[data-turn-status="done"]`);
    await page.click(".foreman-history-toggle");
    const row = `.foreman-history-row[data-inbox-id="${inboxId}"]`;
    await page.waitForSelector(row);
    await page.click(row);
    await page.waitForSelector(".foreman-history-navigation");
    await page.waitForSelector(`${turn} .foreman-timeline-traces`);
    expect(await page.$eval(turn, el => el.textContent)).toContain("project.register");
    expect(await page.$$eval(toolStatus, nodes => nodes.map(node => node.textContent))).toEqual(["已完成"]);
    expect(await page.$eval(`${turn} .foreman-timeline-mailbox .trace-status`, el => el.textContent)).toBe("已写入");
    const sent = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(".talk-form .composer-submit");
    const response = await sent;
    expect(response.ok()).toBe(true);
    const posted = JSON.parse(response.request().postData()!);
    expect(posted).toMatchObject({ text: "export CSV", append_to_inbox_id: inboxId });
    expect(posted.business_system_id).toBeUndefined();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".talk-form textarea")?.value === "");
    await page.type(composer, "next draft");
    await page.click(".workarea-compose-page .compose-head .text-button");
    await page.waitForSelector(".factory-compose-page");
    expect(await draft()).toBe("next draft");
    expect(await page.$(".foreman-history-navigation")).not.toBeNull();
    expect(await page.$eval(turn, el => el.textContent)).toContain("export CSV");
  }));

  test("workarea title adds the current unit to the Foreman draft once without sending", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const system = app.store.createBusinessSystem({ name: "主题采集" });
    app.store.createIntake({ business_system_id: system.id, name: "采集项目" });
    await enableForemanComposer(page, app);
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".workarea-row");
    await page.click(".workarea-row");
    await page.waitForSelector(".workarea-compose-page .compose-head-context");
    const mention = ".workarea-compose-page .compose-head .ask-foreman-btn";
    for (const width of [390, 1440]) {
      await page.setViewport({ width, height: 900 });
      const position = await page.$eval(".workarea-compose-page .compose-head", head => {
        const at = head.querySelector(".ask-foreman-btn")!.getBoundingClientRect();
        const title = head.querySelector("h1")!.getBoundingClientRect();
        const back = head.querySelector(".text-button")!;
        const edge = document.elementFromPoint(at.left + at.width / 2, back.getBoundingClientRect().bottom - 1);
        return { leftGap: title.left - at.right, topOffset: at.top - title.top, height: at.height, backReachable: back.contains(edge) };
      });
      expect(position.leftGap).toBeGreaterThanOrEqual(0);
      expect(Math.abs(position.topOffset)).toBeLessThan(position.height / 2);
      expect(position.backReachable).toBe(true);
    }
    let posts = 0;
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/web/talk") posts++;
    });
    await page.click(mention);
    await page.waitForSelector(".talk-form .reference-chip-label");
    await page.type(".talk-form textarea", "check output");
    await page.click(mention);
    expect(await page.$$eval(".talk-form .reference-chip-label", labels => labels.map(el => el.textContent))).toEqual([system.name]);
    expect(await page.$eval(".talk-form textarea", el => (el as HTMLTextAreaElement).value)).toBe("check output");
    expect(posts).toBe(0);
    await page.click(".workarea-compose-page .compose-head .text-button");
    await page.waitForSelector(".factory-compose-page");
    expect(await page.$(".factory-compose-page .compose-head .ask-foreman-btn")).toBeNull();
    const sent = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(".talk-form .composer-submit");
    const response = await sent;
    expect(response.ok()).toBe(true);
    expect(JSON.parse(response.request().postData()!)).toMatchObject({
      text: "check output", business_system_id: system.id,
      references: [{ kind: "workarea", id: system.id, label: system.name, businessSystemId: system.id }],
    });
    expect(posts).toBe(1);
  }));

  test("Foreman sends from a workarea and receives its live reply once in the shared factory conversation", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const system = app.store.createBusinessSystem({ name: "导出记录" });
    app.store.createIntake({ business_system_id: system.id, name: "导出项目" });
    await enableForemanComposer(page, app);
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".workarea-row");
    await page.click(".workarea-row");
    await page.waitForSelector(".workarea-compose-page .compose-head-context");
    await page.click('[aria-label="打开厂长副驾"]');
    await page.type(".talk-form textarea", "export records");
    const sent = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(".talk-form .composer-submit");
    const response = await sent;
    expect(response.ok()).toBe(true);
    expect(JSON.parse(response.request().postData()!)).toMatchObject({ business_system_id: system.id });
    const { foremanTurn: { id: inboxId } } = await response.json();
    const turn = `.talk-turn[data-inbox-id="${inboxId}"]`;
    await page.waitForSelector(turn);
    app.events.publish("foreman.reply.delta", { inboxId, text: "导出准备中" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("导出准备中"), {}, turn);
    await page.click(".workarea-compose-page .compose-head .text-button");
    await page.waitForSelector(".factory-compose-page");
    app.events.publish("foreman.reply.delta", { inboxId, text: "，请稍候" });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("导出准备中，请稍候"), {}, turn);
    expect(await page.$eval(turn, el => el.textContent?.match(/导出准备中/g)?.length)).toBe(1);
    expect(await page.$eval(turn, el => el.textContent)).toContain("export records");
  }));

  test("Foreman pause and resume survive navigation while the event stream is offline", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const { id } = app.store.enqueueForemanTalk({ body: "保留队列中的任务" }, true).envelope;
    const system = app.store.createBusinessSystem({ name: "离线操作" });
    app.store.createIntake({ business_system_id: system.id, name: "操作项目" });
    const turn = `.talk-turn[data-inbox-id="${id}"]`;
    let releaseResume!: () => void;
    let requestStarted!: () => void;
    const resume = new Promise<void>(resolve => { releaseResume = resolve; });
    const pending = new Promise<void>(resolve => { requestStarted = resolve; });
    let unitLoads = 0;
    await page.setRequestInterception(true);
    page.on("request", async request => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === "/api/v1/events") return request.respond({ status: 503 });
      if (pathname === "/api/web/bootstrap" && searchParams.has("business_system_id")) unitLoads++;
      if (pathname.endsWith(`/${id}/resume`)) {
        requestStarted();
        await resume;
      }
      return request.continue();
    });
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".workarea-row");
    await page.click(".workarea-row");
    await page.waitForSelector(".workarea-compose-page .compose-head-context");
    await page.click('[aria-label="打开厂长副驾"]');
    const act = (label: string) => page.$eval(turn, (el, name) => {
      const button = [...el.querySelectorAll("button")].find(item => item.textContent === name);
      if (!button || button.disabled) throw new Error("missing control " + name);
      button.click();
    }, label);
    await page.waitForSelector(`${turn}[data-turn-status="queued"]`);
    await act("暂停会话");
    await page.waitForSelector(`${turn}[data-turn-status="paused"]`);
    expect(app.store.getForemanMessage(id)?.status).toBe("paused");
    const footer = () => page.$eval(`${turn} .talk-turn-footer`, el => el.textContent ?? "");
    expect(await footer()).not.toContain("paused");
    expect((await footer()).match(/已暂停/g)).toHaveLength(1);
    await act("继续会话");
    await pending;
    await page.click(".workarea-compose-page .compose-head .text-button");
    await page.waitForSelector(".factory-compose-page");
    releaseResume();
    await page.waitForSelector(`${turn}[data-turn-status="queued"]`);
    expect(app.store.getForemanMessage(id)?.status).toBe("queued");
    expect(await footer()).toContain("已继续会话");
    expect(await page.$(".factory-compose-page")).not.toBeNull();
    expect(unitLoads).toBe(1);
  }));

  test("Foreman history reopens one conversation inline and new sessions stay empty after reload", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const enqueue = (body: string) => app.store.enqueueForemanTalk({ body }, true).envelope.id;
    const finish = (id: string, body: string) => {
      expect(app.store.claimForemanMessage(id)?.status).toBe("claimed");
      const events = app.store.finishForemanTurn(id, { reply: { body, metadata: {} } });
      for (const event of events) app.events.notifyCommitted(event);
    };
    const completed = enqueue("整理昨日交付");
    finish(completed, "昨日交付已整理。");
    const queued = enqueue("统计今日产量");
    const cancelled = enqueue("取消的报表");
    expect(app.foreman.cancel(cancelled).cancelled).toBe(true);

    await enableForemanComposer(page, app);
    const toggle = ".global-foreman-overlay .foreman-history-toggle";
    const list = ".global-foreman-overlay .foreman-history-list";
    const row = (id: string) => `${list} button.foreman-history-row[data-inbox-id="${id}"]`;
    const turns = ".global-foreman-overlay .talk-list .talk-turn";
    const openDock = async () => {
      await page.waitForSelector(".metric-card");
      await page.click('[aria-label="打开厂长副驾"]');
      await page.waitForSelector(toggle, { visible: true });
    };
    const selectCompleted = async () => {
      await page.click(toggle);
      for (const id of [completed, queued, cancelled]) await page.waitForSelector(row(id));
      expect(await page.$('[role="dialog"], [aria-modal="true"]')).toBeNull();
      await page.click(row(completed));
      await page.waitForFunction((selector, id) => {
        const groups = document.querySelectorAll(selector);
        return groups.length === 1 && groups[0].getAttribute("data-inbox-id") === id &&
          groups[0].textContent?.includes("昨日交付已整理。");
      }, {}, turns, completed);
    };
    await page.setViewport({ width: 1366, height: 768 });
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openDock();
    expect(await page.$eval(toggle, button => button.textContent)).toContain("历史对话");
    expect(await page.$eval(".foreman-panel-head-actions", head => head.textContent)).not.toMatch(/清空消息|查看已取消的会话/);
    await selectCompleted();
    expect(await page.$$eval(turns + " .talk-message.human .talk-message-copy", buttons => buttons.length)).toBe(1);
    expect(await page.$$eval(turns + " .talk-message.agent .talk-message-copy", buttons =>
      buttons.map(button => button.closest(".foreman-timeline-output") !== null))).toEqual([true]);
    expect(await page.$(turns + " .talk-message.agent > .talk-message-actions")).toBeNull();
    // Install the test clipboard in the application's JS world, separate from the browser driver's context.
    await page.addScriptTag({ content: `Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async body => { document.body.dataset.copied = body; }
    } });` });
    await page.$eval(turns + " .foreman-output-actions .talk-message-copy", button => (button as HTMLButtonElement).click());
    expect(await page.evaluate(() => document.body.dataset.copied)).toBe("昨日交付已整理。");
    await page.type(".talk-form textarea", "export CSV");
    const sent = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/web/talk");
    await page.click(".talk-form .composer-submit");
    const response = await sent;
    expect(response.ok()).toBe(true);
    expect(JSON.parse(response.request().postData()!)).toMatchObject({ text: "export CSV", append_to_inbox_id: completed });
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("export CSV"), {}, turns);

    await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".foreman-panel-head-actions button"))
      .some(button => button.textContent === "新建会话" && !button.disabled));
    const reset = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/foreman/sessions/reset");
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".foreman-panel-head-actions button"))
      .find(button => button.textContent === "新建会话")!.click());
    expect((await reset).ok()).toBe(true);
    await page.waitForSelector(turns, { hidden: true });
    expect(await page.$(".composer-append-state, .foreman-running-sessions")).toBeNull();
    expect(app.store.getForemanMessage(queued)?.status).toBe("queued");
    finish(queued, "新建会话后才到达的回复");
    await page.reload({ waitUntil: "domcontentloaded" });
    await openDock();
    expect(await page.$(turns)).toBeNull();
    await selectCompleted();
    expect(await page.$eval(turns, group => group.textContent)).toContain("export CSV");
  }));

  test("Harness card switches saved keys and delegates the Foreman key to one Operator", { timeout: 45_000 }, () => withPage(async (page, url, app) => {
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await app.fetch(new Request(new URL(path, url), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      expect(response.ok).toBe(true);
      return response;
    };
    const connection = { runtime: "codex", model: "fixture-model", base_url: "https://fixture.example/v1" };
    const operator = { ...connection, role: "operator" };
    const target = "operator:codex:collector";
    const configure = (profile: Record<string, unknown>) => post("/api/web/harnesses/configure", {
      ...operator, execution_mode: "native_host", ...profile,
    });
    await configure({ role: "foreman", api_key: "fixture-foreman-key" });
    await configure({ api_key: "fixture-operator-key", model: "shared-model" });
    await configure({ profile_id: target });
    const profile = (id: string) => app.store.listHarnessProfiles().find(item => item.id === id)!;
    const shared = profile("operator:codex");
    expect(shared.secretRef).toBeTruthy();
    const system = app.store.createBusinessSystem({ name: "主题采集" });
    const unit = app.store.createBusinessUnit({ id: "collector", businessSystemId: system.id, kind: "operator",
      name: "采集员", harnessRuntime: connection.runtime, profileId: target, status: "ready", metadata: {} });

    const card = '.action-modal [data-card-kind="harness_credential"]';
    const select = card + " select";
    const input = card + ' input[name="project-secret-value"]';
    const address = card + ' input[name="project-service-base-url"]';
    const open = async (profile_id: string) => {
      const prompt = await post("/api/v1/harnesses/credential-prompts", { ...operator, profile_id });
      const { id } = await prompt.json() as { id: string };
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(select, { visible: true });
      expect(await page.$eval(card + " .passive-card-summary", el => el.textContent)).toContain(profile_id);
      return id;
    };
    const submit = async (id: string) => {
      const sent = page.waitForResponse(res => new URL(res.url()).pathname === `/api/v1/human-actions/${id}/answer`);
      await page.click(card + " .primary-button");
      const response = await sent;
      expect(response.ok()).toBe(true);
      const { answer } = JSON.parse(response.request().postData()!);
      expect(answer).not.toHaveProperty("value");
      await page.waitForSelector(card, { hidden: true });
      return answer;
    };
    await page.setViewport({ width: 1366, height: 768 });
    const copy = "operator:codex:review";
    const first = await open(copy);
    await page.type(input, "discard-this-key");
    await page.select(select, shared.id);
    expect(await page.$(input)).toBeNull();
    expect(await page.$eval(address, el => (el as HTMLInputElement).readOnly)).toBe(true);
    await page.select(select, "");
    expect(await page.$eval(input, el => (el as HTMLInputElement).value)).toBe("");
    expect(await page.$eval(address, el => (el as HTMLInputElement).readOnly)).toBe(false);
    await page.select(select, shared.id);
    expect(await submit(first)).toMatchObject({ api_key_profile_id: shared.id, model: connection.model, base_url: connection.base_url });
    expect(profile(copy).secretRef).toBe(shared.secretRef);

    const second = await open(target);
    const grant = await page.$eval(select, el => Array.from((el as HTMLSelectElement).options)
      .find(option => option.text.includes("授权厂长 Key") && option.text.includes("采集员"))?.value);
    expect(grant).toBeTruthy();
    await page.select(select, grant!);
    expect(await page.$(input)).toBeNull();
    expect(await page.$$eval(card + " .config-grid input", inputs => inputs.map(el => (el as HTMLInputElement).readOnly))).toEqual([true, true]);
    expect(await page.$eval(card + " .primary-button", el => el.textContent)).toContain("授权给指定 Operator");
    expect(await submit(second)).toMatchObject({ api_key_profile_id: "foreman:codex", model: connection.model,
      base_url: connection.base_url, delegate_unit_id: unit.id, delegate_profile_id: target });
    expect(app.store.getPlatformRecord(operatorCredentialKey(target))?.value).toMatchObject({
      status: "active", systemId: system.id, unitId: unit.id, profileId: target, sourceProfileId: "foreman:codex",
    });
    expect(profile(target).secretRef).toBeUndefined();
    expect(profile(shared.id)).toEqual(shared);
  }));

  test("closing Foreman settings preserves the runtime draft without opening chat", { timeout: 45_000 }, () => withPage(async (page, url) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openSidebar(page);
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".sidebar .nav-item"))
      .find(button => button.textContent?.includes("设置"))!.click());
    await page.waitForSelector("#runtime-provider");
    const draft = await page.evaluate(() =>
      document.querySelector<HTMLSelectElement>("#runtime-provider")?.value === "kiri" ? "podman" : "kiri");
    await page.select("#runtime-provider", draft);
    await page.waitForSelector("#runtime-engine-path");
    await page.evaluate(() => Array.from(document.querySelectorAll<HTMLButtonElement>(".runtime-settings button"))
      .find(button => button.textContent === "编辑厂长参数")!.click());
    const close = '[aria-label="关闭 Harness 配置"]';
    await page.waitForSelector(close);
    expect(await page.evaluate(() => document.querySelector(".settings-harness-overlay h2")?.textContent)).toBe("配置厂长 Harness");
    await page.click(close);
    await page.waitForSelector(close, { hidden: true });
    expect(await page.evaluate(() => document.querySelector<HTMLSelectElement>("#runtime-provider")?.value)).toBe(draft);
    expect(await page.$("#global-foreman-panel")).toBeNull();
  }));
}
