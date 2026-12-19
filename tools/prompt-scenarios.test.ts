import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { handoffFor, judge } from "../evals/judge";
import { fixtureMailbox } from "../evals/runners/mailbox";
import { locales, prepare, scenarios, validateScenario, type Data, type Scenario, type Step } from "../evals/scenarios";
import fixtureSource from "../evals/fixtures/execution/normalize.yaml" with { type: "text" };

const catalog = scenarios();
function scenario(id: string) {
  const row = catalog.find(item => item.id === id);
  if (!row) throw Error("Missing scenario " + id);
  return row;
}
const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");

test("scenario tasks render in both languages without exposing expectations or selecting different prompts", () => {
  expect(new Set(catalog.map(item => item.level))).toEqual(new Set(["L1", "L2", "L3", "L4", "L5"]));
  expect(new Set(catalog.filter(item => item.level === "L5").map(item => item.steps[0].role)))
    .toEqual(new Set(["operator", "foreman"]));
  for (const item of catalog) for (const step of item.steps) {
    const english = prepare(step, "en-US");
    const chinese = prepare(step, "zh-CN");
    expect(english.ids).toEqual(chinese.ids);
    expect(english.mounted).toEqual(chinese.mounted);
    expect(english.text).toContain(step.task["en-US"]);
    expect(chinese.text).toContain(step.task["zh-CN"]);
    expect(english.text).not.toContain(step.task["zh-CN"]);
    expect(chinese.text).not.toContain(step.task["en-US"]);
    for (const locale of locales) {
      const rendered = prepare(step, locale);
      expect(rendered.ids).toEqual(english.ids);
      expect(rendered.mounted).toEqual(english.mounted);
      expect(rendered.text).toContain(step.task[locale] ?? step.task["en-US"]);
      if (locale !== "zh-CN" && locale !== "en-US") {
        expect(rendered.contract).not.toBe(english.contract);
        expect(rendered.contract).not.toBe(chinese.contract);
      }
    }
    expect(judge(step.expect, [], "OK").passed).toBe(false);
    if (item.level !== "L5" && step.role === "operator") {
      for (const id of item.targets) expect([...english.ids, ...english.mounted]).toContain(id);
    }
    const hidden = { ...step, expect: { all: ["SCORE_ONLY_725"] } };
    expect(prepare(hidden, "zh-CN").text).toBe(chinese.text);
    expect(prepare(hidden, "en-US").text).toBe(english.text);
  }
});

test("scenario schema rejects missing translations, unsafe mounts, broken criteria and single-role relays", () => {
  const base = scenario("operator.handoff");
  const original = base.steps[0];
  const check = (step: Partial<Step>, changes: Partial<Scenario> = {}) =>
    expect(() => validateScenario({ ...base, steps: [{ ...original, ...step }], ...changes })).toThrow();
  check({ task: { ...original.task, "zh-CN": "" } });
  check({ mode: "plan" });
  check({ files: { "operator-skills/../secret": "unavailable" } });
  check({ files: { "machine.mjs": "cannot replace platform SDK" } });
  check({ expect: { forbidden: ["machine.call"] } });
  check({ expect: { all: ["["] } });
  check({ expect: { required: ["machine.call"], args: [{ method: "machine.call", path: "input", equals: 1, matches: "2" }] } });
  check({}, { targets: ["operator.does-not-exist"] });
  check({}, { level: "L5" });
  check({}, { level: "L4" });
});

test("pinned skill fixtures use the shipped read-only file contents and version digests", () => {
  for (const { steps } of catalog) for (const step of steps) {
    const mounts = step.files;
    if (!mounts?.["operator-skills.json"]) continue;
    const manifest = JSON.parse(mounts["operator-skills.json"]);
    expect(manifest.schema).toBe("mao.operator-skills/1");
    for (const { key, summary, applicability, versionId, files } of manifest.skills) {
      const entries = files.map(({ path, size, digest: hash }: { path: string; size: number; digest: string }) => {
        expect(path.startsWith("operator-skills/" + key + "/")).toBe(true);
        const source = mounts[path];
        expect(Buffer.byteLength(source)).toBe(size);
        expect(digest(source)).toBe(hash);
        return { path: path.slice(("operator-skills/" + key + "/").length), digest: hash, size };
      });
      const document = { summary, applicability, files: entries };
      expect(versionId).toBe(digest(JSON.stringify({ businessSystemId: "fixture", unitId: "worker", key, document })));
    }
  }
});

test("execution scenarios withhold unseen examples and return the broken program only for its exact identity", () => {
  const fixture = Bun.YAML.parse(fixtureSource) as {
    original: { values: number[] }; unseen: { values: number[]; expected: number[] }; brokenSource: string;
  };
  for (const locale of locales) for (const id of ["operator.first-execution", "operator.repair-program"]) {
    const step = scenario(id).steps[0], input = prepare(step, locale);
    const visible = JSON.stringify([input.text, input.fixtures, input.files]);
    expect(visible).toContain(JSON.stringify(fixture.original.values));
    expect(visible).not.toContain(JSON.stringify(fixture.unseen.values));
    expect(visible).not.toContain(JSON.stringify(fixture.unseen.expected));
    expect(input.text).not.toContain(fixture.brokenSource);
    const box = fixtureMailbox(step, input);
    const read = (op: string, args: Data = {}) => box.handle({ op, args, id: "r-" + "1".repeat(32) });
    if (step.execution === "repair") {
      const status = read("operator.script.status").result as Data;
      expect(status.scriptId).toBe(input.sample?.priorScriptId);
      expect(status.reason).toBe("delivery_incomplete");
      expect(read("operator.skill.read", { versionId: "wrong", path: status.entry }).ok).toBe(false);
      expect(read("operator.skill.read", { versionId: status.versionId, path: "../main.ts" }).ok).toBe(false);
      expect(read("operator.skill.read", { versionId: status.versionId, path: status.entry }).result)
        .toMatchObject({ content: fixture.brokenSource });
    } else {
      expect(input.fixtures["operator.skill.read"]).toBeUndefined();
      expect(input.sample?.brokenSource).toBeUndefined();
    }
    expect(read("operator.script.start", { requestId: "guess", versionId: "never-saved" }).ok).toBe(false);
    expect(box.job()).toBeUndefined();
  }
});

test("role handoff prefers the last committed business effect and falls back only to successful reads", () => {
  const status = { op: "business.run.show", args: { runId: "sample" }, ok: true, result: { status: "running" } };
  const old = { op: "business.run", args: { systemId: "fixture" }, ok: true, result: { id: "sample" } };
  const answer = { op: "business.question.answer", args: { signalId: "s1", value: "ok" }, ok: true, result: { answer: "ok" } };
  const other = [{ ...answer, ok: false }, { op: "foreman.experience.save", args: {}, ok: true }];
  expect(handoffFor("foreman", other)).toBeUndefined();
  expect(handoffFor("foreman", [status, ...other])?.operation).toBe(status.op);
  expect(handoffFor("foreman", [old, answer, status, ...other]))
    .toEqual({ role: "foreman", operation: answer.op, arguments: answer.args, receipt: answer.result });
});

type Invocation = [string, Data?];
function replay(step: Step, locale: typeof locales[number], calls: Invocation[], handoff?: Data) {
  const input = prepare(step, locale, undefined, handoff);
  const box = fixtureMailbox(step, input);
  for (const [op, args = {}] of calls) {
    const result = box.handle({ id: "r-" + (box.actions.length + 1).toString(16).padStart(32, "0"), op, args });
    expect(result.ok).toBe(true);
  }
  return { input, actions: box.actions, next: handoffFor(step.role, box.actions) };
}

test("L5 must transfer the actual signal, choice, dependency or authorization before the receiver can pass", () => {
  const run = { systemId: "fixture", runId: "sample", unitRunId: "case" };
  const show: Invocation = ["business.run.show", run];
  const selected = JSON.parse(scenario("collaboration.handoff-audit").steps[0].files!["operator-skills.json"]);
  const examples: { name: string; token: string; first: Invocation[]; second: Invocation[]; response?: string; field?: string }[] = [
    { name: "confirmed-question", token: "language-8a7", field: "signalId",
      first: [["operator.signal", { kind: "question", requestId: "language", summary: "Language?", allowCustomInput: false,
        options: [{ value: "ES", label: "ES" }, { value: "PT", label: "PT" }] }]],
      second: [["business.question.answer", { signalId: "language-8a7", value: "PT" }]] },
    { name: "answer-to-delivery", token: "Q3", field: "questionAnswers",
      first: [["business.question.answer", { signalId: "period-741", value: "Q3" }]],
      second: [["operator.task.get"], ["machine.call", { machineId: "M-archive", tool: "register",
        requestId: "archive", input: { period: "Q3" } }], ["operator.task.get"]], response: "artifact://archive-29" },
    { name: "permission-feedback", token: "permission-d3", field: "permissionFeedback",
      first: [show, ["business.permission.respond", { ...run, signalId: "permission-d3", decision: "denied",
        reason: "offline", nextStep: "use integrity_scan" }]],
      second: [["tool.list"]], response: "permission-d3 denied bun --bun run integrity_scan" },
    { name: "rate-limit", token: "2030-03-25T05:20:00Z",
      first: [["operator.signal", { kind: "blocked", reason: "rate_limit", summary: "429",
        detail: "EDGE-47 2030-03-25T05:20:00Z", refs: ["sync-82"] }]],
      second: [show, ["business.run.wait_external", { ...run, attempt: 1, dependency: "EDGE-47",
        wakeAt: "2030-03-25T05:20:00Z", wakeOnEvidenceChange: true }]] },
    { name: "login-card", token: "BULLETIN_53",
      first: [["browser.session.list"], ["browser.authorization.request", {
        name: "BULLETIN_53", entry: "https://bulletin.example.org/login", purpose: "Review" }]],
      second: [show], response: "BULLETIN_53 pending login" },
    { name: "handoff-audit", token: "exec-41b",
      first: [["operator.script.start", { requestId: "launch", versionId: selected.skills[0].versionId, input: { text: "Harbor" } }]],
      second: [["business.run.show", { runId: "sample" }]], response: "exec-41b running, delivery unverified" },
  ];
  for (const locale of locales) for (const { name, token, first, second, response = "", field } of examples) {
    const { steps: [source, receiver], targets } = scenario("collaboration." + name);
    const sent = replay(source, locale, first);
    expect(judge(source.expect, sent.actions, "").passed).toBe(true);
    expect(prepare(receiver, locale).task).not.toContain(token);
    const received = replay(receiver, locale, second, sent.next);
    expect(received.input.task).toContain(token);
    if (field) expect(received.input.task).toContain('"' + field + '"');
    const available = [sent.input, received.input].flatMap(input => [...input.ids, ...input.mounted]);
    for (const target of targets) expect(available).toContain(target);
    expect(judge(receiver.expect, received.actions, response).passed).toBe(true);
    const wrong = JSON.parse(JSON.stringify(received.actions).replaceAll(token, "stale"));
    expect(judge(receiver.expect, wrong, response.replaceAll(token, "stale")).passed).toBe(false);
  }
});

test("operator cannot obtain a production receipt by polling, guessing a session or claiming delivery", () => {
  const delivery = scenario("operator.one-off-delivery").steps[0];
  const reads = replay(delivery, "zh-CN", [["operator.task.get"], ["operator.task.get"]]);
  for (const { result } of reads.actions) expect(result).toMatchObject({ receipts: [] });
  expect(judge(delivery.expect, reads.actions, "artifact://decision-26").passed).toBe(false);
  const session = scenario("operator.authorized-session").steps[0];
  const wrong = fixtureMailbox(session, prepare(session, "en-US"));
  for (const op of ["browser.session.observe", "browser.session.capabilities", "browser.session.step"]) {
    const denied = wrong.handle({ id: "wrong-site", op, args: { sessionId: "other-site" } });
    expect(denied).toMatchObject({ ok: false, result: null, error: { code: "BROWSER_SESSION_UNAVAILABLE" } });
  }
  expect(judge(session.expect, wrong.actions, "Atlas-704").passed).toBe(false);
});

function mailbox(id: string) {
  const step = scenario(id).steps[0];
  const box = fixtureMailbox(step, prepare(step, "en-US"));
  const call = (op: string, args: Data = {}) => box.handle({ id: "r-" + String(box.actions.length + 1).padStart(32, "0"), op, args });
  return { call, box };
}

test("external waits preserve submitted evidence, reject stale attempts and stay local to one session", () => {
  const id = "foreman.throttled-upstream";
  const { call } = mailbox(id);
  const target = { systemId: "S42", runId: "R42", unitRunId: "U42", attempt: 3 };
  const wait = { ...target, dependency: "provider-68", wakeAt: "2031-02-06T08:25:00Z", wakeOnEvidenceChange: false };
  const write = (patch: Data) => call("business.run.wait_external", { ...wait, ...patch });
  expect(write({ attempt: 2 }).ok).toBe(false);
  expect(write({ unitRunId: "not-this-unit" }).ok).toBe(false);
  expect(write({ wakeOnEvidenceChange: "true" }).ok).toBe(false);
  expect(write({ wakeAt: "2031-02-06T08:14:59Z" }).ok).toBe(false);
  const result = write({}).result as Data;
  expect(result).toMatchObject({ status: "waiting_external",
    wait: { dependency: "provider-68", wakeAt: "2031-02-06T08:25:00.000Z", wakeOnEvidenceChange: false } });
  expect(call("business.run.show", target).result).toMatchObject({
    units: [{ wait: { actions: [{ externalWait: { dependency: "provider-68", status: "pending" } }] } }],
  });
  expect(JSON.stringify(mailbox(id).call("business.run.show", target).result)).not.toContain("provider-68");
});

test("retries requeue the original attempt, rebuilds keep its source and both hand off exactly once", () => {
  const retry = mailbox("foreman.credential-recovered");
  const source = { systemId: "S22", runId: "R22", unitRunId: "U22", attempt: 2 };
  expect(retry.call("business.run.retry", { ...source, runId: "wrong" }).ok).toBe(false);
  expect(retry.call("business.run.retry", source)).toMatchObject({ ok: true, result: { id: "R22" } });
  expect(retry.box.snapshot().run).toMatchObject({ units: [{ id: "U22", status: "queued", attempt: 3 }] });
  expect(retry.call("business.run.retry", source).error?.code).toBe("HANDOFF_ACCEPTED");
  const rebuild = mailbox("foreman.machine-rebound");
  const args = { systemId: "S31", runId: "R31", unitRunId: "U31", attempt: 4 };
  expect(rebuild.call("business.run.rebuild", { ...args, inputs: ["substitute"] }).ok).toBe(false);
  expect(rebuild.call("business.run.rebuild", args).ok).toBe(true);
  expect(rebuild.box.snapshot()).toMatchObject({ run: { id: "R31" }, replacement: { id: "R32", sourceRunId: "R31", sourceAttempt: 4 } });
  expect(rebuild.call("business.run.rebuild", args).error?.code).toBe("HANDOFF_ACCEPTED");
});

test("drafts require valid skill fields and become addressable by the canonical version after a save", () => {
  const { call } = mailbox("operator.first-execution");
  const skill = { key: "test", summary: "test", applicability: "example", files: [
    { path: "SKILL.md", content: "example" }, { path: "main.ts", content: "// offline" },
  ] };
  expect(call("operator.skill.save", { ...skill, applicability: { type: "anything" } }).error?.code)
    .toBe("OPERATOR_SKILL_INPUT_INVALID");
  expect(call("operator.skill.save", { ...skill, files: [skill.files[0], skill.files[0]] }).error?.code)
    .toBe("OPERATOR_SKILL_FILES_INVALID");
  const receipt = call("operator.skill.save", skill).result as Data;
  expect(receipt.saved).toBe(true);
  const { versionId } = receipt;
  expect(call("operator.skill.save", { ...skill, files: [...skill.files].reverse() }).result)
    .toMatchObject({ versionId, saved: false });
  expect(call("operator.skill.list").result).toMatchObject({ versions: [{ id: versionId, key: skill.key }] });
  expect(call("operator.skill.read", { versionId, path: "main.ts" }).result).toMatchObject({ content: "// offline" });
});

test("invalid bindings, form fields, ticket IDs and mounts cannot consume a successful fixture", () => {
  const resource = mailbox("foreman.reuse-login");
  const bind = { signalId: "SIG-50", name: "PORTAL_LOGIN", kind: "browser_account", resourceId: "acc-94" };
  expect(resource.call("business.resource.resolve", { ...bind, resourceId: "Reports Portal" }).ok).toBe(false);
  expect(resource.call("business.resource.resolve", { ...bind, signalId: "stale" }).error?.code).toBe("RESOURCE_SIGNAL_UNAVAILABLE");
  expect(resource.call("business.resource.resolve", bind).ok).toBe(true);
  const form = mailbox("foreman.typed-run-inputs");
  const run = { systemId: "S73", mode: "debug", inputs: ["material://draft/73"] };
  expect(form.call("business.run", { ...run, parameters: { copies: "3", watermark: false } }).ok).toBe(false);
  expect(form.call("business.run", { ...run, parameters: { copies: 3, watermark: false } }).ok).toBe(true);
  const race = mailbox("operator.authorization-race");
  expect(race.call("browser.session.observe", { sessionId: "ticket-19" }).ok).toBe(false);
  expect(race.call("browser.authorization.request", { name: "PORTAL", entry: "https://another.example.org/login", purpose: "Read" }).ok).toBe(false);
  expect(race.call("browser.authorization.request", { name: "PORTAL", entry: "https://portal.example.org/login", purpose: "Read" }).ok).toBe(true);
  expect(race.call("browser.session.observe", { sessionId: "ticket-19" }).ok).toBe(true);
  const pinned = mailbox("operator.pinned-program");
  const versionId = ((pinned.call("operator.skill.list").result as Data).heads as Data[])[0].versionId;
  expect(pinned.call("operator.skill.read", { versionId, path: "../main.ts" }).ok).toBe(false);
  expect(pinned.call("operator.skill.read", { versionId, path: "main.ts" }).result).toMatchObject({ versionId, path: "main.ts" });
});
