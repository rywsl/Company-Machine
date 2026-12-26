import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRuleProgram } from "../../mrl/rules";
import { FactoryError } from "../legacy/errors";
import { canonicalBytes, digestBytes, randomBearerToken } from "../legacy/foundation";
import type { BusinessUnit, UnitRun } from "../models";
import type { SqliteStore } from "../db";
import type { AsyncBusinessStore } from "../async-db";
import { insertIgnore } from "../sql";
import { commitSupervisedWrites } from "../machine-supervision";
import { nativePerceptionTools, type perceptionTools } from "../operator-perception";
import { Catalog, loadSource } from "./catalog";
import { Mcp2CliCatalogBridge, Mcp2CliLedger } from "../mcp2cli-ledger";
import { applicationProvider,type ApplicationHost } from "./application";
import { check, Fault, MAX, obj, own, parse, validate, surfaceRoute, routeSurface, type Source, type Obj, type SurfaceRoute } from "./common";

type Store = Pick<SqliteStore | AsyncBusinessStore,"db" | "getBusinessUnit"> & Partial<Pick<SqliteStore | AsyncBusinessStore,"appendEvent">>;
type Options = {
  root?: string; store: Store; operator: BusinessUnit; attempt: UnitRun; primaryMachineId?: string;
  synchronous: boolean; native: boolean; script?: boolean; applications?:ApplicationHost; active: () => Promise<boolean> | boolean;
  runtime?: { machineId: string; transition: (type: import("../machine-lifecycle-contract").MachineRuntimeLifecycleEvent["type"], details?: {
    configurationRef?: string; releaseId?: string; incidentId?: string; reason?: string;
  }) => Promise<unknown>; acquire?: (machineId: string, kind: "inside" | "application_mcp", releaseId?: string, configurationRef?: string) => Promise<{
    ready: () => Promise<void>; stop: () => Promise<void>; generation: number; configurationRef: string;
  }> };
};
type Permit = { id: string; operation: string; unitRunId: string; attempt: number; inputDigest: string; revision: string };
type Binding = { machineId: string; machineRef: string; operatorId: string; businessSystemId: string; sources: Source[]; approvals?: Permit[] };
type ActiveCall = { cancelled: boolean; permit?: string };
const digest = (value: unknown) => digestBytes(canonicalBytes(value));
const denied = (code: string) => new FactoryError(code, "工位能力未获授权、已变更或当前不可用");
const safeError = (cause: unknown) => cause instanceof FactoryError ? cause : denied(cause instanceof Fault ? cause.code : "CAPABILITY_UNAVAILABLE");

function loadBinding(options: Options) {
  check(options.root && options.primaryMachineId, "CAPABILITY_BINDING_REQUIRED");
  const file = join(options.root, "capabilities", "inside.json");
  const stat = lstatSync(file, { throwIfNoEntry:false });
  check(stat?.isFile() && stat.nlink === 1 && stat.size <= MAX, "CAPABILITY_BINDING_REQUIRED");
  const config = parse(readFileSync(file, "utf8"));
  check(config?.version === 1 && Array.isArray(config.bindings), "BAD_MANIFEST");
  const bindings = config.bindings.filter((item: Binding) => item.businessSystemId === options.operator.businessSystemId
    && item.operatorId === options.operator.id && item.machineId === options.primaryMachineId);
  check(bindings.length === 1 && Array.isArray(bindings[0].sources), "CAPABILITY_BINDING_REQUIRED");
  return bindings[0] as Binding;
}

export function foremanProjection(raw: Obj, unit: string): Obj {
  if (!own(raw, "mrl")) return raw;
  check(Object.keys(raw).length === 1 && typeof raw.mrl === "string" && Buffer.byteLength(raw.mrl) <= 32768,
    "CAPABILITY_PLAN_INVALID");
  const result = Object.create(null);
  try {
    const program = buildRuleProgram([{name:"inside/exposure.mrl",source:raw.mrl}]);
    check(!program.warnings.length, "CAPABILITY_PLAN_INVALID");
    const rows = program.evaluate({unit:[[unit]]}, 4096).rowsOf("proposal");
    check(rows.length > 0 && rows.length <= 256, "CAPABILITY_PLAN_INVALID");
    const resources: Obj = Object.create(null);
    const prompts: Obj = Object.create(null);
    for (const row of rows) {
      const [source, tool, surface] = row;
      check(row.length === 3 && typeof source === "string" && /^[a-z][a-z0-9_-]{0,20}$/.test(source)
        && typeof tool === "string" && (surface === "native" || surface === "cli"), "CAPABILITY_PLAN_INVALID");
      const resource = tool.match(/^resource:(.+)$/);
      const prompt = tool.match(/^prompt:(.+)$/);
      if (resource) {
        check(resource[1].length > 0 && resource[1].length <= 512 && !/[\r\n]/.test(resource[1]), "CAPABILITY_PLAN_INVALID");
        const current = resources[source] as {surface: string; allow: string[]}|undefined;
        check(!current || current.surface === surface, "AMBIGUOUS_PROJECTION");
        if (current) check(!current.allow.includes(resource[1]), "AMBIGUOUS_PROJECTION");
        resources[source] = current ?? {surface, allow: []};
        resources[source].allow.push(resource[1]);
      } else if (prompt) {
        check(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(prompt[1]), "CAPABILITY_PLAN_INVALID");
        const current = prompts[source] as {surface: string; allow: string[]}|undefined;
        check(!current || current.surface === surface, "AMBIGUOUS_PROJECTION");
        if (current) check(!current.allow.includes(prompt[1]), "AMBIGUOUS_PROJECTION");
        prompts[source] = current ?? {surface, allow: []};
        prompts[source].allow.push(prompt[1]);
      } else {
        check(!own(result, source+"."+tool), "AMBIGUOUS_PROJECTION");
        result[source+"."+tool] = surface;
      }
    }
    if (Object.keys(resources).length) result.resources = resources;
    if (Object.keys(prompts).length) result.prompts = prompts;
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw denied("CAPABILITY_PLAN_INVALID");
  }
  return result;
}

function projection(binding: Binding, plan: Obj, native: boolean) {
  const resourcesPlan = obj(plan.resources) ? plan.resources as Obj : {};
  const promptsPlan = obj(plan.prompts) ? plan.prompts as Obj : {};
  for (const [kind, value] of [["resources", resourcesPlan], ["prompts", promptsPlan]] as const) {
    check(!own(plan, kind) || obj(value), "CAPABILITY_PLAN_INVALID");
    for (const route of Object.values(value)) {
      check(surfaceRoute(route), "CAPABILITY_PLAN_INVALID");
      check(routeSurface(route) !== "native" || native, "NATIVE_MCP_REQUIRED");
    }
  }
  const selected = new Set(Object.keys(plan).filter(key => key !== "resources" && key !== "prompts"));
  const selectedSurfaces = new Set([
    ...Object.keys(resourcesPlan).map(source => "resource:" + source),
    ...Object.keys(promptsPlan).map(source => "prompt:" + source),
  ]);
  check(selected.size + selectedSurfaces.size > 0 && selected.size + selectedSurfaces.size <= 256, "CAPABILITY_PLAN_INVALID");
  const sources: Source[] = [];
  for (const item of binding.sources) {
    check(item.machine === binding.machineId && obj(item.allow) && !own(item, "bearerEnv") && !own(item, "authorization"), "BAD_SOURCE");
    const allow: Source["allow"] = Object.create(null);
    for (const [name, grant] of Object.entries(item.allow)) {
      const id = item.id + "." + name;
      if (!own(plan, id)) continue;
      check(selected.delete(id), "DUPLICATE_ACTION");
      const surface = plan[id];
      check(surface === "cli" || surface === "native", "CAPABILITY_PLAN_INVALID");
      check(surface !== "native" || native, "NATIVE_MCP_REQUIRED");
      allow[name] = { ...grant, surface };
    }
    const resources = resourcesPlan[item.id] as SurfaceRoute|undefined;
    const prompts = promptsPlan[item.id] as SurfaceRoute|undefined;
    if (resources) selectedSurfaces.delete("resource:" + item.id);
    if (prompts) selectedSurfaces.delete("prompt:" + item.id);
    const surfaces = (resources || prompts) ? {
      ...(resources && { resources }), ...(prompts && { prompts }),
    } as Source["surfaces"] : undefined;
    if (Object.keys(allow).length || surfaces) sources.push({ ...item, allow, ...(surfaces && { surfaces }) });
  }
  check(selected.size === 0, "ACTION_NOT_AVAILABLE");
  check(selectedSurfaces.size === 0, "ACTION_NOT_AVAILABLE");
  return sources;
}

function bindingDigest(binding: Binding, plan: Obj) {
  return digest([binding.businessSystemId,binding.operatorId,binding.machineId,binding.machineRef,binding.sources,plan]);
}

async function verify(options: Options, revision: string) {
  const { operator, store, attempt } = options;
  check(await options.active(), "CAPABILITY_CLAIM_ENDED");
  const binding = loadBinding(options);
  const live = await store.getBusinessUnit(operator.id);
  const machine = await store.getBusinessUnit(binding.machineId);
  check(live?.kind === "operator" && live.businessSystemId === operator.businessSystemId && live.projectId === operator.projectId
    && attempt.unitId === live.id && obj(live.metadata.capabilityPlan) && bindingDigest(binding, live.metadata.capabilityPlan) === revision,
    "CAPABILITY_REVISION_CHANGED");
  check(machine?.kind === "machine" && machine.status === "ready" && machine.businessSystemId === operator.businessSystemId
    && machine.machineRef === binding.machineRef && /^cas:\/\/sha256:[0-9a-f]{64}$/.test(binding.machineRef), "CAPABILITY_MACHINE_CHANGED");
  return binding;
}

export async function prepareInside(options: Options) {
  const { store, attempt, operator } = options;
  const plan = options.operator.metadata.capabilityPlan;
  if (plan === undefined) return;
  try {
    check(obj(plan), "CAPABILITY_PLAN_INVALID");
    const binding = loadBinding(options);
    const revision = bindingDigest(binding, plan);
    await verify(options, revision);
    const sources = projection(binding, foremanProjection(plan, options.operator.id), options.native && !options.script);
    const ledger = await new Mcp2CliLedger(options.store.db, undefined, undefined, {
      machine: context => { check(context.machineId === binding.machineId, "MCP2CLI_MACHINE_SCOPE"); },
      operator: context => { check(context.principalId === operator.id, "MCP2CLI_OPERATOR_SCOPE"); },
    }).open();
    const bridge = new Mcp2CliCatalogBridge(ledger, operator.id);
    const runtimeKind = sources.some(source => !!source.application) ? "application_mcp" : "inside";
    const runtimeLease = options.runtime?.acquire ? await options.runtime.acquire(options.runtime.machineId, runtimeKind, undefined, revision) : undefined;
    const runtimeStarted = runtimeLease ? true : options.runtime ? Boolean(await options.runtime.transition("start")) : false;
    const catalog = await new Catalog(sources,async source=>{
      if (!source.application) return loadSource(source);
      const {applications,store,attempt,operator}=options;
      check(applications && "appendEvent" in store && typeof store.appendEvent==="function","APPLICATION_NOT_APPROVED");
      const scope={businessSystemId:operator.businessSystemId,operatorId:operator.id,machineId:binding.machineId,
        unitRunId:attempt.id,attempt:attempt.attempt};
      const budget=digest([operator.businessSystemId,binding.machineId,attempt.id,source.id,source.application.recipeRef]);
      const history=await store.db.query<{change_id:string;status:string}>(
        "SELECT change_id,status FROM application_changes WHERE binding_id=? ORDER BY ordinal").all(budget);
      return applicationProvider(source,{host:applications,scope,
        execution:{bridge,owner:operator.id},
        pendingChanges:history.filter(item=>item.status==="pending").map(item=>item.change_id),
        remaining:history.some(item=>item.status!=="confirmed")?0:Math.max(0,2-history.length),
        confirmPending:async ids=>{
          check(ids.length>0 && ids.length<=2 && new Set(ids).size===ids.length,"APPLICATION_SETTING_UNKNOWN");
          const placeholders=ids.map(()=>"?").join(",");
          const before=await store.db.query<{change_id:string;status:string}>(
            `SELECT change_id,status FROM application_changes WHERE binding_id=? AND change_id IN (${placeholders})`).all(budget,...ids);
          check(before.length===ids.length && before.every(item=>item.status==="pending" || item.status==="confirmed"),
            "APPLICATION_SETTING_UNKNOWN");
          await store.db.query(`UPDATE application_changes SET status='confirmed'
            WHERE binding_id=? AND status='pending' AND change_id IN (${placeholders})`).run(budget,...ids);
          const latest=await store.db.query<{status:string}>("SELECT status FROM application_changes WHERE binding_id=?").all(budget);
          return latest.some(item=>item.status!=="confirmed")?0:Math.max(0,2-latest.length);
        },
        reserve:async remaining=>{
          const ordinal=3-remaining;
          const id=digest([budget,ordinal]);
          const change=await store.db.query(`INSERT INTO application_changes(change_id,unit_run_id,binding_id,ordinal,status)
            SELECT ?,id,?,?,'pending' FROM unit_runs WHERE id=? AND attempt=? AND status='running'
              AND (error IS NULL OR error<>'project-secret-updated')`).run(id,budget,ordinal,attempt.id,attempt.attempt);
          check(change.changes===1,"APPLICATION_CLAIM_ENDED");
          return async()=>{
            const updated=await store.db.query("UPDATE application_changes SET status='confirmed' WHERE change_id=? AND status='pending'").run(id);
            check(updated.changes===1,"APPLICATION_SETTING_UNKNOWN");
          };
        },
        active:async()=>{await verify(options,revision);},
        record:async data=>{await store.appendEvent!("application.lifecycle",{...scope,...data});},
      });
    }, {
      bridge,
      owner: operator.id,
      role: "operator",
      sourceGeneration: entry => `${entry.source.id}:inside:${revision}`,
      shouldLedger: entry => !entry.source.application,
    }).open();
    try {
      await verify(options, revision);
      if (runtimeLease) await runtimeLease.ready();
      else if (runtimeStarted) await options.runtime!.transition("ready", { configurationRef: revision });
      return new InsideSession(options, revision, catalog, runtimeStarted, runtimeLease);
    } catch (error) {
      await catalog.close();
      if (runtimeLease) await runtimeLease.stop().catch(() => undefined);
      else if (runtimeStarted) await options.runtime!.transition("degrade", { reason: error instanceof Error ? error.message : "Inside capability startup failed" }).catch(() => undefined);
      throw error;
    }
  } catch (error) { throw safeError(error); }
}

export class InsideSession {
  private readonly channel = randomBearerToken();
  private closed = false;
  private tail = Promise.resolve();
  private readonly activeCalls = new Map<string, ActiveCall>();
  constructor(private options: Options, readonly revision: string, private catalog: Catalog, private runtimeStarted = false,
    private runtimeLease?: { ready: () => Promise<void>; stop: () => Promise<void>; generation: number; configurationRef: string }) {}

  summary() {
    return { revision:this.revision, native:this.catalog.list("native").map(t => t.id), cli:this.catalog.list("cli").map(t => t.id),
      command:"bun --no-env-file mcp2cli.mjs" };
  }

  nativeChannel() { return this.catalog.list("native").length ? this.channel : undefined; }

  handle(op: string, args: Record<string, unknown>, script = false) {
    const next = this.tail.then(() => this.run(op, args, script)).catch(error => { throw safeError(error); });
    this.tail = next.then(() => {}, () => {});
    return next;
  }

  async cancel(args: Record<string, unknown>, script = false) {
    await verify(this.options, this.revision);
    const surface = args.surface;
    check(surface === "cli" || surface === "native" && !script && this.options.native && args.channel === this.channel, "ACTION_NOT_AVAILABLE");
    const token = typeof args.callToken === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(args.callToken) ? args.callToken : undefined;
    check(token, "CAPABILITY_CANCEL_INVALID");
    const call = this.activeCalls.get(token);
    if (!call) return { status: "not_found" };
    call.cancelled = true;
    if (call.permit) {
      await this.options.store.db.query("UPDATE capability_effects SET state='cancel_requested' WHERE call_id=? AND state='pending'").run(call.permit);
      return { status: "effect_unknown" };
    }
    return { status: "cancel_requested" };
  }

  async resource(op: string, args: Record<string, unknown>, script = false) {
    await verify(this.options, this.revision);
    const surface = args.surface;
    check(surface === "cli" || surface === "native" && !script && this.options.native && args.channel === this.channel, "ACTION_NOT_AVAILABLE");
    if (op === "capability.resource.list") return this.catalog.resources(surface as "native"|"cli");
    if (op === "capability.prompt.list") return this.catalog.prompts(surface as "native"|"cli");
    check(typeof args.uri === "string" || typeof args.name === "string", "CAPABILITY_RESOURCE_INVALID");
    if (op === "capability.resource.read") return this.catalog.readResource(args.uri as string, surface as "native"|"cli");
    if (op === "capability.resource.subscribe") return this.catalog.subscribeResource(args.uri as string, surface as "native"|"cli");
    if (op === "capability.resource.unsubscribe") return this.catalog.unsubscribeResource(args.uri as string, surface as "native"|"cli");
    if (op === "capability.prompt.get") return this.catalog.getPrompt(args.name as string, obj(args.arguments) ? args.arguments : {}, surface as "native"|"cli");
    throw new FactoryError("CAPABILITY_RESOURCE_INVALID", "未知的资源或提示词操作");
  }

  private async run(op: string, args: Record<string, unknown>, script: boolean) {
    const token = typeof args.callToken === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(args.callToken) ? args.callToken : undefined;
    if (!token) return this.execute(op, args, script);
    const call: ActiveCall = { cancelled: false };
    this.activeCalls.set(token, call);
    try { return await this.execute(op, args, script, call); }
    finally { this.activeCalls.delete(token); }
  }

  private async execute(op: string, args: Record<string, unknown>, script: boolean, activeCall?: ActiveCall) {
    const cancellation = async () => {
      if (!activeCall?.cancelled) return;
      if (activeCall.permit) {
        await this.options.store.db.query("UPDATE capability_effects SET state='cancel_requested' WHERE call_id=? AND state='pending'").run(activeCall.permit);
        throw new FactoryError("CAPABILITY_WRITE_CANCELLED", "写操作已取消等待，实际效果未知");
      }
      throw new FactoryError("CAPABILITY_CANCELLED", "能力调用已取消");
    };
    check(!this.closed, "CAPABILITY_CLAIM_ENDED");
    const binding = await verify(this.options, this.revision);
    const surface = args.surface;
    check(surface === "cli" || surface === "native" && !script && this.options.native && args.channel === this.channel, "ACTION_NOT_AVAILABLE");
    if (op === "capability.list") return surface === "native" ? this.catalog.nativeTools() : this.catalog.list(surface);
    check(typeof args.id === "string", "ACTION_NOT_AVAILABLE");
    const item = this.catalog.describe(args.id, surface);
    if (op === "capability.describe") return item;
    check(op === "capability.call" && obj(args.input), "BAD_CALL");
    if (args.revision !== undefined) check(item.revision === args.revision, "STALE_REVISION");
    validate(args.input, item.inputSchema);
    if (args.dry === true) {
      if (item.effect === "read") check(!own(args, "apply") && !own(args, "requestId"), "READ_METADATA_FORBIDDEN");
      return { revision:item.revision, effect:item.effect, dispatched:false, inputDigest:digest(args.input) };
    }
    if (item.effect === "write") {
      check(args.apply === true, "WRITE_REQUIRES_APPROVAL");
      check(typeof args.requestId === "string" && /^[a-zA-Z0-9_.:-]{1,96}$/.test(args.requestId), "WRITE_REQUEST_INVALID");
      check(typeof args.revision === "string" && args.revision.length > 0, "WRITE_REQUIRES_REVISION");
    } else {
      check(!own(args, "apply") && !own(args, "requestId"), "READ_METADATA_FORBIDDEN");
    }
    const { store, attempt, operator } = this.options;
    let permit: string | undefined;
    let lookup:(()=>Promise<unknown>)|undefined;
    let approval:string|undefined;
    if (item.effect === "write") {
      const inputDigest = digest(args.input);
      const approvals = binding.approvals?.filter(entry => entry.unitRunId === attempt.id && entry.attempt === attempt.attempt
        && entry.operation === item.id && entry.inputDigest === inputDigest && entry.revision === item.revision);
      check(approvals?.length === 1 && /^[a-zA-Z0-9_.:-]{1,96}$/.test(approvals[0].id), "WRITE_REQUIRES_APPROVAL");
      check(args.requestId === approvals[0].id, "WRITE_REQUEST_MISMATCH");
      approval = digest(["mao.inside/1", operator.businessSystemId, binding.machineId, approvals[0].id]);
      permit=approval;
      const effectId=this.catalog.effectId(item.id,surface,args.input,item.revision);
      const columns = ["call_id","unit_run_id","operation_digest","state"];
      const current = await verify(this.options, this.revision);
      check(current.approvals?.some(value => digest(value) === digest(approvals[0])), "WRITE_REQUIRES_APPROVAL");
      const writes = [
        ...(effectId ? [{sql:insertIgnore(store.db.dialect??"sqlite","application_effect_keys",
          ["effect_id","call_id","unit_run_id"]),params:[effectId,approval,attempt.id]}] : []),
        { sql: insertIgnore(store.db.dialect ?? "sqlite", "capability_effects", columns, ["call_id"]),
          params:[permit, attempt.id, digest([item.id,item.revision,inputDigest]), "pending"] },
        { sql: `INSERT INTO unit_recovery_calls(unit_run_id,attempt,call_id,kind)
            SELECT id,attempt,?,'capability' FROM unit_runs WHERE id=? AND run_id=? AND unit_id=? AND attempt=? AND status='running'`,
          params:[permit,attempt.id,attempt.runId,operator.id,attempt.attempt] },
      ];
      try { await commitSupervisedWrites(store.db, this.options.synchronous, writes); }
      catch (error) {
        if (!(error instanceof Error) || error.message!=="SUPERVISION_REVISION_CONFLICT") throw error;
        if (effectId) {
          const previous=await store.db.query<{call_id:string}>("SELECT call_id FROM application_effect_keys WHERE effect_id=? AND unit_run_id=?")
            .get(effectId,attempt.id);
          check(previous,"CAPABILITY_ALREADY_RESERVED");
          permit=previous.call_id;
        }
        const previous=await store.db.query(`SELECT 1 FROM capability_effects e JOIN unit_recovery_calls c ON c.call_id=e.call_id
          AND c.unit_run_id=e.unit_run_id WHERE e.call_id=? AND e.unit_run_id=? AND c.attempt=? AND c.kind='capability'
          AND e.operation_digest=? AND e.state IN ('pending','cancel_requested')`).get(permit,attempt.id,attempt.attempt,digest([item.id,item.revision,inputDigest]));
        if (!previous || !(lookup=this.catalog.recovery(item.id,surface,args.input,item.revision))) throw denied("CAPABILITY_ALREADY_RESERVED");
      }
      if (activeCall) activeCall.permit = permit;
    }
    await cancellation();
    check(!this.closed && await this.options.active(), "CAPABILITY_CLAIM_ENDED");
    if (permit) {
      const current = await verify(this.options, this.revision);
      check(current.approvals?.some(value => value.unitRunId === attempt.id && value.attempt === attempt.attempt
        && value.operation === item.id && value.revision === item.revision && value.inputDigest === digest(args.input)
        && digest(["mao.inside/1", operator.businessSystemId, binding.machineId, value.id]) === approval), "WRITE_REQUIRES_APPROVAL");
    }
    let data: unknown;
    try {
      data = lookup ? await lookup() : await this.catalog.invoke(item.id, surface, args.input, item.revision, permit, {
        revision: item.revision,
        requestId: item.effect === "write" ? args.requestId as string : undefined,
      });
      await cancellation();
      if (permit) {
        const saved = await store.db.query("UPDATE capability_effects SET state='returned',result_digest=? WHERE call_id=? AND state IN ('pending','cancel_requested')")
          .run(digest(data), permit);
        check(saved.changes === 1, "EFFECT_UNKNOWN");
      }
    } catch (error) {
      if (error instanceof FactoryError && (error.message === "CAPABILITY_WRITE_CANCELLED" || error.message === "CAPABILITY_CANCELLED")) throw error;
      if (permit) throw denied("EFFECT_UNKNOWN");
      throw error;
    }
    await verify(this.options, this.revision);
    return { id:item.id, protocol:item.protocol, revision:item.revision, status:"returned", data };
  }

  async close() {
    this.closed = true;
    await this.tail;
    await this.catalog.close();
    if (this.runtimeLease) {
      await this.runtimeLease.stop().catch(() => undefined);
    } else if (this.runtimeStarted && this.options.runtime) {
      await this.options.runtime.transition("stop").catch(() => undefined);
      await this.options.runtime.transition("stopped").catch(() => undefined);
    }
  }
}

/** Internal tools are chosen by the platform. Foreman plans are restricted
 * to the separately authorized host providers. */
export function operatorCapabilityServers(contract: string, mailbox: string, container: boolean,
  inside?: InsideSession, perception?: ReturnType<typeof perceptionTools>) {
  const channel = inside?.nativeChannel();
  const tools = nativePerceptionTools(perception);
  if (!channel && !tools.length) return [];
  return [{ name: "mao-capabilities", command: container ? "bun" : process.execPath,
    args: ["--no-env-file", "--no-install", container ? "/factory/ctl/platform/mcp2cli.mjs" : join(contract,"mcp2cli.mjs"), "serve"],
    env: [{name:"MAO_OPERATOR_MAILBOX",value:container ? "/factory/operator" : mailbox},
      ...(channel ? [{name:"MAO_INSIDE_CHANNEL",value:channel}] : []),
      ...(tools.length ? [{name:"MAO_PERCEPTION_TOOLS",value:JSON.stringify(tools)}] : [])] }];
}
