import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { openForemanMailbox } from "../backend/src/foreman-mailbox";
import { request } from "../backend/src/legacy/factoryctl";
import { PromptLibrary } from "../backend/src/prompt-library";
import { promptResources } from "../backend/src/prompt-resources";
import { auditPrompts } from "./prompt-audit";
import { skillMirrors, syncPromptFiles } from "./prompt-index";
import { testCompiler } from "../frontend/tests/compiler";

const api = testCompiler();

const root = resolve(import.meta.dir, "..");
const copy = () => new PromptLibrary(promptResources);

test("prompt audit checks the shipped catalog and warns about unreachable prompts without blocking", async () => {
  const library = copy();
  const orphan = structuredClone(library.get("operator.contract"));
  orphan.id = "operator.unused";
  library.records.set(orphan.id, orphan);
  const result = await auditPrompts(api, library, root);
  expect(result.problems).toEqual([]);
  expect(result.count).toBe(Object.keys(promptResources).length);
  expect(result.warnings).toContain("operator.unused: no static entry point found");
});

test("prompt audit rejects broken translations, malformed metadata and divergent template inputs", async () => {
  const library = copy();
  Reflect.deleteProperty(library.get("capability.machines").content, "ko-KR");
  library.get("capability.operator-skill").content["de-DE"] = "";
  const contract = library.get("foreman.contract");
  contract.version = 0;
  contract.description.scenario = " ";
  contract.behavior.prohibited = [];
  contract.content["en-US"] = contract.content["zh-CN"];
  library.get("operator.developerTask").content["fr-FR"] = library.get("operator.developerTask").content["en-US"];
  library.get("foreman.currentMessage").content["ja-JP"] = "";
  library.get("operator.requirements").content["pt-BR"] += " {{wrongField}}";
  library.get("operator.contract").content["zh-CN"] = "";
  library.get("operator.task").content["en-US"] += " {{mistake}} {{ broken }}";
  library.get("foreman.sourceTask").dependencies.context = ["sources"];
  Object.assign(library.get("foreman.empty").metadata, { model: "unrequested" });
  Object.assign(library.get("operator.received"), { activation: null });
  const issues = (await auditPrompts(api, library, root)).problems.join("\n");
  for (const fragment of ["capability.machines.content: expected fields", "missing translation de-DE",
    "invalid id or version", "missing natural language description", "behavior.prohibited",
    "unexpected language in en-US", "missing translation zh-CN", "malformed placeholder", "locale placeholder mismatch",
    "English copy in fr-FR", "missing translation ja-JP", "undeclared context field wrongField",
    "undeclared context field mistake", "foreman.sourceTask: context must match", "foreman.empty.metadata", "operator.received.activation"]) {
    expect(issues).toContain(fragment);
  }
});

test("prompt audit traces cycles, inline fragments, constructor fields and active role conditions", async () => {
  const library = copy();
  library.get("foreman.identity").dependencies.prompts.push("foreman.contract");
  library.get("operator.task").dependencies.prompts.push("operator.missing", "foreman.identity");
  library.get("foreman.mailboxContract").dependencies.prompts = [];
  library.get("operator.diagnose").activation.all = [{ field: "skills", equals: false }];
  library.get("operator.received").activation.all = [{ field: "execution.nextAction", equals: "not_an_action" }];
  library.manifest.roles.operator.facts.push("message");
  library.manifest.roles.operator.contract.push({ id: "foreman.contract", when: { mode: "execute" } });
  const task = library.get("operator.task-layout");
  task.dependencies.context.push("invented");
  for (const locale of Object.keys(task.content) as Array<keyof typeof task.content>) task.content[locale] += " {{invented}}";
  library.records.delete("foreman.empty");
  const issues = (await auditPrompts(api, library, root)).problems.join("\n");
  for (const fragment of ["cyclic prompt dependency", "missing prompt dependency operator.missing", "role conflict with foreman.identity",
    "undeclared prompt include foreman.skill-pointer", "contradictory activation skills", "contradictory activation execution.nextAction",
    "facts do not match coordinator", "role conflict with foreman.contract", "invalid when field or value mode",
    "task context must match supplied fields", "missing prompt foreman.empty"]) expect(issues).toContain(fragment);
});

test("prompt audit requires real declarations, registered operations and available skills for the role", async () => {
  const library = copy();
  const op = library.get("operator.contract").dependencies;
  op.capabilities.push("operator.skill.nonexistent", "business.graph", "factoryctl unregistered");
  op.skills.push("mao-foreman", "missing-skill");
  // platform-contract.ts imports and calls renderPrompt, but does not declare it.
  op.code.push({ path: "backend/src/platform-contract.ts", symbol: "renderPrompt", purpose: "invalid import" },
    { path: "backend/src/../src/operator.ts", symbol: "OperatorCoordinator", purpose: "unsafe path" });
  library.get("foreman.contract").dependencies.capabilities.push("operator.script.start");
  library.get("foreman.currentMessage").dependencies.context.push("missing");
  const issues = (await auditPrompts(api, library, root)).problems.join("\n");
  for (const fragment of ["operator.skill.nonexistent", "operator business.graph", "factoryctl unregistered",
    "unavailable skill mao-foreman", "unavailable skill missing-skill", "platform-contract.ts#renderPrompt",
    "backend/src/../src/operator.ts", "foreman operator.script.start", "missing context field foreman.currentMessage.missing"]) {
    expect(issues).toContain(fragment);
  }
});

test("prompt audit detects a stale compiled resource index without writing files", async () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-prompt-index-"));
  try {
    mkdirSync(join(temp, "prompts"));
    mkdirSync(join(temp, "backend/src"), { recursive: true });
    writeFileSync(join(temp, "backend/src/prompt-resources.ts"), "// old\n");
    writeFileSync(join(temp, "prompts/extra.yaml"), "id: new\n");
    expect((await auditPrompts(api, copy(), temp)).problems).toContain("prompt index: stale, run bun run prompt:index");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("prompt index regenerates all published skill mirrors and detects manual drift in check mode", () => {
  const temp = mkdtempSync(join(tmpdir(), "mao-skill-mirrors-"));
  try {
    for (const { source } of skillMirrors) {
      mkdirSync(dirname(join(temp, source)), { recursive: true });
      writeFileSync(join(temp, source), promptResources[source].replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"));
    }
    syncPromptFiles(temp, false);
    syncPromptFiles(temp, true);
    for (const { name } of skillMirrors) {
      const path = join("skills", name, "SKILL.md");
      expect(readFileSync(join(temp, path), "utf8")).toBe(readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n"));
      writeFileSync(join(temp, path), "stale");
      expect(() => syncPromptFiles(temp, true)).toThrow("Stale skills/" + name);
      expect(readFileSync(join(temp, path), "utf8")).toBe("stale");
      syncPromptFiles(temp, false);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("Foreman mailbox preserves rejection codes while localizing recovery guidance, help and research steps", async () => {
  for (const promptLocale of ["en-US", "zh-CN"] as const) {
    const mailbox = openForemanMailbox({
      inboxId: "feedback", systems: new Set(["factory"]), projectSystem: () => "factory",
      promptLocale, canWrite: () => true, ownsClaim: () => true,
      research: { execute: async () => { throw Error("offline"); } },
    }, async () => { throw Error("a malformed run cannot execute"); });
    try {
      const options = { ctl: mailbox.root, timeoutMs: 3000, pollIntervalMs: 5 };
      const run = await request("business.run", { systemId: "factory", inputs: { field: "wrong" } }, options);
      expect(run.error?.code).toBe("BUSINESS_RUN_INPUTS_INVALID");
      expect(run.error?.message).toContain("business.run.parameters");
      const question = await request("operator.signal", {}, options);
      expect(question.error?.code).toBe("FOREMAN_OPERATION_INVALID");
      expect(question.error?.message).toContain("input=project_upload");
      const help = await request("management.help", { op: "research.browser.open" }, options);
      const research = await request("research.search", { query: "example" }, options);
      const next = (research.error?.detail?.research as { nextAction?: string })?.nextAction;
      expect(next).toContain("research.browser.*");
      for (const message of [run.error?.message, question.error?.message, JSON.stringify(help.result), next]) {
        expect(/\p{Script=Han}/u.test(message!)).toBe(promptLocale === "zh-CN");
      }
    } finally {
      await mailbox.stop();
      mailbox.remove();
    }
  }
});
