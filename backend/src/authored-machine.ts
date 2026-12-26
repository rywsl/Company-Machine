import { machineBaseImage } from "../runtime/machine-service-ports";
import { bindingDifference, callBinding, pinnedDefinition, sharedOutputScope } from "./machine-call-receipt";
import type { MachineTrial } from "./machine-development-types";
import { chmodSync, existsSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { confirmInstallerExit, copyMachineSource, localMachineDatabase, prepareLocalMachine } from "./machine-local";
import type { ContainerProvider, Sandbox } from "../runtime/podman";
import { authoredProjectSourceFormat, extractAuthoredProjectSource } from "./authored-project-source";
import { readResourceTree } from "./resource-tree";
import type { ExecutionPlane } from "./execution-plane";
import { type AuthoredMachineState } from "./authored-machine-state";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes, randomUuid } from "./legacy/foundation";
import type { Artifact, BusinessUnit, Project, ProjectSource } from "./models";
import type { BlobProvider } from "./providers";
import type { PrepareProjectSources } from "./project-source-mounts";
import type { BrowserMachineRuntime } from "./browser-machine";
import type { MachinePostgres, MachinePostgresGrant } from "./machine-postgres";
import { validateInlineSchema } from "../mrl/factory/schema";

export { asyncAuthoredMachineState, syncAuthoredMachineState } from "./authored-machine-state";

const image = machineBaseImage;
const codePath = "/mao/machine";
const runnerPath = "/mao/machine-input";
const resultPath = "/tmp/mao-machine-result.json";
const maxInputBytes = 256 * 1024;
const maxResultBytes = 1024 * 1024;
const retryLimit = 4;
const sourceReference = /^cas:\/\/sha256:[0-9a-f]{64}$/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/;
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function validateToolSchema(value: unknown, schema: unknown, code: string, message: string): void {
  if (schema === undefined) return;
  const definition = object(schema);
  if (!definition) throw new FactoryError(code, message);
  let errors;
  try {
    errors = validateInlineSchema(value, definition);
  } catch {
    throw new FactoryError(code, message);
  }
  if (errors.length) throw new FactoryError(code, `${message}: ${errors[0].path || "$"} ${errors[0].message}`);
}

export type AuthoredMachineTool = {
  name: string;
  entrypoint: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  effects?: string[];
  productKinds?: string[];
};
export type MachineProductDraft = Record<string, unknown>;
export type AuthoredMachineResult = {
  trial?: true;
  publishedSourceRef?: string;
  output: unknown;
  products: MachineProductDraft[];
  state: unknown;
  callId: string;
  originalAttempt?: number;
  replayed?: boolean;
  tool?: string;
  revisionId?: string;
  ownershipDigest?: string;
  configurationTaskRef?: string;
  sourceRef: string;
};
export type AuthoredMachineTerminalRequest = {
  machine: BusinessUnit;
  project: Project;
  caller: AuthoredMachineCaller;
  requestId: string;
  argv: string[];
  cwd?: string;
  stdin?: Uint8Array;
  env?: Record<string, string>;
  timeoutMs?: number;
  revisionId?: string;
  sourceRef?: string;
  active?: () => boolean | Promise<boolean>;
  accessGranted?: boolean;
};
export type AuthoredMachine = { sourceRef: string; entrypoint: string; access: "system" | "factory"; usage?: string; usesPostgres?: boolean; tools?: AuthoredMachineTool[] };
export type AuthoredMachinePublication = {
  projectId: string; sourceId: string; entrypoint: string; name: string; access?: AuthoredMachine["access"]; unitId?: string; usage?: string; usesPostgres?: boolean; tools?: AuthoredMachineTool[];
};
type PostgresCapability = { service: MachinePostgres; grant: (machine: BusinessUnit) => MachinePostgresGrant | undefined | Promise<MachinePostgresGrant | undefined> };
export type LocalMachineLifecycle = {
  acquire(machineId: string, sourceRef: string, releaseId?: string): Promise<{ generation: number; stop: () => Promise<void> }>;
};
export type AuthoredMachineCaller = {
  attempt?: number; productionContract?: string | null; unitInputs?: string[];
  unitId: string; runId: string; unitRunId: string; businessSystemId: string; projectId?: string; ownerToken?: string; revisionId?: string;
};
export type AuthoredMachineInvocation = {
  trial?: MachineTrial;
  review?: { artifactId: string; attempt: number };
  /** Populated only by the platform after checking delivery file grants. */
  reviewFiles?: NonNullable<Artifact["files"]>;
  /** Ordered CAS blocks resolved by the Operator mailbox against this UnitRun's grants. */
  programFiles?: Array<{ ref: string; digest: string; size: number }>;
  machine: BusinessUnit;
  project: Project;
  caller: AuthoredMachineCaller;
  requestId: string;
  input: unknown;
  tool?: string;
  revisionId?: string;
  sourceRef?: string;
  ownershipDigest?: string;
  configurationTaskRef?: string;
  active?: () => boolean | Promise<boolean>;
  accessGranted?: boolean;
};

const entrypointPath = (path: unknown): path is string => typeof path === "string"
  && path.length <= 512 && /\.(?:cts|mts|ts|cjs|mjs|js)$/.test(path)
  && path.split("/").every((part) => part !== "." && part !== ".." && /^[A-Za-z0-9_.-]+$/.test(part));

/** A review belongs to one registered product attempt, independent of mailbox request IDs. */
export function productReviewCallId(machineId: string, sourceRef: string, tool: string | undefined, unitRunId: string,
  attempt: number, artifactId: string, digest: string): string {
  return digestBytes(canonicalBytes(["mao.product-review/1", machineId, sourceRef, tool ?? "", unitRunId, attempt, artifactId, digest]));
}

export function productReviewFilesDigest(files: AuthoredMachineInvocation["reviewFiles"]) {
  return digestBytes(canonicalBytes((files ?? []).map(file => [file.ref, file.path ?? null, file.digest ?? null, file.size ?? null])));
}

export function parseAuthoredMachinePublication(value: unknown): AuthoredMachinePublication | undefined {
  const data = object(value);
  if (!data) return;
  const { projectId, sourceId, entrypoint, name, access, unitId, usage, usesPostgres, tools } = data;
  if (typeof projectId !== "string" || !identifier.test(projectId) || typeof sourceId !== "string" || !identifier.test(sourceId)
    || !entrypointPath(entrypoint) || typeof name !== "string" || !name.trim() || name.trim().length > 160
    || access !== undefined && access !== "system" && access !== "factory"
    || unitId !== undefined && (typeof unitId !== "string" || !identifier.test(unitId))
    || usage !== undefined && (typeof usage !== "string" || usage.trim().length > 2000)
    || usesPostgres !== undefined && typeof usesPostgres !== "boolean" || tools !== undefined && !validTools(tools)) return;
  return { projectId, sourceId, entrypoint, name: name.trim(), access, unitId, usage: usage?.trim(), usesPostgres,
    ...(tools ? { tools } : {}) };
}

function validTools(value: unknown): value is AuthoredMachineTool[] {
  return Array.isArray(value) && value.length <= 128 && value.every((item) => {
    const tool = object(item);
    return Boolean(tool && typeof tool.name === "string" && identifier.test(tool.name) && entrypointPath(tool.entrypoint)
      && (tool.inputSchema === undefined || object(tool.inputSchema) !== undefined)
      && (tool.outputSchema === undefined || object(tool.outputSchema) !== undefined)
      && (tool.effects === undefined || Array.isArray(tool.effects) && tool.effects.every((effect) => typeof effect === "string" && effect.length <= 128))
      && (tool.productKinds === undefined || Array.isArray(tool.productKinds) && tool.productKinds.every((kind) => typeof kind === "string" && kind.length <= 160)));
  });
}

export function authoredMachineDefinition(machine: BusinessUnit): AuthoredMachine | undefined {
  const definition = object(machine.metadata.authoredMachine);
  if (machine.kind !== "machine" || !machine.projectId || !definition) return;
  const { sourceRef, entrypoint, access, usage, usesPostgres, tools } = definition;
  if (typeof sourceRef !== "string" || !sourceReference.test(sourceRef) || machine.machineRef !== sourceRef || !entrypointPath(entrypoint)
    || access !== "system" && access !== "factory"
    || usesPostgres !== undefined && typeof usesPostgres !== "boolean" || tools !== undefined && !validTools(tools)) return;
  return { sourceRef, entrypoint, access, ...(typeof usage === "string" && usage.length <= 2000 && usage ? { usage } : {}), ...(usesPostgres ? { usesPostgres: true } : {}), ...(tools ? { tools } : {}) };
}

export function authoredMachineForCaller(machine: BusinessUnit, businessSystemId: string, accessGranted = false): AuthoredMachine | undefined {
  const definition = authoredMachineDefinition(machine);
  if (machine.status === "ready" && (definition?.access === "factory" || machine.businessSystemId === businessSystemId || accessGranted)) return definition;
}

function authoredSource(source: ProjectSource, ref: string): boolean {
  return source.kind === "uploaded_file" && source.metadata.format === authoredProjectSourceFormat
    && (source.fileRef === ref || Array.isArray(source.metadata.revisions) && source.metadata.revisions.includes(ref));
}

async function prepareEntrypoint(prepareSources: PrepareProjectSources, project: Project, source: ProjectSource, ref: string, entrypoint: string) {
  const prepared = await prepareSources({
    ...project, sources: [{ ...source, fileRef: ref, metadata: { ...source.metadata, digest: ref.slice("cas://".length) } }],
  }, { cloneRepositories: false, strict: true }).catch(() => undefined);
  const directory = prepared?.mounts.find(({ index }) => index === 1)?.source;
  if (prepared && directory) {
    try {
      if (lstatSync(join(directory, ...entrypoint.split("/"))).isFile()) return { directory, close: prepared.close };
    } catch { /* Missing entrypoint is reported below. */ }
  }
  prepared?.close();
  throw new FactoryError("AUTHORED_MACHINE_SOURCE", "找不到 Machine 的源码快照或入口文件");
}

export async function prepareAuthoredMachinePublication(
  project: Project, input: AuthoredMachinePublication, previous: BusinessUnit | undefined, prepareSources: PrepareProjectSources,
): Promise<AuthoredMachine> {
  const source = project.sources.find(({ id }) => id === input.sourceId);
  const ref = source?.fileRef;
  if (!source || !ref || !sourceReference.test(ref) || !authoredSource(source, ref)) {
    throw new FactoryError("AUTHORED_MACHINE_SOURCE", "Machine 需要已归档的项目目录来源");
  }
  const existing = previous && authoredMachineDefinition(previous);
  if (input.unitId && (!existing || previous?.projectId !== project.id || previous.businessSystemId !== project.businessSystemId
    || previous.status === "archived")) {
    throw new FactoryError("AUTHORED_MACHINE_UNIT", "找不到此项目的可调用 Machine。首次发布请省略 unitId，随后用 business.graph 将返回的 unitId 绑定到 primaryMachineId。");
  }
  const prepared = await prepareEntrypoint(prepareSources, project, source, ref, input.entrypoint);
  for (const tool of input.tools ?? []) {
    try {
      if (!lstatSync(join(prepared.directory, ...tool.entrypoint.split("/"))).isFile()) throw new Error("missing");
    } catch {
      prepared.close();
      throw new FactoryError("AUTHORED_MACHINE_SOURCE", "找不到 Machine 工具的源码入口");
    }
  }
  prepared.close();
  const usage = input.usage ?? existing?.usage;
  const usesPostgres = input.usesPostgres ?? existing?.usesPostgres;
  return { sourceRef: ref, entrypoint: input.entrypoint, access: input.access ?? existing?.access ?? "system", ...(usage ? { usage } : {}),
    ...(usesPostgres ? { usesPostgres: true } : {}), ...(input.tools ? { tools: input.tools } : {}) };
}

/** The original path is a label. Only generated names are used on disk and in the read-only runner mount. */
async function stageMachineFiles(root: string, local: boolean, kind: "review" | "program",
  files: AuthoredMachineInvocation["reviewFiles"], blob?: Pick<BlobProvider, "get">) {
  if (!files?.length) return;
  const staged = [];
  const unavailable = () => kind === "program" ? new FactoryError("AUTHORED_MACHINE_PROGRAM_FILE", "程序文件不可用或内容与登记信息不符")
    : new FactoryError("AUTHORED_MACHINE_REVIEW_FILE", "质检文件不可用或内容与登记信息不符");
  if (!blob) throw unavailable();
  for (const [index, file] of files.entries()) {
    if (typeof file?.ref !== "string" || !sourceReference.test(file.ref)) throw unavailable();
    const digest = file.ref.slice("cas://".length);
    if (file.digest !== undefined && file.digest !== digest) throw unavailable();
    const bytes = await blob.get(digest).catch(() => { throw unavailable(); });
    if ((file.size !== undefined && file.size !== bytes.byteLength) || digestBytes(bytes) !== digest) throw unavailable();
    const name = kind + "-" + (index + 1);
    const copy = join(root, name);
    await writeFile(copy, bytes, { flag: "wx" });
    chmodSync(copy, local ? 0o400 : 0o444);
    staged.push({ path: file.path ?? name, localPath: local ? copy : runnerPath + "/" + name, digest, size: bytes.byteLength });
  }
  return staged;
}

const handler = (requestFile: string, outputFile: string) => `
const { entrypoint, input, state, caller, tool, reviewFiles, programFiles } = await Bun.file(${JSON.stringify(requestFile)}).json();
const { default: run } = await import(entrypoint);
if (typeof run !== "function") throw new Error("Machine entrypoint must have a default function export");
const result = await run({ input, state, caller, tool, ...(reviewFiles && { reviewFiles }), ...(programFiles && { programFiles }) });
if (!result || typeof result !== "object" || !Object.hasOwn(result, "output") || result.output === undefined) {
  throw new Error("Machine must return an object with a JSON output");
}
if (result.products !== undefined && (!Array.isArray(result.products) || result.products.length > 128 || result.products.some((item) => !item || typeof item !== "object" || Array.isArray(item)))) {
  throw new Error("Machine products must be an array of objects");
}
const payload = JSON.stringify({ output: result.output, products: result.products ?? [], state: result.state === undefined ? state : result.state });
if (Buffer.byteLength(payload) > ${maxResultBytes}) throw new Error("Machine result exceeds the size limit");
await Bun.write(${JSON.stringify(outputFile)}, payload);
`;

export class AuthoredMachineRuntime {
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly options: {
    provider: () => ContainerProvider;
    prepareSources: PrepareProjectSources;
    state: AuthoredMachineState;
    reviewBlob?: Pick<BlobProvider, "get">;
    execution?: () => Promise<ExecutionPlane>;
    browser?: BrowserMachineRuntime;
    desktopPerception?: import("./desktop-perception").DesktopPerceptionHost;
    perceptionRuntime?: import("./perception-runtime").PerceptionRuntime;
    postgres?: PostgresCapability;
    localLifecycle?: LocalMachineLifecycle;
  }) {}

  get browser() { return this.options.browser; }
  get desktopPerception() { return this.options.desktopPerception; }
  get perceptionRuntime() { return this.options.perceptionRuntime; }
  get executionPlane() { return this.options.execution; }

  invoke(request: AuthoredMachineInvocation): Promise<unknown> {
    return this.invokeWithReceipt(request).then((result) => result.output);
  }

  invokeWithReceipt(request: AuthoredMachineInvocation): Promise<AuthoredMachineResult> {
    const id = request.machine.id;
    const pending = this.tails.get(id) ?? Promise.resolve();
    const result = pending.catch(() => {}).then(() => this.run(request)).finally(() => {
      if (this.tails.get(id) === result) this.tails.delete(id);
    });
    this.tails.set(id, result);
    return result;
  }

  async execTerminal(request: AuthoredMachineTerminalRequest): Promise<{
    exitCode: number | null; timedOut: boolean; durationMs: number; stdout: string; stderr: string;
  }> {
    const definition = authoredMachineForCaller(request.machine, request.caller.businessSystemId, request.accessGranted);
    if (!definition || request.machine.projectId !== request.project.id || request.machine.businessSystemId !== request.project.businessSystemId) {
      throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 无法调用此 Machine");
    }
    if (this.options.execution) await (await this.options.execution()).ledger.requireUnbound(request.machine.id);
    const selectedSourceRef = request.sourceRef ?? definition.sourceRef;
    const source = request.project.sources.find((value) => authoredSource(value, selectedSourceRef));
    if (!source) throw new FactoryError("AUTHORED_MACHINE_SOURCE", "找不到 Machine 发布时的源码版本");
    const provider = this.options.provider();
    if (!provider || typeof provider.open !== "function") {
      throw new FactoryError("AUTHORED_MACHINE_RUNTIME", "Machine 运行时不可用");
    }
    const timeoutMs = request.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30 * 60_000) {
      throw new FactoryError("AUTHORED_MACHINE_INPUT", "Machine 终端超时时间无效");
    }
    const prepared = await prepareEntrypoint(this.options.prepareSources, request.project, source, selectedSourceRef, definition.entrypoint);
    const root = mkdtempSync(join(tmpdir(), "mao-machine-terminal-"));
    let sandbox: Sandbox | undefined;
    let localLifecycle: Awaited<ReturnType<LocalMachineLifecycle["acquire"]>> | undefined;
    try {
      if (request.active && !await request.active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Machine 调用已结束或重新启动");
      if (this.options.execution) await (await this.options.execution()).ledger.requireUnbound(request.machine.id);
      const local = provider.name === "local";
      if (local && this.options.localLifecycle) {
        localLifecycle = await this.options.localLifecycle.acquire(request.machine.id, selectedSourceRef, selectedSourceRef);
      }
      const directory = local ? await copyMachineSource(root,prepared.directory) : prepared.directory;
      if (local && request.cwd && (request.cwd.includes(":") || request.cwd.split(/[\\/]/).some(part => !part || part === "..")
        || !lstatSync(join(directory, request.cwd), { throwIfNoEntry: false })?.isDirectory())) {
        throw new FactoryError("AUTHORED_MACHINE_INPUT", "Machine 终端目录必须位于项目源码内");
      }
      const env = local ? await prepareLocalMachine(root, directory) : undefined;
      const containerfile = !local && ["Containerfile", "Dockerfile"].find((candidate) => existsSync(join(prepared.directory, candidate)));
      let terminalImage = image;
      let sourceMount: { source: string; target: string; readonly: boolean }[] = [{ source: directory, target: codePath, readonly: true }];
      if (containerfile && provider.buildImage) {
        const tag = "localhost/mao-managed/machine-terminal-" + selectedSourceRef.slice(13, 45);
        terminalImage = await provider.buildImage(prepared.directory, tag, { SOURCE_DATE_EPOCH: "0" }, join(prepared.directory, containerfile));
        sourceMount = [];
      } else if (!local) await provider.ensureImage?.(terminalImage);
      sandbox = await provider.open({
        name: "mao-terminal-" + randomUuid(), image: terminalImage, network: "none", workdir: sourceMount.length ? codePath : "/workspace",
        cpus: 1, memoryMb: 512, pids: 128, tmpMb: 64, ...(local ? { env } : { command: ["sleep", "180"] }),
        mounts: sourceMount,
      });
      const stdoutPath = join(root, "stdout");
      const stderrPath = join(root, "stderr");
      if (local && request.active && !await request.active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Machine 调用已结束或重新启动");
      const command = local && (request.argv[0] === "bun" || request.argv[0] === "node" && !Bun.which("node"))
        ? [process.execPath, "--no-env-file", ...(request.argv[1] === "run" ? ["--bun"] : []), ...request.argv.slice(1)] : request.argv;
      const execution = await sandbox.exec(command, {
        timeoutMs, stdout: stdoutPath, stderr: stderrPath,
        ...(request.cwd ? { workdir: sourceMount.length ? codePath + "/" + request.cwd : request.cwd } : {}),
        ...(request.stdin ? { stdin: request.stdin } : {}), ...(request.env ? { env: request.env } : {}),
      });
      if (Bun.file(stdoutPath).size > maxResultBytes || Bun.file(stderrPath).size > maxResultBytes) {
        throw new FactoryError("AUTHORED_MACHINE_RESULT", "Machine 终端输出过大");
      }
      const stdout = await Bun.file(stdoutPath).text();
      const stderr = await Bun.file(stderrPath).text();
      return { exitCode: execution.timedOut ? null : execution.exitCode, timedOut: execution.timedOut, durationMs: execution.durationMs, stdout, stderr };
    } finally {
      try {
        try {
          await sandbox?.close();
          if (provider.name==="local") confirmInstallerExit(root);
        } finally {
          try { await localLifecycle?.stop(); }
          finally { rmSync(root, { recursive:true, force:true, maxRetries:3 }); }
        }
      } finally {
        prepared.close();
      }
    }
  }

  private async run({ machine, project, caller, requestId, input, tool, revisionId, sourceRef, ownershipDigest, configurationTaskRef, trial, active, accessGranted, review, reviewFiles, programFiles }: AuthoredMachineInvocation): Promise<AuthoredMachineResult> {
    if (programFiles && (review || trial || reviewFiles || !active || !caller.ownerToken || machine.businessSystemId !== caller.businessSystemId)) {
      throw new FactoryError("AUTHORED_MACHINE_PROGRAM_FILE", "程序文件只能用于当前工位的正式调用");
    }
    if (review && (trial || !this.options.state.assertReview || !caller.ownerToken?.trim() || !Number.isSafeInteger(review.attempt)
      || review.attempt < 1 || caller.attempt !== review.attempt || typeof review.artifactId !== "string" || !review.artifactId.trim()
      || machine.businessSystemId !== caller.businessSystemId)) {
      throw new FactoryError("AUTHORED_MACHINE_REVIEW_FORBIDDEN", "质检需要当前工位的有效归属、尝试和已登记产物");
    }
    const definition = authoredMachineForCaller(machine, caller.businessSystemId, accessGranted);
    if (!definition || machine.projectId !== project.id || machine.businessSystemId !== project.businessSystemId) {
      throw new FactoryError("AUTHORED_MACHINE_UNAVAILABLE", "当前 Operator 无法调用此 Machine");
    }
    const pin = !trial && !review && this.options.execution
      ? await this.options.state.pinned?.(caller.runId, caller.businessSystemId, machine.id) : undefined;
    const effective = pinnedDefinition(machine,pin);
    const selectedSourceRef = sourceRef ?? pin?.sourceRef ?? definition.sourceRef;
    if (trial ? (trial.owner !== caller.unitId || trial.revisionId !== revisionId || trial.ownershipDigest !== ownershipDigest
      || trial.publishedSourceRef !== definition.sourceRef || trial.sourceRef !== selectedSourceRef || !this.options.state.assertTrial)
      : (revisionId || caller.revisionId || selectedSourceRef !== (pin?.sourceRef ?? definition.sourceRef))) {
      throw new FactoryError("MACHINE_REVISION_FORBIDDEN", "私有修订需要核对当前开发授权与已发布基线");
    }
    if (trial && definition.usesPostgres) throw new FactoryError("MACHINE_TRIAL_DATABASE_UNAVAILABLE", "私有试运行不能连接已发布 Machine 的数据库，请使用隔离的测试数据");
    const trialReceipt = trial ? { trial: true as const, publishedSourceRef: definition.sourceRef } : {};
    const invocation = { machineId: machine.id, sourceRef: selectedSourceRef, machineUpdatedAt: machine.updatedAt,
      ...(pin && { liveSourceRef: definition.sourceRef, frozenReleaseId: pin.releaseId }),
      ...(accessGranted && { requiresMachineGrant: true }),
      runId: caller.runId, unitRunId: caller.unitRunId, unitId: caller.unitId, businessSystemId: caller.businessSystemId, ownerToken: caller.ownerToken,
      ...(trial && { trial }), ...(review && { review }) };
    const source = project.sources.find((value) => authoredSource(value, selectedSourceRef)) ?? (sourceRef || pin ? {
      id: `machine-revision:${revisionId ?? selectedSourceRef.slice(-32)}`, projectId: project.id, kind: "uploaded_file" as const,
      fileRef: selectedSourceRef, metadata: { format: authoredProjectSourceFormat }, createdAt: project.updatedAt,
    } : undefined);
    if (!source) throw new FactoryError("AUTHORED_MACHINE_SOURCE", "找不到 Machine 发布时的源码版本");
    const selectedTool = tool === undefined ? undefined : definition.tools?.find((item) => item.name === tool);
    const changesExternalState = (item:AuthoredMachineTool) => item.effects?.some(effect => !["none","read","query"].includes(effect));
    // An unnamed call can still reach the default entrypoint of a write tool.
    const externalWrite = selectedTool ? changesExternalState(selectedTool) :
      definition.tools?.some(item => item.entrypoint===definition.entrypoint && changesExternalState(item));
    const eligible = this.options.execution && !definition.usesPostgres && !trial && !review && !programFiles && !reviewFiles?.length
      && !externalWrite
      && this.options.provider().name === "local";
    const requireUnbound = async () => {
      if (this.options.execution && !eligible) await (await this.options.execution()).ledger.requireUnbound(machine.id);
    };
    if (tool !== undefined && !selectedTool) throw new FactoryError("AUTHORED_MACHINE_TOOL", definition.tools?.length
      ? "Machine 工具不存在或未授权。请使用目录中声明的 tools[].name，不能用入口文件名代替。"
      : "此 Machine 未声明命名工具。调用 machine.call 时省略 tool，将业务操作放在 input 中。");
    validateToolSchema(input ?? null, selectedTool?.inputSchema, "AUTHORED_MACHINE_INPUT_SCHEMA", "Machine 工具输入不符合契约");
    const sharedScope = machine.businessSystemId === caller.businessSystemId ? undefined : sharedOutputScope(selectedTool);
    if (sharedScope === "declaration-required" || sharedScope === "caller-project" && !caller.projectId)
      throw new FactoryError("MACHINE_SHARED_OUTPUT_UNAUTHORIZED", "共享生产工具需要声明 productKinds 并绑定调用工位的项目");
    const entrypoint = selectedTool?.entrypoint ?? definition.entrypoint;
    const bytes = canonicalBytes(input ?? null);
    if (bytes.byteLength > maxInputBytes) throw new FactoryError("AUTHORED_MACHINE_INPUT", "Machine 输入过大");
    // A prefix outside the JSON alphabet separates file-backed inputs from every legacy input.
    const digest = programFiles ? digestBytes(Buffer.concat([Buffer.from("mao.program-files/1\0"),
      canonicalBytes([digestBytes(bytes), productReviewFilesDigest(programFiles)])])) : digestBytes(bytes);
    const reviewFilesDigest = review ? productReviewFilesDigest(reviewFiles) : undefined;
    const callId = review
      ? productReviewCallId(machine.id, selectedSourceRef, tool, caller.unitRunId, review.attempt, review.artifactId, digest)
      : trial
      ? digestBytes(canonicalBytes(["trial", machine.id, trial.key, trial.sourceRef, trial.publishedSourceRef, caller.unitRunId, requestId, tool ?? ""]))
      : digestBytes(canonicalBytes([machine.id, caller.unitRunId, requestId, tool ?? "", revisionId ?? caller.revisionId ?? ""]));
    const checkActive = async () => {
      if (active && !await active()) throw new FactoryError("AUTHORED_MACHINE_CALL_ENDED", "Operator 工位已结束或重新启动");
      if (trial) await this.options.state.assertTrial!(invocation);
      if (review) await this.options.state.assertReview!(invocation, callId);
    };
    const state = this.options.state;
    const conflict = () => new FactoryError("AUTHORED_MACHINE_CALL_CONFLICT", "请求 ID 已绑定其他输入或操作，请先核对原业务记录");
    const uncertain = () => definition.usesPostgres
      ? new FactoryError("AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN", "Machine 的数据库操作可能已完成，请核对业务记录",{callId})
      : new FactoryError("AUTHORED_MACHINE_OUTCOME_UNKNOWN", "Machine 写入结果待核对，请先检查原业务记录，勿重复提交",{callId});
    const capability = this.options.postgres;
    const pg = definition.usesPostgres ? await capability?.grant(machine) : undefined;
    const checkGrant = async () => {
      if (!definition.usesPostgres) return;
      const currentGrant = await capability?.grant(machine);
      if (!pg || currentGrant?.mode !== pg.mode || currentGrant?.resourceId !== pg.resourceId) {
        throw new FactoryError("MACHINE_POSTGRES_UNAVAILABLE", "Machine 需要 Foreman 批准的 PostgreSQL 资源");
      }
    };
    await requireUnbound();
    await checkGrant();
    const binding = callBinding(effective, caller, selectedSourceRef, tool, revisionId ?? caller.revisionId, ownershipDigest, pg, configurationTaskRef);
    // Changing the tool alias cannot turn a pending write into a new operation.
    // Keep existing database claim keys and the private trial/review namespaces.
    const operationId = !trial && !review
      ? digestBytes(canonicalBytes(["mao.machine-effect/1",machine.id,caller.unitRunId,requestId])) : callId;
    const effectId = pg ? callId : operationId;
    const effectDigest = pg || !externalWrite ? digest :
      digestBytes(canonicalBytes(["mao.machine-effect/1",binding,digest,reviewFilesDigest??null]));
    let localLifecycle: Awaited<ReturnType<LocalMachineLifecycle["acquire"]>> | undefined;
    try {
      for (let attempt = 0; attempt < retryLimit; attempt++) {
      await checkActive();
      const replay = await state.replay(callId);
      if (replay) {
        if (replay.digest !== digest) throw conflict();
        const saved = JSON.parse(replay.output) as Record<string, unknown>;
        if (review && (object(saved.review)?.artifactId !== review.artifactId || object(saved.review)?.attempt !== review.attempt
          || saved.reviewFilesDigest !== reviewFilesDigest || !Array.isArray(saved.products) || saved.products.length)) throw conflict();
        const difference = bindingDifference(saved?.binding, binding);
        if (difference) throw new FactoryError("AUTHORED_MACHINE_CALL_CONFLICT", "原调用绑定已变化，请核对回执后使用新的请求 ID。字段 " + difference);
        if (object(saved) && saved.__maoMachineResult === true) return {
          replayed: true, originalAttempt: Number(saved.attempt),
          ...trialReceipt, output: saved.output,
          products: Array.isArray(saved.products) ? saved.products as MachineProductDraft[] : [],
          state: saved.state,
          callId,
          ...(tool !== undefined && { tool }),
          ...(revisionId ?? caller.revisionId ? { revisionId: revisionId ?? caller.revisionId } : {}),
          ...(ownershipDigest && { ownershipDigest }),
          ...(configurationTaskRef && { configurationTaskRef }),
          sourceRef: selectedSourceRef,
        };
        return { ...trialReceipt, output: saved, products: [], state: undefined, callId,
          ...(tool !== undefined && { tool }), ...(revisionId ?? caller.revisionId ? { revisionId: revisionId ?? caller.revisionId } : {}), ...(ownershipDigest && { ownershipDigest }), ...(configurationTaskRef && { configurationTaskRef }), sourceRef: selectedSourceRef };
      }
      const previousClaim = await state.effectClaim(operationId) ?? (operationId!==callId ? await state.effectClaim(callId) : null);
      if (previousClaim) throw previousClaim.digest === effectDigest ? uncertain() : conflict();
      if (!localLifecycle && this.options.localLifecycle && this.options.provider().name === "local") {
        localLifecycle = await this.options.localLifecycle.acquire(machine.id, selectedSourceRef, binding.definition);
      }
      const current = await state.read(machine.id, trial);
      const connection = pg ? await capability!.service.connect({ businessSystemId: machine.businessSystemId, machineId: machine.id }, pg) : undefined;
      let started = false;
      try {
        // Only portable source-backed calls travel through the execution plane. A database relay,
        // trial or staged review file remains attached to its existing local execution boundary.

        const priorState = current ? JSON.parse(current.value) : null;
        const { unitId, runId, unitRunId, businessSystemId, projectId } = caller;
        if (eligible) {
          await state.trackCall?.(invocation, callId, "execution");
          await checkActive();
        }
        const dispatched = eligible ? await (await this.options.execution!()).runMachineWithReceipt({
          machineId: machine.id, callId, releaseId: pin?.releaseId ?? binding.definition, sourceRef: selectedSourceRef, entrypoint,
          effects: selectedTool?.effects,
          request: { input: input ?? null, state: priorState, tool, caller: { unitId, runId, unitRunId, businessSystemId, projectId } },
          active,
          callerGuard: { unitId, machineUpdatedAt: machine.updatedAt,
            ...(pin && { frozenReleaseId: pin.releaseId, liveSourceRef: definition.sourceRef }),
            ...(accessGranted && { requiresMachineGrant: true }), ...(caller.ownerToken && {
            claimSource: state.claimSource, ownerHash: digestBytes(canonicalBytes(caller.ownerToken)),
          }) },
        }) : undefined;
        const result = dispatched ? dispatched.value : await this.execute(project, source, definition, selectedSourceRef, entrypoint, tool, caller, input ?? null, priorState, connection,
          async () => {
            await requireUnbound();
            await state.trackCall?.(invocation, callId, pg ? "database" : "native");
            await checkActive();
            if (!pg && !externalWrite) return;
            await checkGrant();
            const previous = await state.claimEffect(effectId, effectDigest);
            if (previous !== null) throw previous === effectDigest ? uncertain() : conflict();
            started = true;
          }, reviewFiles, programFiles, trial?.tree);
        if (review && result.products.length) throw new FactoryError("AUTHORED_MACHINE_REVIEW_PRODUCTS", "质检 Machine 只能返回判定和证据，不能生成业务产物");
        validateToolSchema(result.output, selectedTool?.outputSchema, "AUTHORED_MACHINE_OUTPUT_SCHEMA", "Machine 工具输出不符合契约");
        if (sharedScope === "output-only" && result.products.length) {
          throw new FactoryError("MACHINE_SHARED_OUTPUT_UNAUTHORIZED", "共享查询不能生成业务产物，请声明生产工具和 productKinds");
        }
        if (selectedTool?.productKinds?.length) {
          const allowed = new Set(selectedTool.productKinds);
          if (result.products.some((item) => typeof item.kind !== "string" || !allowed.has(item.kind))) {
            throw new FactoryError("AUTHORED_MACHINE_OUTPUT_SCHEMA", "Machine 工具产物类型不符合契约");
          }
        }
        await checkActive();
        await checkGrant();
        if (await state.commit({
          ...invocation,
          ...(dispatched && { applyExecution: dispatched.apply }),
          callId, digest, revision: Number(current?.revision ?? 0), state: JSON.stringify(result.state),
          output: JSON.stringify({ __maoMachineResult: true, binding, attempt: caller.attempt ?? 1, ...trialReceipt, ...(trial && { revisionId, ownershipDigest, sourceRef: selectedSourceRef }),
            ...(review && { review, reviewFilesDigest }),
            output: result.output, products: result.products, state: result.state }),
        })) return { ...result, ...trialReceipt, callId, ...(tool !== undefined && { tool }), ...(revisionId ?? caller.revisionId ? { revisionId: revisionId ?? caller.revisionId } : {}), ...(ownershipDigest && { ownershipDigest }), ...(configurationTaskRef && { configurationTaskRef }), sourceRef: selectedSourceRef };
        if (trial) throw new FactoryError("MACHINE_TRIAL_STATE_CHANGED", "试运行状态发生变化，请核对原请求回执后继续");
        if (started) throw uncertain();
        // A lost claim or a changed publication is deterministic. Only a concurrent state write can be replayed.
        if (!await state.replay(callId) && Number((await state.read(machine.id))?.revision ?? 0) === Number(current?.revision ?? 0)) break;
      } catch (error) {
        if (started) throw uncertain();
        throw error;
      } finally { await connection?.close(); }
      }
      throw new FactoryError("AUTHORED_MACHINE_CALL_CONFLICT", "Machine 的源码、工位或共享状态已变更，请重试调用");
    } finally {
      await localLifecycle?.stop();
    }
  }

  private async execute(project: Project, source: ProjectSource, definition: AuthoredMachine, sourceRef: string, entrypoint: string, tool: string | undefined, caller: AuthoredMachineCaller, input: unknown,
    state: unknown, connection?: Awaited<ReturnType<MachinePostgres["connect"]>>, beforeExecute?: () => Promise<void>,
    reviewFiles?: AuthoredMachineInvocation["reviewFiles"], programFiles?: AuthoredMachineInvocation["programFiles"], tree = false) {
    const provider = this.options.provider();
    if (!provider || typeof provider.open !== "function") {
      throw new FactoryError("AUTHORED_MACHINE_RUNTIME", "Machine 运行时不可用");
    }
    const prepared = tree && this.options.reviewBlob
      ? await materializeTrial(this.options.reviewBlob, sourceRef, entrypoint)
      : await prepareEntrypoint(this.options.prepareSources, project, source, sourceRef, entrypoint);
    let root: string | undefined;
    let sandbox: Sandbox | undefined;
    try {
      root = mkdtempSync(join(tmpdir(), "mao-machine-"));
      const local = provider.name === "local";
      const directory = local ? await copyMachineSource(root,prepared.directory) : prepared.directory;
      const env = local ? await prepareLocalMachine(root, directory) : undefined;
      if (!local) chmodSync(root, 0o755);
      const request = join(root, "request.json");
      const runner = join(root, "run.ts");
      const output = join(root, "result.json");
      const staged = await stageMachineFiles(root, local, programFiles ? "program" : "review", programFiles ?? reviewFiles, this.options.reviewBlob);
      // Only the public caller identity is passed to the guest.
      const { unitId, runId, unitRunId, businessSystemId, projectId } = caller;
      await Bun.write(request, JSON.stringify({ entrypoint: local ? pathToFileURL(join(directory, entrypoint)).href : codePath + "/" + entrypoint, input, state, tool,
        ...(programFiles ? { programFiles: staged } : { reviewFiles: staged }), caller: {
        unitId, runId, unitRunId, businessSystemId, projectId,
      } }));
      await Bun.write(runner, handler(local ? request : runnerPath + "/request.json", local ? output : resultPath));
      if (!local) {
        chmodSync(request, 0o644);
        chmodSync(runner, 0o644);
        if (connection && !provider.supportsTcpForward?.()) throw new FactoryError("AUTHORED_MACHINE_RUNTIME", "容器运行时无法连接受控 PostgreSQL 资源");
        await provider.ensureImage?.(image);
      }
      sandbox = await provider.open({
        name: "mao-authored-" + randomUuid(), image, network: "none", workdir: codePath,
        ...(local ? { env: { ...env, ...(connection && localMachineDatabase(connection)) } }
          : { command: ["sleep", "180"], ...(connection ? { env: connection.env, tcpForward: connection.tcpForward } : {}) }),
        cpus: 1, memoryMb: 256, pids: 32, tmpMb: 16,
        mounts: [
          { source: directory, target: codePath, readonly: true },
          { source: root, target: runnerPath, readonly: true },
        ],
      });
      const stdout = join(root, "stdout");
      const stderr = join(root, "stderr");
      await beforeExecute?.();
      const execution = await sandbox.exec(local ? [process.execPath, "--no-env-file", "run", runner] : [
        "/bin/sh", "-c", 'exec bun --no-env-file run /mao/machine-input/run.ts >/tmp/mao-machine-stdout 2>/tmp/mao-machine-stderr',
      ], { timeoutMs: 30_000, stdout, stderr });
      if (execution.timedOut) throw new FactoryError("AUTHORED_MACHINE_TIMEOUT", "Machine 执行超时");
      if (execution.exitCode !== 0) throw new FactoryError("AUTHORED_MACHINE_FAILED", "Machine 执行失败，请检查入口文件和返回值");
      const read = local ? undefined : await sandbox.exec(["head", "-c", String(maxResultBytes + 1), resultPath], { timeoutMs: 5_000, stdout, stderr });
      const data = Bun.file(local ? output : stdout);
      if (read && (read.timedOut || read.exitCode !== 0) || data.size > maxResultBytes || local && !lstatSync(output, { throwIfNoEntry: false })?.isFile()) {
        throw new FactoryError("AUTHORED_MACHINE_RESULT", "Machine 返回的数据无效或过大");
      }
      const result = await data.text().then((payload) => object(JSON.parse(payload))).catch(() => undefined);
      if (!result || !Object.hasOwn(result, "output") || !Object.hasOwn(result, "state")) {
        throw new FactoryError("AUTHORED_MACHINE_RESULT", "Machine 必须返回包含 output 的 JSON 对象");
      }
      const products = result.products === undefined ? [] : Array.isArray(result.products) ? result.products : undefined;
      if (!products || products.length > 128 || products.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
        throw new FactoryError("AUTHORED_MACHINE_RESULT", "Machine products 必须是对象数组");
      }
      return { output: result.output, products: products as MachineProductDraft[], state: result.state };
    } finally {
      try {
        await sandbox?.close();
        if (root && provider.name==="local") confirmInstallerExit(root);
        if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      } finally { prepared.close(); }
    }
  }
}

async function materializeTrial(blob: Pick<BlobProvider, "get">, ref: string, entrypoint: string) {
  const modes=new Map<string,boolean>();
  const files = await readResourceTree(blob, ref.slice("cas://".length),undefined,modes);
  if (!files.has(entrypoint)) throw new FactoryError("AUTHORED_MACHINE_SOURCE", "找不到试运行入口文件");
  const directory = mkdtempSync(join(tmpdir(), "mao-trial-tree-"));
  const close = () => rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  try {
    await extractAuthoredProjectSource(files, directory,modes);
    chmodSync(directory, 0o755);
    return { directory, close };
  } catch (error) { close(); throw error; }
}
