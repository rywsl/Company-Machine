import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { foremanQuestionFromSignal, openForemanMailbox } from "../src/foreman-mailbox";
import { platformPromptFiles, writePlatformContract } from "../src/platform-contract";
import { promptText } from "../src/prompt-catalog";
import { composeForemanTask, composeOperatorTask, effectiveOperatorRequirements, foremanContract, operatorContract } from "../src/prompt-composition";
import { locales } from "../../shared/locales";
import { renderPrompt } from "../src/prompt-library";

test("only explicit Operator revisions replace initial project instructions for a production dispatch", () => {
  const initial = "old-list-only";
  const current = "read-relevant-comments";
  const runtimeRevision = { configuration: { requirements: current } };
  expect(effectiveOperatorRequirements(initial, runtimeRevision)).toBe(current);
  for (const requirements of ["  ", null, false, ["other"]]) {
    expect(effectiveOperatorRequirements(initial, { configuration: { requirements } })).toBe(initial);
  }
  for (const locale of ["zh-CN", "en-US"] as const) {
    const input = { developer: false, runId: "r", operator: "O", projectId: "p", requirements: initial };
    const original = composeOperatorTask(locale, { ...input, context: {
      machineRevision: runtimeRevision, productionTask: { inputs: ["requirements=untrusted"] },
    } });
    expect(original).toContain(initial);
    const updated = composeOperatorTask(locale, { ...input, context: {
      runtimeRevision, productionTask: { contract: { purpose: "frozen-purpose" } },
    } });
    expect(updated).toContain(current);
    expect(updated).toContain("frozen-purpose");
    expect(updated).not.toContain(initial);
    expect(composeOperatorTask(locale, { ...input, developer: true, context: { runtimeRevision } })).toContain(initial);
  }
});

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

test("mounted MAO role files match the evaluation context in all nine prompt locales", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-role-files-"));
  try {
    for (const role of ["foreman", "operator", "script"] as const) {
      const english = platformPromptFiles(role, "en-US");
      for (const locale of locales) {
        const directory = writePlatformContract(join(root, role, locale), role, locale);
        const files = platformPromptFiles(role, locale);
        for (const [path, contents] of Object.entries(files)) {
          expect(readFileSync(join(directory, path), "utf8")).toBe(contents);
          expect(contents).not.toContain("{{");
          if (locale !== "en-US") expect(contents).not.toBe(english[path]);
          if (locale === "ja-JP") expect(contents).toMatch(/[\p{Script=Hiragana}\p{Script=Katakana}]/u);
          else expect(/\p{Script=Han}/u.test(contents)).toBe(locale === "zh-CN");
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

test("unit contracts reach Foreman design and Operator execution in both locales without expanding read-only authority", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-unit-contract-"));
  try {
    for (const locale of ["zh-CN", "en-US"] as const) {
      const zh = locale === "zh-CN";
      const shared = renderPrompt("shared.work-contract", locale);
      expect(shared).toContain("productionTask.contract");
      expect(shared).toContain(zh ? "一次低影响只读检查" : "one low-impact read-only check");
      expect(shared).toContain(zh ? "立即停止访问" : "Stop access on real restrictions");
      const facts = { mailbox: true, mounted: true, container: false, intake: true, authored: true, development: false };
      const execute = foremanContract(locale, { ...facts, mode: "execute" });
      expect(execute).toContain("contract/foreman/business.md");
      expect(execute).toContain(zh ? "新建或修改工位" : "new or revised units");
      const files = platformPromptFiles("foreman", locale);
      const native = foremanContract(locale, { ...facts, mode: "execute", mailbox: false, mounted: false });
      for (const guide of [native, files["contract/foreman/business.md"]]) {
        expect(guide).toContain(shared);
        expect(guide).toContain("operatorInstructions");
        expect(guide).toContain("configuration.requirements");
        expect(guide).toContain("$preview");
        expect(guide).toMatch(/preferredMode=agent.*agentOnlyReason/);
        expect(guide).toMatch(/evidence\.browser\.directory.*evidence\.browser\.page.*status.*error/);
        expect(guide).toContain(zh ? "字段缺失不能证明未访问" : "Missing fields cannot prove no access");
      }
      const plan = foremanContract(locale, { ...facts, mode: "plan" });
      expect(plan).toContain(zh ? "只读" : "read-only");
      expect(plan).toContain(zh ? "小样验证" : "samples");
      expect(plan).toContain("<proposed_plan>");
      const result = foremanContract(locale, { ...facts, mode: "result" });
      expect(result).not.toContain("contract/foreman/business.md");
      for (const guide of [plan, result, files["contract/foreman/research.md"]]) expect(guide).not.toContain(shared);
      const operator = operatorContract(locale, { mode: "production", mailbox: true, machines: true, skills: true,
        pinned: false, trial: false, feedback: false, resuming: false });
      expect(operator).toContain("productionTask.runOrigin");
      expect(operator).toContain("contract/machines.md");
      expect(operator).toContain("execution.deliveryBy=script");
      const directory = writePlatformContract(join(root, locale), "operator", locale);
      const machines = readFileSync(join(directory, "contract", "machines.md"), "utf8");
      expect(machines).toContain(shared);
      expect(machines).toContain("healthRuleConfigured");
      for (const guide of [files["contract/foreman/business.md"], renderPrompt("foreman.external-skill", locale)]) {
        expect(guide).toContain("browser.authorization.list");
        expect(guide).toContain("browser.authorization.health");
        expect(guide).toContain("operatorInstructions");
      }
      expect(files["contract/foreman/business.md"]).toMatch(/projectId.*authorizationId.*operation.*pathPrefix.*selector.*exactText/);
      for (const limited of [plan, result]) expect(limited).not.toContain("browser.authorization.health");
      expect(machines).toMatch(/kind=independent.*trigger=web.*retry.*rebuild.*verification.*unknown/);
      expect(machines).toMatch(/createBrowseReview\(\{scope,checkpoint\}\).*review\.offer.*review\.duplicates\(\).*review\.choose\(id, reason, parentId\).*review\.revisit\(item, reason\).*review\.checkpoint\(\)/);
      expect(machines).toContain("status=waiting_human");
      expect(machines).toMatch(/status=available.*sessionId.*reauthorize:true/);
      expect(readFileSync(join(directory, "machine.mjs"), "utf8")).toContain("export function createBrowseReview");
      expect(files["contract/skills.md"]).toContain("createBrowseReview");
      expect(renderPrompt("foreman.external-skill", locale)).toContain("evidence.browser.page");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("site analysis preserves Operator choice over discussions, counterevidence and private automation", () => {
  for (const locale of ["zh-CN", "en-US"] as const) {
    const zh = locale === "zh-CN";
    const foreman = platformPromptFiles("foreman", locale);
    const operator = platformPromptFiles("operator", locale);
    const files = [foreman["contract/foreman/business.md"], promptText(locale, "foreman.nativeBusinessContract"),
      renderPrompt("foreman.external-skill", locale), operator["contract/machines.md"], operator["contract/skills.md"]];
    const production = operatorContract(locale, { mode: "production", mailbox: true, machines: true, skills: true,
      pinned: true, trial: false, feedback: false, resuming: false, execution: { nextAction: "choose" } });
    // The business supplies its policy. Applying an incompatible policy from another unit would change the result.
    const site = zh
      ? "同页可多选、全选或跳过。核实正文、评论与回复，追查反证。搜索摘要、记忆和拼接的链接不能代替原页。排查来源错配和错误父项。禁止按排名、分数隐藏材料。交付数量不是阅读上限。"
      : "Choose any items, including all or none. Verify posts, comments and replies and seek counterevidence. Search snippets, memory and guessed links cannot establish page contents. Check mismatched sources and incorrect parents. Never gate reading by rank, score or popularity. Output counts never cap reading.";
    const inventory = zh ? "按库存排名只保留第一项，数量为零也入账。" : "Keep only the first ranked item and post zero counts.";
    const dispatch = (requirements: string) => composeOperatorTask(locale, {
      developer: false, runId: "r", operator: "O", projectId: "p", requirements: "superseded",
      context: { runtimeRevision: { configuration: { requirements } },
        productionTask: { contract: { purpose: "record", design: { validation: "verify-receipt" } } } },
    });
    const role = { mailbox: true, mounted: true, container: false, intake: true, authored: true, development: false };
    const defaults = [production, ...files, ...Object.values(operator), ...Object.values(foreman),
      ...(["plan", "result", "execute"] as const).map(mode => foremanContract(locale, { ...role, mode }))];
    const unrelated = dispatch(inventory);
    expect(unrelated).toContain(inventory);
    expect(unrelated).not.toContain("superseded");
    for (const guide of [...defaults, unrelated]) {
      expect(guide).not.toMatch(/网站分析|选读|评论[与和]回复|阅读上限|按排名、分数|反证|site analy[sz]|comments and replies|counterevidence|gate reading|output counts never cap/i);
      expect(guide).not.toMatch(/选一条再|每次选一条|再次选择前|choose one (relevant )?item|selects one|[Oo]ffer .*before choosing another/);
    }
    for (const task of [composeForemanTask(locale, { current: site }), dispatch(site)]) {
      expect(task).toContain(site);
      expect(task).not.toContain(inventory);
      expect(task).toContain(zh ? "同页可多选、全选或跳过" : "including all or none");
      expect(task).toContain(zh ? "来源错配和错误父项" : "mismatched sources and incorrect parents");
      expect(task).toContain(zh ? "搜索摘要、记忆和拼接的链接不能代替原页" : "Search snippets, memory and guessed links");
      expect(task).toContain(zh ? "评论与回复" : "comments and replies");
      expect(task).toContain(zh ? "反证" : "counterevidence");
      expect(task).toContain(zh ? "交付数量不是阅读上限" : "Output counts never cap reading");
      expect(task).toContain(zh ? "禁止按排名、分数" : "Never gate reading by rank, score");
    }
    expect(dispatch(site)).toContain("verify-receipt");
    for (const guide of files) expect(guide).toContain(zh ? "断点" : "checkpoints");
    for (const guide of files.slice(0, 3)) {
      expect(guide).toContain(zh ? "Operator 操作要求" : "Operator instructions");
      expect(guide).toContain(zh ? "私有脚本和技能" : "private scripts and skills");
      expect(guide).toContain(zh ? "隔离试用" : "isolated trials");
    }
    expect(operator["contract/machines.md"]).toContain(zh ? "默认无数量上限" : "no default cap");
    expect(operator["contract/machines.md"]).toMatch(/review\.remaining.*limit:null/);
    expect(operator["contract/machines.md"]).toContain('{"type":"fill","selector":"#search","text":"example"}');
    expect(production).toContain("operator-skills.json");
    expect(production).toContain(zh ? "仅复用匹配的版本" : "before reuse");
    expect(production).toContain(zh ? "私有程序和技能" : "private programs and skills");
    expect(production).toContain(zh ? "开发与审批流程" : "authorized development and approval");
    expect(production).toContain(zh ? "语义判断由 Operator 自主完成" : "Operator retains semantic judgment");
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
