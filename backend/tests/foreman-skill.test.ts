import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { foremanQuestionFromSignal, openForemanMailbox } from "../src/foreman-mailbox";
import { platformPromptFiles, writePlatformContract } from "../src/platform-contract";
import { promptText } from "../src/prompt-catalog";

test("stages the Foreman skill index, fragments and mailbox helper only for Foreman", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-skill-"));
  try {
    const foreman = writePlatformContract(join(root, "foreman"), "foreman", "en-US");
    expect(existsSync(join(foreman, "contract", "foreman", "index.md"))).toBe(true);
    expect(readFileSync(join(foreman, "contract", "foreman", "mailbox.md"), "utf8")).toContain('"id":"r-<32 lowercase hex>"');
    expect(readFileSync(join(foreman, "contract", "foreman", "research.md"), "utf8")).toContain("is optional");
    expect(readFileSync(join(foreman, "contract", "foreman", "research.md"), "utf8")).toContain("Do not send a Markdown link");
    expect(readFileSync(join(foreman, "foreman-mailbox.mjs"), "utf8")).toContain("JSON.stringify({ id, op, args })");
    const business = readFileSync(join(foreman, "contract", "foreman", "business.md"), "utf8");
    expect(business).toContain("Do not poll business.run.show");
    expect(business).toMatch(/frozenPrimaryMachineId.*business\.run\.rebuild.*RUN_REBUILD_UNSAFE/);
    expect(business).toMatch(/platform\.credential\.prompt.*profileId/);
    expect(business).toMatch(/browser\.authorization\.request.*already creates/);
    expect(business).toMatch(/browser\.authorization\.start.*mode=web.*accountName/);
    const chinese = platformPromptFiles("foreman", "zh-CN")["contract/foreman/business.md"];
    for (const guide of [business, chinese]) {
      for (const field of ["frozenDesign", "evidence.items", "BROWSER_SESSION_UNAVAILABLE", "failurePolicy", "changeNote"]) {
        expect(guide).toContain(field);
      }
    }
    for (const guide of [business, chinese, ...(["en-US", "zh-CN"] as const).flatMap(locale =>
      [promptText(locale, "foreman.nativeBusinessContract"), promptText(locale, "foreman.businessSequence")])]) {
      expect(guide).toMatch(/preferredMode=hybrid.*deterministicInput=true.*preferredMode=agent.*agentOnlyReason/);
    }
    for (const guide of [business, chinese, promptText("en-US", "foreman.nativeBusinessContract"), promptText("zh-CN", "foreman.nativeBusinessContract")]) {
      expect(guide).toMatch(/systemInputs.*inputs.*schema\.type=string/);
      expect(guide).toMatch(/inputMode=manual.*inputMode=material.*parameters.*materialInputs/);
      expect(guide).toMatch(/business\.graph[^.。]*business\.run\.parameters.*parameters.*key.*type.*required/);
      expect(guide).toMatch(/declared=true.*(?:neither manual entry nor fulfillment of required materials|不能证明可手填或必需物料已满足)/);
    }

    const operator = writePlatformContract(join(root, "operator"), "operator");
    expect(existsSync(join(operator, "contract", "foreman"))).toBe(false);
    expect(existsSync(join(operator, "foreman-mailbox.mjs"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mounted MAO role files match the evaluation context in both prompt locales", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-role-files-"));
  try {
    for (const role of ["foreman", "operator", "script"] as const) {
      for (const locale of ["zh-CN", "en-US"] as const) {
        const directory = writePlatformContract(join(root, role, locale), role, locale);
        const files = platformPromptFiles(role, locale);
        for (const [path, contents] of Object.entries(files)) {
          expect(readFileSync(join(directory, path), "utf8")).toBe(contents);
          expect(contents).not.toContain("{{");
          expect(/\p{Script=Han}/u.test(contents)).toBe(locale === "zh-CN");
        }
        expect(files["AGENTS.md"]).toContain(role);
        expect(files["contract/machines.md"]).toContain("browser.session.");
        expect(existsSync(join(directory, "foreman-mailbox.mjs"))).toBe(role === "foreman");
        expect(existsSync(join(directory, "machine.mjs"))).toBe(role !== "foreman");
        expect(existsSync(join(directory, "contract", "foreman"))).toBe(role === "foreman");
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Foreman mailbox helper uses the exact id/op protocol and reads its receipt", async () => {
  const mailbox = openForemanMailbox({
    inboxId: "helper-test", systems: new Set(), projectSystem: () => undefined,
    diagnostics: () => ({ permissionMode: "default", failures: [] }),
  }, async () => { throw new Error("helper test must not call business HTTP"); });
  try {
    const helper = join(import.meta.dir, "../src/foreman-mailbox-client.mjs");
    const child = Bun.spawn([process.execPath, helper, "foreman.diagnostics.get", "{}"], {
      env: { ...process.env, MAO_FOREMAN_MAILBOX: mailbox.root }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect(exit).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, result: { permissionMode: "default" } });
  } finally {
    await mailbox.stop();
    mailbox.remove();
  }
});

test("local project requests require an explicit upload input without choices or operator linkage", () => {
  const request = { kind: "question", summary: "请提供原始脚本", input: "project_upload", requestId: "scripts" };
  expect(foremanQuestionFromSignal(request)).toEqual({ summary: request.summary, input: request.input,
    requestId: request.requestId, options: [], allowCustomInput: false });
  for (const extra of [{ input: "folder" }, { allow_custom: true }, { signalId: "signal" }, { decisionKey: "choice" },
    { options: [{ value: "one", label: "一个" }] }]) {
    expect(foremanQuestionFromSignal({ ...request, ...extra })).toBeUndefined();
  }
  expect(foremanQuestionFromSignal({ kind: "question", summary: "上传本地项目" })).toBeUndefined();
});

test("the Foreman mailbox accepts structured operator questions and unwraps nested signal metadata", async () => {
  let question: unknown;
  let accepted = false;
  const mailbox = openForemanMailbox({
    inboxId: "question-test", systems: new Set(), projectSystem: () => undefined, ownsClaim: () => true,
    onQuestion: (value) => { question = value; },
    onQuestionAccepted: () => { accepted = true; },
  }, async () => { throw new Error("question test must not call business HTTP"); });
  try {
    const id = "r-" + "1".repeat(32);
    const request = join(mailbox.root, "requests", `${id}.json`);
    await Bun.write(`${request}.part`, JSON.stringify({ id, op: "operator.signal", args: {
      kind: "question", summary: "选择范围", detail: "请选择首期范围。",
      options: [{ value: "mvp", label: "可运行 MVP" }, { value: "production", label: "端到端生产" }],
    } }));
    renameSync(`${request}.part`, request);
    const response = join(mailbox.root, "responses", `${id}.json`);
    for (let attempt = 0; attempt < 100 && !existsSync(response); attempt++) await new Promise((done) => setTimeout(done, 10));
    expect(JSON.parse(await Bun.file(response).text())).toMatchObject({ ok: true, result: { accepted: true, paused: true } });
    expect(question).toEqual({ summary: "选择范围", detail: "请选择首期范围。", options: [
      { value: "mvp", label: "可运行 MVP" }, { value: "production", label: "端到端生产" },
    ] });
    expect(accepted).toBe(true);
    expect(foremanQuestionFromSignal({ type: "operator.signal", metadata: {
      kind: "question", summary: "嵌套问题", options: [{ value: "one", label: "一个" }],
    }})).toEqual({ summary: "嵌套问题", options: [{ value: "one", label: "一个" }] });
  } finally {
    await mailbox.stop();
    mailbox.remove();
  }
});
