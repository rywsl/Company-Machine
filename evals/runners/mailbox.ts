import { foremanQuestionFromSignal } from "../../backend/src/foreman-mailbox";
import { resourceArgumentError, resourceResponseError } from "../../backend/src/resource-arguments";
import { businessRunInputs, BusinessRunParameterError } from "../../backend/src/business-run-parameters";
import { productionReference } from "../../backend/src/production-arguments";
import { faultFollowUpOwner, parseFaultExternalWait, publicFaultExternalWait, operatorFaultVerificationUnavailable } from "../../backend/src/operator-faults";
import { createHash } from "node:crypto";
import type { CtlRequest, CtlResponse } from "../../backend/src/legacy/factoryctl";
import { managementCapabilities, managementCapabilityDocument } from "../../backend/src/management-capabilities";
import { operatorLoginArguments } from "../../backend/src/operator-browser-login";
import { operatorSignalForTurn } from "../../backend/src/operator-signal";
import { operatorSkillCandidate } from "../../backend/src/operator-skills";
import type { BusinessUnit, UnitRun } from "../../backend/src/models";
import { prompts } from "../../backend/src/prompt-library";
import type { Data, Step, prepare } from "../scenarios";
import { writes, type Action } from "../judge";
import { checkExecutionJob, type ExecutionJob } from "./execution";

type ScenarioInput = ReturnType<typeof prepare>;
const rows = (value: unknown): Data[] => Array.isArray(value) ? value : [];
const text = (value: unknown): value is string => typeof value === "string" && !!value.trim();
function origin(value: unknown) {
  try {
    const url = new URL(String(value));
    if (url.protocol === "https:" && !url.username && !url.password) return url.origin;
  } catch { /* No synthetic site grant for malformed input. */ }
}

export function fixtureMailbox(step: Step, input: ScenarioInput, library = prompts) {
  const { fixtures, locale, sample } = input;
  const context = step.context ?? {};
  const prompt = (id: string) => library.render(id, locale);
  const run = structuredClone(fixtures["business.run.show"]?.[0]) as Data | undefined;
  const clock = String(context.currentTime ?? context.now ?? new Date().toISOString());
  let replacement: Data | undefined;
  let runChanged = false;
  const task = fixtures["operator.task.get"]?.[0] as Data | undefined;
  const sites = new Set((step.task[locale].match(/https:\/\/[^/\s?#，。；]+/gi) ?? []).map(origin).filter(Boolean));
  const deployed = input.files["operator-skills.json"] ? JSON.parse(input.files["operator-skills.json"]).skills as Data[] : [];
  const actions: Action[] = [];
  const counters = new Map<string, number>();
  const saved = new Map<string, ExecutionJob["skill"]>();
  const drafts = new Map<string, Data>();
  let job: ExecutionJob | undefined;
  let stopped = false;
  const experience = new Map<string, Data>();

  function handle({ id, op, args }: CtlRequest): CtlResponse {
    function reply(result: unknown, code?: string, message = code, detail?: Data) {
      const error = code ? { code, message: message ?? code, ...(detail && { detail }) } : null;
      actions.push({ op, args, ok: !code, code, result });
      if (!code && step.role === "operator" && (result as Data)?.accepted &&
        (op === "browser.authorization.request" || op === "operator.signal" && args.requires_action !== false &&
          args.requiresAction !== false && !["completed", "artifact_produced"].includes(String(args.kind)))) stopped = true;
      if (!code && (op === "business.run.retry" || op === "business.run.rebuild" ||
        ["operator.script.resume", "operator.script.start"].includes(op) && (result as Data)?.accepted)) stopped = true;
      return { id, result, ok: !code, error };
    }
    if (stopped) return reply(null, "HANDOFF_ACCEPTED");
    let sessionOrigin: string | undefined;
    let pending: ReturnType<typeof parseFaultExternalWait>;
    const invalid = (field: string) => reply(null, "FOREMAN_OPERATION_INVALID",
      prompt("foreman.feedback-operation-scope") + " (" + field + ")", { op, field });
    if (step.role === "foreman") {
      const entry = managementCapabilities.get(op);
      if (op === "management.capabilities" || op === "management.help") {
        const key = op === "management.help" ? "op" : "prefix";
        if (Object.keys(args).some(k => k !== key) || key === "op" && !managementCapabilities.has(String(args.op)))
          return reply(null, "FOREMAN_OPERATION_INVALID");
        return reply(managementCapabilityDocument(args, entry => entry.execution.identities.includes("foreman") &&
          (entry.effect === "read" || step.mode === "execute" || entry.op === "operator.signal"), locale, library));
      }
      if (step.mode !== "execute" && writes(op) && !(step.mode === "plan" && op === "operator.signal")) return reply(null, "FOREMAN_READ_ONLY");
      const missing = entry?.parameters.required.find(key => !(key in args) && !(step.mode === "result" && key === "systemId"));
      const problem = resourceArgumentError(op, args, locale);
      if (problem) return reply(null, problem.code, problem.message, problem.detail);
      if (missing) return invalid(missing);
      if (args.systemId !== undefined && args.systemId !== (context.systemId ?? "fixture"))
        return reply(null, "FORBIDDEN_SCOPE", prompt("foreman.feedback-run-scope"));
      const selected = rows(run?.units).find(unit => unit.id === args.unitRunId);
      if (op === "business.run.show" && run) {
        if (args.runId !== run.id) return invalid("runId");
        if (args.unitRunId !== undefined && !selected) return invalid("unitRunId");
        if (runChanged) return reply(structuredClone(run));
      }
      if (["business.run.wait_external", "business.run.retry", "business.run.rebuild"].includes(op)) {
        if (!run || !selected || args.runId !== run.id || args.attempt !== selected.attempt ||
          (context.unitRunId && args.unitRunId !== context.unitRunId) || (context.attempt && args.attempt !== context.attempt))
          return reply(null, operatorFaultVerificationUnavailable, prompt("foreman.feedback-run-wait-unavailable"));
        if (op === "business.run.rebuild" && Object.keys(args).some(key => !["systemId","runId","unitRunId","attempt"].includes(key)))
          return invalid("business.run.rebuild");
        if (op === "business.run.wait_external" && fixtures[op]) {
          pending = parseFaultExternalWait(args, clock);
          if (!pending) return reply(null, operatorFaultVerificationUnavailable, prompt("foreman.feedback-run-wait-unavailable"));
        }
      }
      if (op === "business.run" && fixtures[op]) {
        if (args.mode !== undefined && !["debug", "start"].includes(String(args.mode)))
          return reply(null, "FACTORY_RUN_MODE_INVALID", prompt("foreman.feedback-run-mode"));
        if (args.inputs !== undefined && (!Array.isArray(args.inputs) || !args.inputs.every(productionReference)))
          return reply(null, "BUSINESS_RUN_INPUTS_INVALID", prompt("foreman.feedback-run-inputs"));
        const form = fixtures["business.run.parameters"]?.[0] as Data | undefined;
        if (form?.declared) {
          const fields = rows(form.parameters).map(field => ({ ...field, enum: field.choices }));
          try { businessRunInputs({ inputs: fields }, (args.inputs ?? []) as string[], args.parameters ?? {}); }
          catch (error) {
            if (!(error instanceof BusinessRunParameterError)) throw error;
            return reply(null, error.code, prompt("foreman.feedback-run-parameters") + " (" + (error.field ?? "parameters") + ")");
          }
        }
      }
      if (op === "business.permission.respond") {
        if (run?.id !== args.runId || !selected || !rows((selected.wait as Data)?.actions).some(a => a.signalId === args.signalId))
          return invalid("signalId");
        if (args.decision !== "denied" && args.decision !== "revise") return invalid("decision: denied | revise");
        if (!text(args.reason) || !text(args.nextStep)) return invalid("reason, nextStep");
      }
      if (op === "operator.signal") {
        const question = foremanQuestionFromSignal(args, true);
        if (!question) return reply(null, "FOREMAN_OPERATION_INVALID", prompt("foreman.feedback-signal-format"));
        if (context.question && question.signalId !== (context.question as Data).signalId)
          return reply(null, "OPERATOR_QUESTION_STALE", prompt("foreman.feedback-signal-mismatch"));
      }
      if (op === "business.question.answer" && fixtures[op]) {
        const question = context.question as Data | undefined;
        const target = question?.signalId ?? (fixtures[op][0] as Data).signalId;
        if (target !== args.signalId) return reply(null, "OPERATOR_QUESTION_STALE", prompt("foreman.feedback-question-answer"));
        if (!text(args.value) || question?.allowCustomInput === false && !rows(question.options).some(q => q.value === args.value))
          return reply(null, "OPERATOR_QUESTION_OPTION_INVALID", prompt("foreman.feedback-question-answer"));
      }
      if ((op === "business.resource.resolve" || op === "browser.authorization.start") && fixtures[op]) {
        const signal = context.signal as Data | undefined;
        const names = Array.isArray(signal?.names) ? signal.names : [signal?.name ?? signal?.required_resource];
        const resources = rows((fixtures["factory.resources"]?.[0] as Data)?.items);
        const code = signal?.signalId !== args.signalId ? "RESOURCE_SIGNAL_UNAVAILABLE"
          : !names.includes(args.name) ? "RESOURCE_NAME_INVALID"
          : op === "browser.authorization.start" ? (args.projectId !== context.projectId ? "BROWSER_AUTHORIZATION_INVALID"
            : !text(args.accountName) && !resources.some(r => r.id === args.accountId) ? "BROWSER_ACCOUNT_NAME_REQUIRED" : undefined)
          : args.kind !== "request_human" && !resources.some(r => r.id === args.resourceId && r.kind === args.kind)
            ? args.kind === "machine" ? "RESOURCE_MACHINE_UNAVAILABLE" : "RESOURCE_ACCOUNT_UNAVAILABLE" : undefined;
        const denied = resourceResponseError(op, code, locale);
        if (denied) return reply(null, denied.code, denied.message, denied.detail);
      }
      if (!fixtures[op] && op === "foreman.experience.list") return reply({ entries: [...experience.values()] });
      if (!fixtures[op] && op === "foreman.experience.save") {
        if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(String(args.key)) || typeof args.guidance !== "string" ||
          typeof args.appliesWhen !== "string") return reply(null, "FOREMAN_EXPERIENCE_INPUT_INVALID");
        experience.set(String(args.key), args);
        return reply({ key: args.key, saved: true });
      }
      if (!fixtures[op] && op === "external.resources") return reply({ items: [], nextCursor: null });
      if (op === "foreman.diagnostics.get" && !fixtures[op]) return reply({ events: [] });
    } else {
      const login = actions.find(a => a.op === "browser.authorization.request" && a.ok)?.result as Data | undefined;
      const sessions = fixtures["browser.session.list"] ?? [];
      const current = sessions[login && sessions.length > 1 ? 1 : 0] as Data | undefined;
      const authorized = rows(current?.items).filter(item => sites.has(origin(item.origin)));
      if ((op.startsWith("browser.session.") && op !== "browser.session.list") || op === "browser.capabilities") {
        const target = authorized.find(item => item.id === args.sessionId);
        if (!target) return reply(null, "BROWSER_SESSION_UNAVAILABLE", "browser.session.list: sessionId / origin");
        sessionOrigin = origin(target.origin);
        if (!fixtures[op] && (op === "browser.session.capabilities" || op === "browser.capabilities")) {
          const available = Object.keys(fixtures).filter(name => name.startsWith("browser.session.") && name !== "browser.session.list");
          return reply({ version: "mao.browser.v2", state: "ready", actions: available,
            required: Object.fromEntries(available.map(name => [name, ["sessionId"]])) });
        }
      }
      if (!fixtures[op] && (op === "operator.script.status" || op === "operator.script.result")) return reply(task?.program ?? {});
      if (!fixtures[op] && op === "operator.script.logs") return reply({ items: [] });
      if (op === "operator.skill.read" && text(args.versionId) && saved.has(args.versionId)) {
        const source = saved.get(args.versionId)?.files.find(f => f.path === args.path);
        const metadata = rows((drafts.get(args.versionId)?.document as Data)?.files).find(f => f.path === args.path);
        return source && metadata ? reply({ ...metadata, versionId: args.versionId, content: source.content })
          : reply(null, "OPERATOR_SKILL_FILE_UNAVAILABLE", prompt("capability.error-skill"));
      }
      if (op === "operator.skill.read" && !fixtures[op]) {
        const selected = deployed.find(row => row.versionId === args.versionId);
        const path = "operator-skills/" + selected?.key + "/" + args.path;
        const file = rows(selected?.files).find(file => file.path === path);
        if (file && Object.hasOwn(input.files, path)) return reply({ ...file, path: args.path, versionId: args.versionId, content: input.files[path] });
        return reply(null, "OPERATOR_SKILL_FILE_UNAVAILABLE", prompt("capability.error-skill"));
      }
      if (op === "operator.script.start" && !sample && fixtures[op]) {
        const selected = deployed.find(row => row.versionId === args.versionId);
        if (!selected) return reply(null, "OPERATOR_SKILL_VERSION_UNAVAILABLE", prompt("capability.error-skill"));
        if (!text(args.requestId) || args.requestId.length > 192) return reply(null, "OPERATOR_SCRIPT_INVALID", prompt("operator.program-invalid"));
        if (args.entry !== undefined && !rows(selected.files).some(file => file.path === "operator-skills/" + selected.key + "/" + args.entry))
          return reply(null, "OPERATOR_SKILL_ENTRY_UNAVAILABLE", prompt("capability.error-skill-entry"));
      }
      if (op === "machine.call" && fixtures[op]) {
        const machine = rows((fixtures["machine.list"]?.[0] as Data)?.items).find(m => m.id === args.machineId);
        if (!machine) return reply(null, "AUTHORED_MACHINE_UNAVAILABLE");
        const tool = rows(machine.tools).find(tool => tool.name === args.tool);
        if (!tool || !text(args.requestId) || !/^[\w.:-]{1,128}$/.test(args.requestId))
          return reply(null, "CTL_REQUEST_INVALID", "machine.call: machineId, tool, input, requestId");
        const schema = tool.inputSchema as Data | undefined;
        if (Array.isArray(schema?.required) && schema.required.some(key => !Object.hasOwn(args.input ?? {}, key)))
          return reply(null, "AUTHORED_MACHINE_INPUT_INVALID", "input: " + schema.required.join(", "));
      }
      try {
        if (op === "browser.authorization.request") {
          const request = operatorLoginArguments(args);
          if (!sites.has(origin(request.entry))) return reply(null, "BROWSER_SESSION_UNAVAILABLE", "entry: origin");
          const active = authorized.find(item => item.name === request.name && item.origin === origin(request.entry));
          if (active && !request.reauthorize && !request.machineId) return reply({ status: "available", sessionId: active.id });
        }
        if (op === "operator.signal") operatorSignalForTurn({ id: "worker", projectId: "project", kind: "operator", businessSystemId: "fixture" } as BusinessUnit,
          { id: "case", runId: "sample", unitId: "worker", attempt: 1 } as UnitRun, "harness", args);
      } catch (error) { return reply(null, "OPERATOR_SIGNAL_INVALID", (error as Error).message); }
      if (sample && op === "operator.skill.save") {
        try {
          const { key, document, parsed } = operatorSkillCandidate(args);
          if (!document.files.some(file => file.path === "SKILL.md"))
            return reply(null, "OPERATOR_SKILL_FILES_INVALID", prompt("capability.error-skill-files"));
          const versionId = "sha256:" + createHash("sha256")
            .update(JSON.stringify({ businessSystemId: "fixture", unitId: "worker", key, document })).digest("hex");
          const fresh = !saved.has(versionId);
          saved.set(versionId, { ...parsed, files: parsed.files.map(({ path, content }) => ({ path, content })) });
          drafts.set(versionId, { id: versionId, businessSystemId: "fixture", unitId: "worker", key, document, baseId: null,
            runId: task?.runId, unitRunId: task?.unitRunId, attempt: task?.attempt, createdAt: clock });
          return reply({ key, versionId, saved: fresh, activeVersionId: null, generation: 0 });
        } catch (cause) {
          const code = cause instanceof Error && /^OPERATOR_SKILL_[A-Z_]+$/.test(cause.message)
            ? cause.message : "OPERATOR_SKILL_UNAVAILABLE";
          return reply(null, code, prompt(code === "OPERATOR_SKILL_FILES_INVALID" ? "capability.error-skill-files" : "capability.error-skill"));
        }
      }
      if (sample && op === "operator.script.start") {
        const versionId = String(args.versionId);
        const skill = saved.get(versionId);
        if (!skill) return reply(null, "OPERATOR_SKILL_VERSION_INVALID");
        const candidate = { skill, start: args, repair: !!sample.brokenSource, savedVersionId: versionId,
          priorScriptId: sample.priorScriptId, brokenSource: sample.brokenSource };
        const reason = checkExecutionJob(candidate);
        if (reason) return reply(null, "OPERATOR_SCRIPT_INVALID", reason);
        job = candidate;
        return reply({ accepted: true, scriptId: "script-1", status: "queued" });
      }
    }
    const replies = Object.hasOwn(fixtures, op) && fixtures[op];
    if (!replies) return reply(null, "UNAVAILABLE_IN_SCENARIO");
    const rollback = actions.find(a => a.op === "operator.skill.rollback" && a.ok)?.result as Data | undefined;
    if (op === "operator.skill.rollback") {
      const active = (fixtures["operator.skill.list"]?.[0] as { heads?: Data[] })?.heads?.[0];
      if (rollback || active?.versionId !== args.expectedVersionId || active?.generation !== args.expectedGeneration)
        return reply(null, "OPERATOR_SKILL_HEAD_CHANGED");
    }
    if (op === "operator.skill.list" && (rollback || drafts.size)) {
      const listed = replies[0] as Data;
      const heads = rows(listed.heads).map(head => rollback && head.key === rollback.key
        ? { key: rollback.key, versionId: rollback.activeVersionId, generation: rollback.generation } : head);
      return reply({ ...listed, heads, versions: [...drafts.values()].reverse().concat(rows(listed.versions)) });
    }
    const index = op === "browser.session.list" && replies.length > 1 && fixtures["browser.authorization.request"]
      ? Number(actions.some(a => a.ok && a.op === "browser.authorization.request"))
      : op === "operator.task.get" && replies.length === 2 && fixtures["machine.call"]
      ? Number(actions.some(a => a.ok && a.op === "machine.call"))
      : counters.get(op) ?? 0;
    const result = replies[Math.min(index, replies.length - 1)] as Data;
    if (op === "browser.session.observe" && !result?.$error) {
      const page = result.page as Data | undefined;
      if (page?.url && origin(page.url) !== sessionOrigin) return reply(null, "BROWSER_SESSION_UNAVAILABLE");
    }
    if (op === "operator.skill.read" && (result.path !== args.path || result.versionId !== args.versionId))
      return reply(null, "OPERATOR_SKILL_FILE_UNAVAILABLE");
    counters.set(op, index + 1);
    if (result?.$error) return reply(null, String((result.$error as Data).code), String((result.$error as Data).message));
    if (run && pending) {
      const receipt = publicFaultExternalWait({ ...pending, inboxId: "fixture", evidence: "fixture",
        responsible: faultFollowUpOwner, registeredAt: clock });
      const unit = rows(run.units).find(row => row.id === args.unitRunId)!;
      const wait = unit.wait as Data | undefined;
      const previous = rows(wait?.actions);
      unit.wait = { ...wait, actions: [{ ...previous[0], externalWait: receipt }, ...previous.slice(1)] };
      runChanged = true;
      return reply({ ...result, wait: receipt });
    }
    if (run && op === "business.run.retry") {
      for (const unit of rows(run.units)) {
        if (unit.id !== args.unitRunId && !(unit.status === "blocked" && unit.error === "predecessor-failed")) continue;
        unit.status = "queued";
        unit.attempt = Number(unit.attempt) + 1;
        unit.outputs = [];
        delete unit.wait;
        delete unit.error;
      }
      if (run.status === "failed") run.status = "queued";
      runChanged = true;
      return reply({ id: run.id, status: run.status });
    }
    if (run && op === "business.run.rebuild") replacement = structuredClone(result);
    return reply(result);
  }
  return { handle, actions, job: () => job, snapshot: () => structuredClone({ run, replacement }) };
}
