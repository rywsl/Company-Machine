import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAsyncApp } from "../src/async-server";
import { AsyncOperatorCoordinator } from "../src/async-coordinators";
import { decodeAcpLine } from "../src/acp";
import { SqliteStore } from "../src/db";
import { request } from "../src/legacy/factoryctl";
import { createMaterialFileStage } from "../src/material-files";
import { operatorSkillManifest, OperatorSkills, readOperatorSkillHistory } from "../src/operator-skills";
import { openOperatorMailbox, writePlatformContract } from "../src/platform-contract";
import { operatorContract } from "../src/prompt-composition";
import { LocalBlobProvider } from "../src/providers";

test("an Operator writes independent skills, verifies Bun use on real business outputs, and offers a scoped copy", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-operator-skills-"));
  const app = createAsyncApp({ root, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: root, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  const store = await app.store;
  const skills = new OperatorSkills(store.db, app.storage.blob, () => store.clock.now().toISOString());
  let count = 0;
  let projectId = "";
  const seen: string[][] = [];
  const command = (code: number, line: string) => JSON.stringify({ type: "item.completed", item: {
    type: "command_execution", command: line, status: code ? "failed" : "completed", exit_code: code,
  } });
  const src = "const content = JSON.parse(Bun.argv[2]); console.log(content.name);";
  const coordinator = new AsyncOperatorCoordinator({ store, skills, materialStage: () => createMaterialFileStage(app.storage.blob), spawn: async (_argv, options) => {
    count++;
    const ctl = options.operatorMailbox!;
    const skillRequest = (op: string, args: Record<string, unknown>) => request(op, args, { ctl, timeoutMs: 5000 });
    const manifestPath = join(options.platformContractRoot!, operatorSkillManifest);
    const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { skills: [] };
    const offered = manifest.skills as Array<{ key: string; trial: boolean; versionId: string; files: Array<{ path: string }> }>;
    seen.push(offered.map(skill => skill.key));
    if (count === 1) {
      const save = (key: string) => skillRequest("operator.skill.save", {
        key, summary: "固定输入保留原文字", applicability: "Unicode 文本", files: [{ path: "render.ts", content: src }],
      });
      const first = await save("name");
      expect(first).toMatchObject({ ok: true, result: { key: "name", saved: true } });
      expect(await save("name")).toMatchObject({ ok: true, result: { saved: false } });
      expect(await save("title")).toMatchObject({ ok: true, result: { key: "title", saved: true } });
    }
    const evidence: string[] = [];
    for (const entry of offered) {
      const file = entry.files[0].path;
      const artifactPath = join(options.platformContractRoot!, ...file.split("/"));
      expect(await Bun.file(artifactPath).text()).toBe(src);
      // Execute only the test's own fixture.
      const bun = Bun.spawn([process.execPath, artifactPath, JSON.stringify({ name: "睿" })], { stdout: "pipe" });
      expect((await new Response(bun.stdout).text()).trim()).toBe("睿");
      expect(await bun.exited).toBe(0);
      evidence.push(command(0, "bun /factory/ctl/platform/" + file));
    }
    evidence.push(JSON.stringify({ type: "turn.completed" }));
    return { stdout: new Response(evidence.join("\n") + "\n").body!, exited: Promise.resolve(0), kill() {} };
  } });
  try {
    const source = await store.createBusinessSystem({ name: "Cards" });
    const target = await store.createBusinessSystem({ name: "Target" });
    const unrelated = await store.createBusinessSystem({ name: "Private" });
    const project = await store.createProject({ businessSystemId: source.id, name: "Cards" });
    projectId = project.id;
    const unit = await store.createBusinessUnit({ id: "card-operator", businessSystemId: source.id, projectId: project.id, kind: "operator", status: "ready", name: "Card Operator", metadata: {} });
    await store.saveHarnessProfile({ role: "operator", runtime: "codex", model: "test", image: "registry.invalid/operator:fixture" });
    for (let i = 0; i < 4; i++) {
      const run = await store.createBusinessRun({ businessSystemId: source.id });
      await coordinator.dispatch(run.id);
      expect((await store.getBusinessRun(run.id))?.status).toBe("completed");
      const [unitRun] = await store.listUnitRuns(run.id);
      const artifact = await store.createArtifact({ projectId, recordType: "artifact", kind: "card",
        ref: `artifact://skill-card/${count}`, summary: "贺卡", files: [],
        producer: { machine: "fixture-machine", runId: run.id, unitRunId: unitRun.id, attempt: unitRun.attempt,
          callId: `fixture:${unitRun.id}`, revisionId: "fixture", ownershipDigest: "fixture" }, metadata: { machine_output: true } });
      await store.db.query("UPDATE unit_runs SET outputs=?,accepted_output_contract=? WHERE id=?")
        .run(JSON.stringify([artifact.ref]), JSON.stringify({ kind: "card" }), unitRun.id);
      await store.db.query("UPDATE operator_skill_attempts SET outcome=NULL WHERE unit_run_id=? AND attempt=?")
        .run(unitRun.id, unitRun.attempt);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await skills.finish({ businessSystemId: source.id, unitId: unit.id, runId: run.id, unitRunId: unitRun.id, attempt: unitRun.attempt });
    }
    expect(seen.map(item => item.length)).toEqual([0, 1, 2, 2]);
    const listing = await skills.list({ businessSystemId: source.id, unitId: unit.id });
    expect(listing.heads.map(head => head.key)).toEqual(["name", "title"]);
    expect(listing.versions.every(item => item.trial?.outcome === "promoted")).toBe(true);
    const [selected] = listing.versions;
    expect(await skills.publish({ businessSystemId: source.id, unitId: unit.id }, selected.id, target.id)).toMatchObject({ published: true });
    const verify = async () => {};
    const redact = (value: string) => value;
    const scope = { businessSystemId: target.id, unitId: "target", runId: "future", unitRunId: "future", attempt: 1 };
    expect(await skills.mailbox(scope, "operator.skill.catalog", {}, verify, redact)).toMatchObject([{ id: selected.id }]);
    expect(await skills.mailbox({ ...scope, businessSystemId: unrelated.id }, "operator.skill.catalog", {}, verify, redact)).toEqual([]);
    expect(await skills.mailbox(scope, "operator.skill.adopt", { versionId: selected.id }, verify, redact)).toMatchObject({ saved: true, activeVersionId: null });
    expect((await skills.list(scope)).heads).toMatchObject([{ versionId: null }]);
    const adopted = (await skills.list(scope)).versions[0];
    await store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
      .run(scope.unitRunId, scope.runId, scope.unitId, store.timestamp(), store.timestamp());
    await skills.select(scope, false);
    expect(await skills.scriptOrigin(scope, adopted.id, "render.ts")).toMatchObject({
      sourceVersion: selected.id, context: { businessSystemId: source.id, unitId: unit.id, runId: selected.runId, unitRunId: selected.unitRunId },
    });
  } finally {
    await coordinator.close();
    await app.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

function programFixture() {
  const root = mkdtempSync(join(tmpdir(), "mao-skill-program-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const skills = new OperatorSkills(store.db, new LocalBlobProvider(root), () => store.timestamp());
  const run = (id: string) => {
    const scope = { unitId: "unit", businessSystemId: "business", attempt: 1, runId: id, unitRunId: id };
    store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
      .run(id, id, scope.unitId, store.timestamp(), store.timestamp());
    return scope;
  };
  const save = async (scope: ReturnType<typeof run>, value: number) => {
    const result = await skills.mailbox(scope, "operator.skill.save", {
      key: "report", summary: "Compute the result", applicability: "Only when the input is numeric",
      files: [
        { path: "SKILL.md", content: "Run main.ts with the supplied parameters" },
        { path: "main.ts", content: 'import { value } from "./lib/value.ts"; console.log(value);' },
        { path: "lib/value.ts", content: "export const value = " + value },
      ],
    }, async () => {}, value => value);
    return (result as { versionId: string }).versionId;
  };
  const finish = async (scope: ReturnType<typeof run>, accepted: boolean) => {
    store.db.query("INSERT INTO operator_programs(unit_run_id,attempt,revision,status,updated_at,snapshot) VALUES(?,1,1,'completed',?,?)")
      .run(scope.unitRunId, store.timestamp(), "fixture");
    store.db.query("UPDATE unit_runs SET status=?,outputs=?,accepted_output_contract=? WHERE id=?")
      .run(accepted ? "completed" : "failed", accepted ? '["artifact://accepted"]' : "[]", accepted ? "accepted" : null, scope.unitRunId);
    await skills.finish(scope);
  };
  return { skills, store, run, save, finish, root, close() { store.close(); rmSync(root, { recursive: true, force: true }); } };
}

test("a faulted Operator releases its trial for the next independent run while resumable waits keep their pins", async () => {
  const { skills, store, run, save, finish, root, close } = programFixture();
  try {
    const original = await save(run("source"), 1);
    const trial = run("trial");
    const pinned = await skills.select(trial, false);
    expect(pinned).toMatchObject([{ trial: true, version: { id: original } }]);
    const newer = await save(run("author"), 2);
    const update = store.db.query("UPDATE unit_runs SET status=?,error=? WHERE id=?");
    for (const [status, reason] of [
      ["running", null], ["paused", null], ["queued", null], ["waiting_resources", "waiting-foreman-action"],
      ["waiting_resources", "waiting-project-secrets"], ["waiting_resources", null],
    ] as const) {
      update.run(status, reason, trial.unitRunId);
      await skills.finish(trial);
      expect(await skills.select(run(status + "-" + reason), false)).toEqual([]);
      expect(await skills.select(trial, true)).toEqual(pinned);
    }

    // A previous worker may have stopped before calling finish. Selection must recover the slot.
    update.run("waiting_resources", "operator-execution-fault", trial.unitRunId);
    const next = run("next");
    const selected = await skills.select(next, true);
    expect(selected).toMatchObject([{ trial: true, version: { id: newer } }]);
    const listing = await skills.list(next);
    expect(listing.versions.find(v => v.id === original)?.trial?.outcome).toBe("skipped");
    expect(listing.heads[0].versionId).toBeNull();
    const stage = join(root, "next-contract");
    await skills.stage(stage, selected, true);
    expect(JSON.parse(readFileSync(join(stage, operatorSkillManifest), "utf8")).skills)
      .toMatchObject([{ trial: true, versionId: newer }]);
    expect(readFileSync(join(stage, "operator-skills", "report", "lib", "value.ts"), "utf8")).toBe("export const value = 2");
    await skills.recordScriptUse(next, newer, "main.ts", true);
    await finish(next, true);
    expect(await skills.select(run("stable"), false)).toMatchObject([{ trial: false, version: { id: newer } }]);
  } finally { close(); }
});

test("an execution fault retains trial evidence without promoting the interrupted version", async () => {
  const { skills, store, run, save, close } = programFixture();
  try {
    const draft = await save(run("source"), 1);
    const trial = run("trial");
    await skills.select(trial, false);
    await skills.recordScriptUse(trial, draft, "main.ts", true);
    store.db.query("UPDATE unit_runs SET status='waiting_resources',error='operator-execution-fault' WHERE id=?").run(trial.unitRunId);
    await skills.finish(trial);
    const listing = await skills.list(trial);
    expect(listing.versions[0].trial).toMatchObject({ outcome: "unverified", evidence: { kind: "managed-script", success: true } });
    expect(listing.heads[0].versionId).toBeNull();
    expect(await skills.select(run("after"), false)).toEqual([]);
    const repaired = await save(run("repair"), 2);
    expect(await skills.select(run("verify"), false)).toMatchObject([{ trial: true, version: { id: repaired } }]);
  } finally { close(); }
});

test("local and container Operators share verified script bundles and promote only independent accepted trials", async () => {
  const { skills, store, run, save, finish, root, close } = programFixture();
  try {
    const source = run("source");
    await skills.select(source, false);
    const draft = await save(source, 1);
    expect(await skills.scriptBundle(source, draft)).toMatchObject({ trial: false, versionId: draft, entry: "main.ts" });
    await skills.recordScriptUse(source, draft, "main.ts", true);
    await finish(source, true);
    expect((await skills.list(source)).heads[0].versionId).toBeNull();
    const history = await readOperatorSkillHistory(store.db, [source.unitRunId]);
    expect(history.get(source.unitRunId)?.[0].used[0]).toMatchObject({ versionId: draft, evidence: { kind: "managed-script", success: true } });

    const next = run("next");
    const local = await skills.select(next, false);
    expect(local).toMatchObject([{ trial: true, version: { id: draft } }]);
    expect(await skills.select(next, true)).toEqual(local);
    const stage = join(root, "mounted");
    await skills.stage(stage, local, false);
    const entry = join(stage, "operator-skills", "report", "main.ts");
    const child = Bun.spawn([process.execPath, "--no-env-file", entry], { stdout: "pipe" });
    expect(await new Response(child.stdout).text()).toBe("1\n");
    expect(await child.exited).toBe(0);
    expect((await skills.scriptBundle(next, draft, "main.ts")).files).toHaveLength(3);
    await expect(skills.scriptBundle(next, draft, "../main.ts")).rejects.toThrow("OPERATOR_SKILL_ENTRY_UNAVAILABLE");
    await expect(skills.scriptBundle(next, draft, "SKILL.md")).rejects.toThrow("OPERATOR_SKILL_ENTRY_UNAVAILABLE");
    await expect(skills.scriptBundle({ ...next, businessSystemId: "foreign" }, draft)).rejects.toThrow("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    await expect(skills.scriptBundle({ ...next, runId: "wrong" }, draft)).rejects.toThrow("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    const parallel = run("parallel");
    expect(await skills.select(parallel, false)).toEqual([]);
    await expect(skills.scriptBundle(parallel, draft)).rejects.toThrow("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    await skills.recordScriptUse(next, draft, "main.ts", true);
    await skills.finish(next);
    expect((await skills.list(next)).heads[0].versionId).toBeNull();
    await finish(next, true);
    expect((await skills.list(next)).heads[0].versionId).toBe(draft);
    expect(await skills.select(run("stable"), false)).toMatchObject([{ trial: false, version: { id: draft } }]);
    const corrupt = new OperatorSkills(store.db, Object.assign(new LocalBlobProvider(root), {
      get: async () => new Uint8Array([1]),
    }), () => store.timestamp());
    await expect(corrupt.scriptBundle(next, draft)).rejects.toThrow("OPERATOR_SKILL_BLOB_MISMATCH");
  } finally { close(); }
});

test("a repaired draft cannot promote a failed managed program or bypass the business gate", async () => {
  const { skills, run, save, finish, close } = programFixture();
  try {
    const initial = await save(run("source"), 1);
    const trial = run("trial");
    const selected = await skills.select(trial, false);
    await skills.recordScriptUse(trial, initial, "main.ts", false);
    const repair = await save(trial, 2);
    const read = (unitId: string, path: string) => skills.mailbox({ ...trial, unitId }, "operator.skill.read",
      { versionId: repair, path }, async () => {}, value => value);
    expect(await read(trial.unitId, "lib/value.ts")).toMatchObject({ versionId: repair, content: "export const value = 2" });
    await expect(read("different-unit", "lib/value.ts")).rejects.toThrow("OPERATOR_SKILL_FILE_UNAVAILABLE");
    await expect(read(trial.unitId, "../main.ts")).rejects.toThrow("OPERATOR_SKILL_FILE_UNAVAILABLE");
    await skills.recordScriptUse(trial, repair, "main.ts", true);
    const attempt = (await skills.list(trial)).versions.find(v => v.id === initial);
    expect(attempt?.trial?.evidence).toMatchObject({ kind: "managed-script", success: false });
    expect(await skills.select(trial, false)).toEqual(selected);
    await finish(trial, true);
    const afterRepair = await skills.list(trial);
    expect(afterRepair.heads[0].versionId).toBeNull();
    expect(afterRepair.versions.find(v => v.id === initial)?.trial?.outcome).toBe("unverified");
    const unaccepted = run("no-output");
    expect(await skills.select(unaccepted, false)).toMatchObject([{ trial: true, version: { id: repair } }]);
    await skills.recordScriptUse(unaccepted, repair, "main.ts", true);
    await finish(unaccepted, false);
    expect((await skills.list(unaccepted)).heads[0].versionId).toBeNull();
  } finally { close(); }
});

test("a draft with a confirmed delivery defect is skipped but an external interruption remains eligible for trial", async () => {
  const { skills, run, save, finish, close } = programFixture();
  try {
    const source = run("author");
    await skills.select(source, false);
    const incomplete = await save(source, 1);
    await skills.recordScriptUse(source, incomplete, "main.ts", false, true);
    await skills.mailbox(source, "operator.skill.save", {
      key: "renamed", summary: "New description", applicability: "Numeric inputs",
      files: [{ path: "other.ts", content: 'import { value } from "./lib/value.ts"; console.log(value);' },
        { path: "lib/value.ts", content: "export const value = 1" }],
    }, async () => {}, value => value);
    await finish(source, false);
    const next = run("next");
    expect(await skills.select(next, true)).toEqual([]);
    const corrected = await save(next, 2);
    await skills.recordScriptUse(next, corrected, "main.ts", false);
    await finish(next, false);
    expect(await skills.select(run("trial"), false)).toMatchObject([{ trial: true, version: { id: corrected } }]);
  } finally { close(); }
});

test("skill save rejects double-encoded programs with localized repair advice and preserves valid escapes", async () => {
  const { skills, run, close } = programFixture();
  try {
    const source = run("source");
    const save = (op: string, args: Record<string, unknown>) => skills.mailbox(source, op, args, async () => {}, value => value);
    const skill = { key: "extract", summary: "Extract a row", applicability: "Table" };
    for (const locale of ["zh-CN", "en-US"] as const) {
      const mailbox = openOperatorMailbox(undefined, undefined, undefined, save, undefined, locale);
      try {
        for (const path of ["extract.ts", "extract.js", "extract.mjs"]) {
          const receipt = await request("operator.skill.save", { ...skill, files: [{ path, content: "const data = {\\nx: 2\\n}" }] },
            { ctl: mailbox.root, pollIntervalMs: 10, timeoutMs: 3000 });
          expect(receipt).toMatchObject({ ok: false, error: { code: "OPERATOR_SKILL_SYNTAX_INVALID" } });
          expect(receipt.error?.message).toContain(locale === "zh-CN" ? "重复转义" : "double-encoded");
          expect(receipt.error?.message).toContain("operator.skill.save");
        }
        const prompt = operatorContract(locale, { mode: "production", mailbox: true, machines: true, skills: true,
          pinned: true, trial: true, feedback: false, resuming: false, execution: { nextAction: "choose" } });
        expect(prompt).toContain("$MAO_PLATFORM_CONTRACT_ROOT/operator-skills.json");
        expect(prompt).toContain("repair.files");
        expect(prompt).toContain(locale === "zh-CN" ? "只读辅助脚本" : "read-only helper");
      } finally { await mailbox.stop(); mailbox.remove(); }
    }
    expect((await skills.list(source)).versions).toEqual([]);
    const files = [{ path: "extract.ts", content: 'throw Error("do\\nnot\\nexecute")' },
      { path: "rules.mjs", content: 'export const lines = /\\n.+\\n/' }, { path: "SKILL.md", content: "A\\nB\\nC" }];
    const saved = await save("operator.skill.save", { ...skill, files }) as { versionId: string };
    for (const file of files) expect((await skills.read(source, saved.versionId, file.path)).content).toBe(file.content);
  } finally { close(); }
});

test("a read-only helper can earn promotion through the mounted Bun entry but its tests cannot", async () => {
  const { skills, store, run, root, close } = programFixture();
  try {
    const source = run("source");
    const { versionId } = await skills.mailbox(source, "operator.skill.save", {
      key: "extract", summary: "Read rows", applicability: "Table",
      files: [{ path: "extract.ts", content: 'console.log("row")' }, { path: "extract.test.ts", content: 'console.log("test")' }],
    }, async () => {}, value => value) as { versionId: string };
    for (const name of ["extract.test.ts", "extract.ts"]) {
      const trial = run(name);
      const selected = await skills.select(trial, false);
      const stage = join(root, name);
      await skills.stage(stage, selected, false);
      expect((await skills.scriptBundle(trial, versionId)).entry).toBe("extract.ts");
      const entry = join(stage, "operator-skills", "extract", name);
      const child = Bun.spawn([process.execPath, "--no-env-file", entry], { stdout: "pipe" });
      expect(await child.exited).toBe(0);
      await skills.observe(trial, selected, { type: "tool.finished", raw: { type: "item.completed",
        item: { type: "command_execution", command: 'bun "' + entry + '"', exit_code: 0 } } }, stage);
      store.db.query("UPDATE unit_runs SET status='completed',outputs='[1]',accepted_output_contract='accepted' WHERE id=?").run(trial.unitRunId);
      await skills.finish(trial);
      expect((await skills.list(trial)).heads[0].versionId).toBe(name === "extract.ts" ? versionId : null);
    }
  } finally { close(); }
});

test("legacy malformed scripts are mounted for repair once and cannot be promoted by another entry", async () => {
  for (const used of [true, false]) {
    const { skills, store, run, save, root, close } = programFixture();
    try {
      const source = run("source");
      const key = "report";
      const { unitId, businessSystemId } = source;
      const broken = "const data = {\\nx: 2\\n}";
      const files = [];
      for (const [path, content] of [["main.ts", "console.log(1)"], ["lib/value.ts", broken]]) {
        const bytes = new TextEncoder().encode(content);
        files.push({ path, size: bytes.length, digest: await skills.blob.put(bytes) });
      }
      const document = { summary: "Compute", applicability: "Tables", files };
      const id = "sha256:" + createHash("sha256").update(JSON.stringify({ businessSystemId, unitId, key, document })).digest("hex");
      store.db.query("INSERT INTO operator_skill_heads(unit_id,skill_key) VALUES(?,?)").run(unitId, key);
      store.db.query("INSERT INTO operator_skill_versions(id,business_system_id,unit_id,skill_key,document,base_generation,executable,source_run_id,source_unit_run_id,source_attempt,created_at) VALUES(?,?,?,?,?,0,1,?,?,1,?)")
        .run(id, businessSystemId, unitId, key, JSON.stringify(document), source.runId, source.unitRunId, store.timestamp());
      const trial = run("trial");
      const selected = await skills.select(trial, false);
      await skills.stage(root, selected, false);
      expect(JSON.parse(readFileSync(join(root, operatorSkillManifest), "utf8")).skills).toMatchObject([{
        versionId: id, repair: { code: "OPERATOR_SKILL_SYNTAX_INVALID", action: "operator.skill.save", files: ["lib/value.ts"] },
      }]);
      expect(readFileSync(join(root, "operator-skills", key, "lib", "value.ts"), "utf8")).toBe(broken);
      await expect(skills.scriptBundle(trial, id)).rejects.toThrow("OPERATOR_SKILL_SYNTAX_INVALID");
      if (used) await skills.observe(trial, selected, { type: "tool.finished", raw: { type: "item.completed",
        item: { type: "command_execution", command: "bun /platform/operator-skills/report/main.ts", exit_code: 0 } } }, "/platform");
      store.db.query("UPDATE unit_runs SET status='completed',outputs='[1]',accepted_output_contract='accepted' WHERE id=?").run(trial.unitRunId);
      await skills.finish(trial);
      const listing = await skills.list(trial);
      expect(listing.heads[0].versionId).toBeNull();
      expect(listing.versions[0].trial?.outcome).toBe("unverified");
      expect(listing.versions[0].trial?.evidence?.success).toBe(used ? true : undefined);
      const repair = run("repair");
      expect(await skills.select(repair, false)).toEqual([]);
      const corrected = await save(repair, 2);
      expect(await skills.select(run("verify"), true)).toMatchObject([{ trial: true, version: { id: corrected } }]);
      expect((await skills.read(source, id, "lib/value.ts")).content).toBe(broken);
    } finally { close(); }
  }
});

test("Operator methodology and script receipts support event-driven handoff", async () => {
  let yielded = 0;
  const mailbox = openOperatorMailbox(undefined, async (op, args) => {
    if (op === "operator.script.start" && !args.versionId) throw new Error("OPERATOR_SKILL_VERSION_UNAVAILABLE");
    return { accepted: args.accepted !== false, op };
  }, undefined, undefined, () => { yielded++; });
  try {
    const contract = writePlatformContract(join(mailbox.root, "platform"), "operator");
    const methodology = readFileSync(join(contract, "contract", "skills.md"), "utf8");
    for (const term of ["name: mao-operator", "operator.skill.save", "operator.script.start", "needs_agent", "rate_limit", "resumeFrom",
      "prepare_script", "repair_script", "script.deliver", "delivery_incomplete", "execution.nextAction"]) {
      expect(methodology).toContain(term);
    }
    const call = (op: string, args: Record<string, unknown> = {}) =>
      request("operator.script." + op, args, { ctl: mailbox.root, pollIntervalMs: 10, timeoutMs: 3000 });
    expect(await call("start")).toMatchObject({ ok: false, error: { code: "OPERATOR_SKILL_VERSION_UNAVAILABLE" } });
    expect(await call("resume", { accepted: false })).toMatchObject({ ok: true, result: { accepted: false } });
    expect(await call("progress")).toMatchObject({ ok: true });
    expect(yielded).toBe(0);
    expect(await call("start", { versionId: "fixture" })).toMatchObject({ ok: true, result: { accepted: true } });
    expect(await call("resume")).toMatchObject({ ok: true, result: { accepted: true } });
    expect(yielded).toBe(2);
    const scriptRoot = await mailbox.handoff();
    expect(scriptRoot).not.toBe(mailbox.root);
    expect(await request("operator.script.checkpoint", { state: 1 }, { ctl: scriptRoot, pollIntervalMs: 10, timeoutMs: 3000 }))
      .toMatchObject({ ok: true, result: { op: "operator.script.checkpoint" } });
  } finally { await mailbox.stop(); mailbox.remove(); }
});

test("Operator guidance accepts SKILL.md and rejects colliding paths", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-guidance-"));
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const skills = new OperatorSkills(store.db,new LocalBlobProvider(root),()=>store.timestamp());
    const scope = {runId:"run",unitRunId:"attempt",unitId:"operator",businessSystemId:"business",attempt:1};
    const save = (...paths:string[]) => skills.mailbox(scope,"operator.skill.save",{
      key:"search",summary:"Check the login state",applicability:"Search",files:paths.map(path=>({path,content:"Check the session."})),
    },async()=>{},value=>value);
    expect(await save("SKILL.md")).toMatchObject({saved:true});
    await expect(save("SKILL.md","skill.md")).rejects.toThrow("OPERATOR_SKILL_FILES_INVALID");
    await expect(save("../SKILL.md")).rejects.toThrow("OPERATOR_SKILL_FILES_INVALID");
  } finally { store.close(); rmSync(root,{recursive:true,force:true}); }
});

test("ACP trial completion needs the matching tool call and a successful business result", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-skill-acp-"));
  const store = new SqliteStore(":memory:", ":memory:");
  const blob = new LocalBlobProvider(root);
  let millis = 0;
  const clock = () => new Date(millis++).toISOString();
  const skills = new OperatorSkills(store.db, blob, clock);
  const base = { unitId: "unit", businessSystemId: "business", attempt: 1 };
  const source = { ...base, runId: "src", unitRunId: "source" };
  const verify = async () => {};
  const redact = (value: string) => value;
  const save = (scope: typeof source, content: string) => skills.mailbox(scope, "operator.skill.save", {
    key: "render", summary: "Rendered text", applicability: "Use for text", files: [{ path: "render.ts", content }],
  }, verify, redact);
  const acp = (sessionId: string, update: Record<string, unknown>) => decodeAcpLine(JSON.stringify({
    jsonrpc: "2.0", method: "session/update", params: { sessionId, update },
  }))!;
  const rendered = "/factory/ctl/platform/operator-skills/render/render.ts";
  const start = (command: string, toolCallId = "command") => acp("session", { sessionUpdate: "tool_call", toolCallId, status: "in_progress",
    kind: "execute", rawInput: { command } });
  const done = (sessionId: string, exit: number) => acp(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "command", status: exit ? "failed" : "completed",
    _meta: { terminal_exit: { exit_code: exit, terminal_id: "command" } } });
  const run = (name: string) => {
    const at = clock();
    store.db.query("INSERT INTO unit_runs(id,run_id,unit_id,status,attempt,created_at,updated_at) VALUES(?,?,?,'running',1,?,?)")
      .run(name, name, base.unitId, at, at);
    return { ...base, runId: name, unitRunId: name };
  };
  const end = (scope: typeof source, status: "completed" | "failed") => store.db.query(
    "UPDATE unit_runs SET status=?,outputs=?,accepted_output_contract=? WHERE id=?",
  ).run(status, status === "completed" ? '["artifact://card"]' : "[]", status === "completed" ? "null" : null, scope.unitRunId);
  try {
    await save(source, "console.log(1)");
    const trial = run("trial");
    const selection = await skills.select(trial, true);
    const concurrent = run("concurrent");
    expect(await skills.select(concurrent, true)).toEqual([]);
    expect(selection).toMatchObject([{ trial: true }]);
    const call = "bun " + rendered;
    const mountedPath = '"$MAO_PLATFORM_CONTRACT_ROOT/operator-skills/render/render.ts"';
    const invalidCommands = [
      'echo "' + call + '"',
      call + " ; true",
      call + " \n true",
      call + " && true",
      call + " || true",
      call + " | cat",
      call + " >$(echo card.html)",
      call + " <(printf 睿)",
      call + ' --name "$(printf 睿)"',
      call + ' <<< "睿"',
      "bun '" + mountedPath.slice(1, -1) + "'",
      call + ".bak",
      'bun "/another/checkout/operator-skills/render/render.ts"',
      "/bin/bash -lc '" + call + " && true'",
    ];
    for (const command of invalidCommands) await skills.observe(trial, selection, start(command), "/factory/ctl/platform");
    await skills.observe(trial, selection, done("session", 0), "/factory/ctl/platform");
    expect((await skills.list(trial)).versions[0].trial?.evidence).toBeUndefined();
    const validCommands = [
      call + ' "何睿"',
      call + " --name '新 春' --punctuation ';|&'",
      call + ' --name "何睿 \\"小名\\""',
      "bun run " + mountedPath + ' < "/mao/输入 文本.json" >> "/mao/贺卡 睿.html" 2>errors.txt',
      "/bin/bash -lc '" + 'bun "${MAO_PLATFORM_CONTRACT_ROOT}/operator-skills/render/render.ts" <"输入.json" >"贺卡.html"' + "'",
      "/bin/sh -lc '" + 'bun "$MAO_PLATFORM_CONTRACT_ROOT/operator-skills/render/render.ts" < /workspace/rows.json > "$MAO_OPERATOR_OUTPUT_DIR/accepted.json"' + "'",
    ];
    for (const [index, command] of validCommands.entries()) {
      await skills.observe(trial, selection, start(command, "valid-" + index), "/factory/ctl/platform");
    }
    const observed = store.db.query<{ n: number }>("SELECT COUNT(*) AS n FROM operator_skill_tool_calls WHERE unit_run_id=?").get(trial.unitRunId);
    expect(observed?.n).toBe(validCommands.length);
    await skills.observe(trial, selection, start(validCommands[3]), "/factory/ctl/platform");
    const recovered = new OperatorSkills(store.db, blob, clock);
    expect(await recovered.select(trial, true)).toEqual(selection);
    await recovered.observe(trial, selection, done("other-session", 0), "/factory/ctl/platform");
    expect((await skills.list(trial)).versions[0].trial?.evidence).toBeUndefined();
    await recovered.observe(trial, selection, done("session", 0), "/factory/ctl/platform");
    end(trial, "completed");
    await recovered.finish(trial);
    const active = (await skills.list(trial)).heads[0].versionId;
    expect(active).toBe(selection[0].version.id);
    expect(await recovered.select(concurrent, true)).toEqual([]);

    await save(trial, "console.log(2)");
    const regressed = run("regressed");
    const candidate = await skills.select(regressed, true);
    expect(candidate[0]).toMatchObject({ trial: true, version: { baseId: active } });
    await skills.observe(regressed, candidate, start(`bun ${rendered}`), "/factory/ctl/platform");
    await skills.observe(regressed, candidate, done("session", 1), "/factory/ctl/platform");
    end(regressed, "failed");
    await skills.finish(regressed);
    const retry = run("retry");
    expect(await skills.select(retry, true)).toMatchObject([{ trial: false, version: { id: active } }]);
    expect((await skills.list(retry)).versions[0].trial).toMatchObject({ outcome: "unverified", evidence: { success: false } });
    const existing = (await skills.list(retry)).heads[0];
    await expect(skills.mailbox(retry, "operator.skill.rollback", { expectedVersionId: active, expectedGeneration: 0 }, verify, redact))
      .rejects.toThrow("OPERATOR_SKILL_HEAD_CHANGED");
    expect(await skills.mailbox(retry, "operator.skill.rollback", { expectedVersionId: active, expectedGeneration: existing.generation }, verify, redact))
      .toMatchObject({ activeVersionId: null, generation: 2 });
    expect(await skills.select(retry, true)).toMatchObject([{ trial: false, version: { id: active } }]);
    expect((await skills.list(retry)).heads).toMatchObject([{ versionId: null }]);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("script authorship binds the writing attempt and follows published copies across distinct entries", async () => {
  const { skills, store, run, save, finish, close } = programFixture();
  try {
    const author = run("a7");
    await skills.select(author, false);
    const first = await save(author, 1);
    expect(await save(author, 1)).toBe(first);
    const original = await skills.scriptOrigin(author, first, "main.ts");
    expect(original).toMatchObject({ context: author, sourceVersion: first, entry: "main.ts" });
    expect((await skills.scriptOrigin(author, first, "lib/value.ts"))?.originId).not.toBe(original!.originId);
    const trial = run("verify-a7");
    await skills.select(trial, false);
    await skills.recordScriptUse(trial, first, "main.ts", true);
    await finish(trial, true);
    await skills.publish(author, first, "business");
    const later = run("a9");
    await skills.select(later, false);
    const sameBytes = await save(later, 1);
    expect(sameBytes).not.toBe(first);
    expect((await skills.scriptOrigin(later, sameBytes, "main.ts"))?.context).toEqual(later);
    const adopter = { ...run("adoption"), unitId: "B" };
    store.db.query("UPDATE unit_runs SET unit_id=? WHERE id=?").run(adopter.unitId, adopter.unitRunId);
    await skills.select(adopter, false);
    const adopt = async () => (await skills.mailbox(adopter, "operator.skill.adopt",
      { versionId: first, key: "renamed", authorship: { context: "injected" } }, async () => {}, s => s) as {versionId:string}).versionId;
    const copy = await adopt();
    expect(copy).not.toBe(first);
    expect(await adopt()).toBe(copy);
    expect(await skills.scriptOrigin(adopter, copy, "main.ts")).toEqual(original);
    const edit = await save(adopter, 2);
    expect((await skills.scriptOrigin(adopter, edit, "main.ts"))?.context).toEqual(adopter);
    expect(JSON.stringify(await skills.mailbox(adopter, "operator.skill.catalog", {}, async () => {}, s => s))).not.toContain(original!.contextRef);
    store.db.query("UPDATE operator_skill_versions SET source_run_id='a9' WHERE id=?").run(first);
    await expect(skills.scriptOrigin(adopter, copy, "main.ts")).rejects.toThrow("OPERATOR_SKILL_CONTEXT_MISMATCH");
    store.db.query("DELETE FROM operator_skill_publications WHERE version_id=?").run(first);
    expect(await skills.scriptOrigin(adopter, copy, "main.ts")).toBeUndefined();
  } finally { close(); }
});
