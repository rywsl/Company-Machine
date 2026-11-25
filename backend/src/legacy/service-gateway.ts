import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { compileExpr } from "../../mrl/evaluator";
import { compileTemplate } from "../../mrl/template";
import { BOOL, DYN, STRING, list } from "../../mrl/types";
import type { EvalEnvironment } from "../../mrl/evaluator";
import type { Sandbox } from "../../runtime/podman";
import { FactoryError } from "./errors";
import { appendJobEvent } from "./jobs";
import type { Context } from "./context";
import { canonicalBytes, digestBytes, digestFile, type Clock } from "./foundation";
import type { Snapshot } from "./snapshot";
import { recipeEnv } from "./values";

type LongTask = { submit: { method: string; path: string }; poll: { method: string; path: string }; taskId: string; done: string; fetch: string; pollEvery: number };

export function unavailableServiceOperator(snapshot: Snapshot, stationRef: string, station: Record<string, any>, form: unknown) {
  if (form !== "service") return;
  const runtime = snapshot.key("OperatorRuntime", station.operator.runtime);
  if (snapshot.spec(runtime).kind !== "agent-cli") return;
  return {
    code: "SERVICE_AGENT_OPERATOR_UNAVAILABLE",
    message: "服务型 Agent 工位缺少隔离的 MCP 工具执行路径",
    detail: { station: stationRef, runtime },
  };
}

export type ServiceToolSpec = {
  name: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  parameters: Array<Record<string, unknown>>;
  description?: string;
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Map the supported OpenAPI 3 operation subset to deterministic tool specs. */
export function openapiToTools(document: unknown, allow?: readonly string[]): ServiceToolSpec[] {
  if (!object(document) || typeof document.openapi !== "string" || !document.openapi.startsWith("3.")) {
    throw new FactoryError("OPENAPI_INVALID", "OpenAPI 文档必须是 3.x 对象");
  }
  if (!object(document.paths)) throw new FactoryError("OPENAPI_INVALID", "OpenAPI 文档缺少 paths");
  // An omitted allow list keeps the production tool surface closed. Callers
  // must explicitly name the operation IDs they intend to expose.
  const selected = new Set(allow ?? []);
  const tools: ServiceToolSpec[] = [];
  const seen = new Set<string>();
  for (const [path, rawPath] of Object.entries(document.paths)) {
    if (!path.startsWith("/") || !object(rawPath)) continue;
    for (const method of ["get", "post", "put", "delete"] as const) {
      const operation = rawPath[method];
      if (!object(operation) || typeof operation.operationId !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(operation.operationId)) continue;
      const name = operation.operationId;
      if (!selected.has(name)) continue;
      if (seen.has(name)) throw new FactoryError("OPENAPI_UNSUPPORTED", "operationId 重复", { operationId: name });
      seen.add(name);
      const parameters = Array.isArray(operation.parameters) ? operation.parameters.filter(object) : [];
      tools.push({ name, method: method.toUpperCase() as ServiceToolSpec["method"], path, parameters, ...(typeof operation.description === "string" ? { description: operation.description } : {}) });
    }
  }
  const missing = [...selected].filter((name) => !seen.has(name));
  if (missing.length) throw new FactoryError("OPENAPI_UNSUPPORTED", "请求的 OpenAPI 工具不存在或不可映射", { missing });
  return tools.sort((left, right) => left.name.localeCompare(right.name));
}

export function mcpManifest(tools: readonly ServiceToolSpec[], format = "claude-json"): Record<string, unknown> {
  if (format !== "claude-json") throw new FactoryError("OPENAPI_UNSUPPORTED", "不支持的 MCP manifest 格式", { fmt: format });
  return {
    mcpServers: {
      factory: {
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? "",
          input_schema: tool.parameters.find((parameter) => object(parameter) && object(parameter.schema))?.schema ?? { type: "object" },
        })),
      },
    },
  };
}

function endpoint(value: unknown, field: string): { method: string; path: string } {
  if (typeof value !== "string") throw new FactoryError("LONG_TASK_INVALID", `缺少 ${field}`);
  const match = /^(GET|POST|PUT|DELETE) (\/[^\s]*)$/.exec(value.trim());
  if (!match || match[2].startsWith("//")) throw new FactoryError("LONG_TASK_INVALID", `${field} 格式不合法`, { field });
  return { method: match[1], path: match[2] };
}

function duration(value: unknown): number {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?(?:ms|s|m|h)$/.test(value.trim())) throw new FactoryError("LONG_TASK_INVALID", "poll_every 格式不合法");
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value.trim())!;
  const seconds = Number(match[1]) * ({ ms: 0.001, s: 1, m: 60, h: 3600 } as Record<string, number>)[match[2]];
  if (!Number.isFinite(seconds) || seconds <= 0) throw new FactoryError("LONG_TASK_INVALID", "poll_every 必须为正数");
  return seconds;
}

function parseLongTask(machine: Record<string, unknown>): LongTask {
  const operate = machine.operate;
  if (!operate || typeof operate !== "object" || Array.isArray(operate)) throw new FactoryError("LONG_TASK_INVALID", "Machine 缺少 operate");
  const value = (operate as Record<string, unknown>).long_task;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FactoryError("LONG_TASK_INVALID", "Machine 缺少 long_task");
  const task = value as Record<string, unknown>;
  if (typeof task.task_id !== "string" || !task.task_id.startsWith("/")) throw new FactoryError("LONG_TASK_INVALID", "task_id 必须是 JSON 指针");
  if (typeof task.done !== "string" || typeof task.fetch !== "string") throw new FactoryError("LONG_TASK_INVALID", "long_task 缺少 done 或 fetch");
  const longTask: LongTask = {
    submit: endpoint(task.submit, "submit"), poll: endpoint(task.poll, "poll"), taskId: task.task_id,
    done: task.done, fetch: task.fetch, pollEvery: duration(task.poll_every),
  };
  try {
    compileExpr(longTask.done, { environment: { response: DYN }, expect: BOOL });
    compileExpr(longTask.fetch, { environment: { response: DYN }, expect: list(STRING) });
  } catch (error) {
    throw new FactoryError("LONG_TASK_INVALID", error instanceof Error ? error.message : "long_task 表达式不合法");
  }
  return longTask;
}

function pointer(value: unknown, path: string): unknown {
  let current = value;
  for (const raw of path.split("/").slice(1)) {
    const key = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) throw new FactoryError("SERVICE_FAILED", "响应中缺少 task_id");
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function renderCall(value: unknown, environment: EvalEnvironment): unknown {
  if (typeof value === "string") return value.includes("{{") ? compileTemplate(value, { environment: { inputs: DYN, params: DYN } }).render(environment) : value;
  if (Array.isArray(value)) return value.map((item) => renderCall(item, environment));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderCall(item, environment)]));
  return value;
}

type ServiceEvents = {
  clock: Clock;
  event(jobId: string, type: string, data: Record<string, unknown>): void | Promise<void>;
  operation?: {
    prepare(requestDigest: string, providerDigest: string): Promise<{ state: string; task_id: string | null }>;
    begin(): Promise<boolean>;
    submitted(taskId: string, endpoint: LongTask["submit"]): Promise<void>;
    progress(taskId: string, state: "polling" | "fetching" | "completed", outputs?: Array<{ path: string; digest: string }>): Promise<void>;
  };
};

export class ServiceGateway {
  private readonly events: ServiceEvents;
  constructor(context: Context | ServiceEvents, private readonly snapshot: Snapshot) {
    this.events = "event" in context ? context : {
      clock: context.clock,
      event: (jobId, type, data) => appendJobEvent(context.db, context.ids, jobId, type, data, context.clock.now().toISOString()),
    };
  }

  async runRecipe(options: {
    stationKey: string; jobId: string; attempt: number; sandbox: Sandbox; inputs: Record<string, unknown>;
    params: Record<string, unknown>; timeoutS: number; attemptRoot: string; outDir: string; ctlDir: string; signal?: AbortSignal;
    retryReads?: boolean;
  }): Promise<{ taskId: string; fetches: string[] }> {
    const state = { phase: "submit", task_id: "", polls: 0, last_status: null, fetches: [] as string[] };
    const serviceFile = join(options.ctlDir, "service.json");
    const writeState = async () => { await Bun.write(serviceFile, JSON.stringify(state)); };
    const recordFailure = async (error: unknown) => {
      const failure = error instanceof FactoryError
        ? { code: error.code, message: error.message, ...(error.detail ? { detail: error.detail } : {}) }
        : { code: "SERVICE_FAILED", message: error instanceof Error ? error.message : String(error) };
      state.phase = "failed";
      (state as typeof state & { error?: typeof failure }).error = failure;
      await writeState().catch(() => {});
      try {
        await this.events.event(options.jobId, "service.failed", { job: options.jobId, ...failure, ...(state.task_id ? { task_id: state.task_id } : {}), polls: state.polls });
      } catch { /* Preserve the original service failure when event persistence fails. */ }
    };
    try {
      const station = this.snapshot.spec(options.stationKey) as Record<string, any>;
      const machine = this.snapshot.spec(this.snapshot.key("Machine", station.machine)) as Record<string, any>;
      const runtime = machine.runtime?.service;
      if (!runtime || typeof runtime.name !== "string" || !Number.isSafeInteger(runtime.port) || runtime.port < 1 || runtime.port > 65535) {
        throw new FactoryError("LONG_TASK_INVALID", "runtime.service 缺少 name 或 port");
      }
      const longTask = parseLongTask(machine);
      if (!Number.isFinite(options.timeoutS) || options.timeoutS <= 0) throw new FactoryError("LONG_TASK_INVALID", "服务工位必须声明正数 timeout");
      const recipe = machine.recipes?.[station.recipe];
      if (!recipe || typeof recipe !== "object") throw new FactoryError("LONG_TASK_INVALID", "服务配方不存在");
      const environment = recipeEnv(options.inputs as any, options.params) as EvalEnvironment;
      const bodyPath = join(options.ctlDir, "service-body.json");
      const body = renderCall((recipe as Record<string, unknown>).call ?? {}, environment);
      const healthPath = typeof machine.operate?.openapi === "string" ? machine.operate.openapi : "/openapi.json";
      const operation = this.events.operation;
      const previous = await operation?.prepare(
        digestBytes(canonicalBytes(body)),
        digestBytes(canonicalBytes({ runtime, longTask, healthPath, epoch: this.snapshot.epoch, station: options.stationKey })),
      );
      if (previous?.state === "submitting" || previous?.state === "outcome_unknown") {
        throw new FactoryError("SERVICE_OUTCOME_UNKNOWN", "供应商提交结果未知，须对账后继续", { job: options.jobId });
      }
      await Bun.write(bodyPath, JSON.stringify(body));
      const stdout = join(options.attemptRoot, "logs", "service.stdout");
      const stderr = join(options.attemptRoot, "logs", "service.stderr");
      const execute = async (args: string[], timeoutMs = Math.max(1000, options.timeoutS * 1000)) => {
        options.signal?.throwIfAborted();
        const result = await options.sandbox.exec(["/opt/factory/bin/factoryctl", "service", ...args], { timeoutMs, stdout, stderr });
        if (result.timedOut || result.exitCode !== 0) throw new FactoryError("SERVICE_FAILED", "factoryctl service 执行失败", { exit_code: result.exitCode, timed_out: result.timedOut });
        const text = existsSync(stdout) ? await Bun.file(stdout).text() : "";
        try { return JSON.parse(text.trim().split(/\r?\n/).at(-1) || "{}"); } catch { throw new FactoryError("SERVICE_FAILED", "服务响应不是 JSON"); }
      };
      if (healthPath) {
        try {
          const healthUrl = new URL(healthPath, `http://${runtime.name}:${runtime.port}`).href;
          await execute(["openapi", "--url", healthUrl, "--out", "/factory/ctl/openapi.json"]);
        } catch (error) {
          throw new FactoryError("SERVICE_UNHEALTHY", "服务 OpenAPI 健康检查失败", { path: healthPath, reason: error instanceof FactoryError ? error.detail : error instanceof Error ? error.message : String(error) });
        }
      }
      let taskId = previous?.task_id;
      if (!taskId) {
        await writeState();
        if (operation) {
          if (!await operation.begin()) throw new FactoryError("SERVICE_OPERATION_CONFLICT", "服务提交已被认领", { job: options.jobId });
        } else {
          await this.events.event(options.jobId, "service.submit.started", { job: options.jobId, attempt: options.attempt });
        }
        const submitted = await execute(["submit", "--method", longTask.submit.method, "--path", longTask.submit.path, "--body", "/factory/ctl/service-body.json"]);
        const parsedTaskId = pointer(submitted, longTask.taskId);
        if (typeof parsedTaskId !== "string" || !parsedTaskId) throw new FactoryError("SERVICE_FAILED", "响应中的 task_id 不是字符串");
        taskId = parsedTaskId;
        if (operation) await operation.submitted(taskId, longTask.submit);
        else await this.events.event(options.jobId, "service.submit", { job: options.jobId, attempt: options.attempt, task_id: taskId, method: longTask.submit.method, path: longTask.submit.path });
      }
      state.task_id = taskId;
      await writeState();
      await operation?.progress(taskId, "polling");
      const started = this.events.clock.monotonic();
      const timeout = () => new FactoryError("SERVICE_TIMEOUT", "服务任务超时", { job: options.jobId, polls: state.polls, timeout_s: options.timeoutS });
      const remaining = () => {
        const seconds = options.timeoutS - (this.events.clock.monotonic() - started);
        if (seconds <= 0) throw timeout();
        return seconds;
      };
      const readResult = async (args: string[], retry: boolean) => {
        if (!options.retryReads) return execute(args);
        for (let attempt = 1; ; attempt++) {
          try { return await execute(args, Math.max(1, Math.ceil(remaining() * 1000))); }
          catch (error) {
            if (!(error instanceof FactoryError) || error.code !== "SERVICE_FAILED") throw error;
            if (error.detail?.timed_out === true) throw timeout();
            if (!retry || attempt >= 3 || typeof error.detail?.exit_code !== "number") throw error;
            await this.events.clock.sleep(Math.min(longTask.pollEvery, remaining()));
          }
        }
      };
      let response: any = undefined;
      while (true) {
        if (!options.retryReads && this.events.clock.monotonic() - started > options.timeoutS) throw timeout();
        await this.events.clock.sleep(options.retryReads ? Math.min(longTask.pollEvery, remaining()) : longTask.pollEvery);
        state.phase = "poll";
        const pollPath = longTask.poll.path.replaceAll("{task_id}", encodeURIComponent(taskId));
        response = await readResult(["poll", "--method", longTask.poll.method, "--path", pollPath], longTask.poll.method === "GET");
        state.polls += 1;
        state.last_status = response?.status ?? null;
        await writeState();
        await this.events.event(options.jobId, "service.poll", { job: options.jobId, polls: state.polls });
        let done = false;
        try { done = compileExpr(longTask.done, { environment: { response: DYN }, expect: BOOL }).evaluate({ response } as EvalEnvironment) === true; }
        catch (error) { throw new FactoryError("SERVICE_FAILED", error instanceof Error ? error.message : "done 表达式失败"); }
        if (!done) continue;
        let fetches: unknown;
        try { fetches = compileExpr(longTask.fetch, { environment: { response: DYN }, expect: list(STRING) }).evaluate({ response } as EvalEnvironment); }
        catch (error) { throw new FactoryError("SERVICE_FAILED", error instanceof Error ? error.message : "fetch 表达式失败"); }
        if (!Array.isArray(fetches) || fetches.some((item) => typeof item !== "string")) throw new FactoryError("SERVICE_FAILED", "fetch 表达式必须返回字符串列表");
        const outputs = station.outputs ?? {};
        const ports = Object.keys(outputs);
        if (ports.length !== 1) throw new FactoryError("LONG_TASK_INVALID", "服务工位必须恰好声明一个输出端口");
        const port = ports[0];
        const listOutput = String(outputs[port].type ?? "").startsWith("list<");
        const payload = this.snapshot.spec(this.snapshot.typeKey(String(outputs[port].type).replace(/^list</, "").replace(/>$/, ""))).payload ?? [];
        const required = Array.isArray(payload) ? payload.filter((item: any) => item && item.required !== false && typeof item.path === "string" && !item.path.includes("*")) : [];
        if (!fetches.length) throw new FactoryError("SERVICE_FAILED", "服务没有取回产物");
        await operation?.progress(taskId, "fetching");
        const outputPaths = new Set<string>();
        for (const [index, source] of (fetches as string[]).entries()) {
          // Keep the container path POSIX-shaped until LocalProvider maps it
          // to the host mount. Node's Windows `join` would turn this into a
          // drive-relative path and bypass the virtual mount mapping.
          const path = [port, ...(listOutput ? [String(index)] : []), required.length === 1 ? basename(required[0].path) : `output-${index}`].join("/");
          const destination = `/factory/out/${path}`;
          const args = source.startsWith("/")
            // Keep file arguments virtual so factoryctl can enforce the mount roots after sandbox entry.
            ? [`--path=${source}`, `--dest=${destination}`]
            : ["--url", source, "--dest", destination];
          await readResult(["fetch", ...args], true);
          outputPaths.add(path);
          state.fetches.push(source);
        }
        state.phase = "done";
        await writeState();
        if (operation) {
          const outputDigests = await Promise.all([...outputPaths].map(async (path) => ({ path, digest: await digestFile(join(options.outDir, path)) })));
          await operation.progress(taskId, "completed", outputDigests);
        } else {
          await this.events.event(options.jobId, "service.fetch", { job: options.jobId, count: state.fetches.length });
        }
        return { taskId, fetches: state.fetches };
      }
    } catch (error) {
      await recordFailure(error);
      throw error;
    }
  }
}
