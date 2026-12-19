import { cliText, unknownCommand } from "./cli-messages";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { selectedContainerProvider } from "../runtime/selected";
import { Context, FactoryError, Gate, JobStore, LineRunner, LocalProvider, RunStore, Runner, canonicalJson, dumpJob, loadSnapshot, type RunState } from "./legacy";
import { compileDynamicRunPlan } from "./legacy/dynamic-switch";
import { PodmanError, type ContainerProvider } from "../runtime/podman";
import { Approvals, type ApprovalStatus } from "./legacy/approvals";
import { assetCommands, runAssetCli } from "./asset-cli";
import { objectiveCommands, runObjectiveCli } from "./objective-cli";
import { JobCache, cacheableRoles, type InvalidationScope } from "./legacy/cache";
import { ContractRunner, type ContractKind, type ContractResult } from "./legacy/contract";
import { ReceiptStore } from "./legacy/connectors";
import { Scheduler } from "./legacy/scheduler";
import { connectorCommands, runConnectorCli } from "./connector-cli";
import { changesetCommands, runChangeSetCli, runGovernanceCli } from "./changeset-cli";
import { epochCommands, runEpochCli } from "./epoch-cli";
import { readGovernedRegistry } from "./legacy/registry-config";
import { RegistrySelection } from "./registry-selection";
import { createBackup, restoreBackup, verifyBackup } from "./backup";
import { tailEvents, type EventScope } from "./legacy/events";
import { factoryStatus, remoteFactoryStatus, renderMetrics } from "./legacy/status";
import { ProviderError } from "./provider-errors";
import { LocalBlobProvider, resolveStorageProviderConfig } from "./providers";
import { S3BlobProvider } from "./storage-s3";
import { stateProviderFor } from "./storage-sql";
import { BunMysqlStateProvider, BunPostgresStateProvider } from "./storage-bun-sql";
import { AsyncProviderStateDatabase, asyncTableColumns } from "./state-database";
import { ManagedDatabase } from "./sqlite";
import { hasTable } from "./legacy/schema";
import { stationMetrics } from "./legacy/station-metrics";
import { ServiceGateway, mcpManifest, openapiToTools } from "./legacy/service-gateway";

export class CliUsageError extends Error {}

type Options = {
  root?: string;
  registry?: string;
  provider?: string;
  localCommands?: string;
  epoch?: string;
  json: boolean;
};

export const stationCommands = {
  ...assetCommands,
  ...objectiveCommands,
  ...connectorCommands,
  ...changesetCommands,
  ...epochCommands,
  bean: ["import --type TYPE --file PATH=HOST", "lineage BEAN --direction up|down"],
  events: ["[--since ISO] [--kind PREFIX] [--limit N]"],
  status: ["[--root PATH] [--json]"],
  metrics: ["[--root PATH]", "station STATION METRIC [--since ISO] [--until ISO] [--root PATH]"],
  job: ["run STATION [--input PORT=BEAN] [--param NAME=JSON] [--cache]", "show JOB", "events JOB [--since ISO] [--kind PREFIX] [--limit N]", "exec JOB"],
  cache: ["ls [--station STATION]", "explain JOB", "invalidate (--key KEY|--job JOB|--station STATION|--bean BEAN) --reason TEXT"],
  line: ["plan LINE", "run LINE [--in PORT=BEAN] [--budget USD] [--variant STEP=VALUE] [--no-cache]", "exec RUN", "ls [--state STATE]", "show RUN", "nodes RUN", "events RUN [--since ISO] [--kind PREFIX] [--limit N]", "cancel RUN", "retry RUN NODE", "rebuild RUN"],
  approval: ["ls [--job JOB] [--status STATUS]", "show APPROVAL", "approve APPROVAL [--note TEXT]", "deny APPROVAL [--note TEXT]"],
  schedule: ["tick [--config PATH]", "enqueue JOB...", "dlq ls", "quarantine BEAN --reason TEXT", "release BEAN"],
  contract: [
    "validator TYPE VALIDATOR --timeout SECONDS", "golden GOLDEN [--baseline BASELINE] --timeout SECONDS",
    "equivalence STATION [--timeout SECONDS]", "diff STATION [--timeout SECONDS]",
    "sink-dry-run STATION [--in PORT=BEAN] [--param NAME=JSON] [--timeout SECONDS]",
    "canary STATION [--timeout SECONDS]", "ls [--kind KIND] [--subject SUBJECT]", "show RESULT",
  ],
  backup: ["create DEST [--root ROOT] [--registry DIR] [--with-logs]", "verify DEST", "restore DEST --root NEW_ROOT"],
  gateway: ["manifest OPENAPI [--allow OPERATION_ID]"] ,
  instance: ["list [--station STATION] [--state STATE]", "restart INSTANCE_OR_STATION", "stop INSTANCE_OR_STATION"],
};

export function isStationScope(scope: string): scope is keyof typeof stationCommands {
  return Object.hasOwn(stationCommands, scope);
}

export function stationUsage(scope: keyof typeof stationCommands): string {
  if (scope === "status") return `factory status ${stationCommands.status[0]}
${cliText("status")}
${cliText("examples")}
{"pendingActions":1,"foremanInbox":0,"alerts":[],"ok":true}
{"pendingActions":0,"foremanInbox":0,"wakes":{"done":29,"failed":40},"alerts":[],"ok":true}`;
  if (scope === "events") return `factory ${scope} ${stationCommands[scope][0]}`;
  if (scope === "metrics") return stationCommands.metrics.map((command) => `factory metrics ${command}`).join("\n");
  return `factory ${scope} ${cliText("commands")}\n  ${stationCommands[scope].join("\n  ")}`;
}

const flags = { "--root": "root", "--registry": "registry", "--provider": "provider", "--local-commands": "localCommands", "--epoch": "epoch" } as const;

export function isStationFlag(token: string): boolean {
  return token === "--json" || Object.hasOwn(flags, token);
}

function parse(argv: string[]): { options: Options; args: string[] } {
  const options: Options = { json: false };
  const args: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--json") {
      options.json = true;
    } else if (Object.hasOwn(flags, token)) {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new CliUsageError(cliText("value", token));
      options[flags[token as keyof typeof flags]] = value;
    } else {
      args.push(token);
    }
  }
  return { options, args };
}

function readOptions(argv: string[], allowed: string[]): Map<string, string[]> {
  const options = new Map<string, string[]>();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!allowed.includes(key)) throw new CliUsageError(cliText("option", key));
    if (!value || value.startsWith("--")) throw new CliUsageError(cliText("value", key));
    options.set(key, [...(options.get(key) ?? []), value]);
  }
  return options;
}

function required(options: Map<string, string[]>, key: string): string {
  const values = options.get(key);
  if (values?.length !== 1) throw new CliUsageError(cliText("oneValue", key));
  return values[0];
}

function pair(value: string, option: string): [string, string] {
  const index = value.indexOf("=");
  if (index < 1 || index === value.length - 1) throw new CliUsageError(cliText("usage", `${option} NAME=VALUE`));
  return [value.slice(0, index), value.slice(index + 1)];
}

function materialInputs(arguments_: string[], flag: string, isList: (port: string) => boolean): Record<string, string | string[]> {
  const inputs: Record<string, string | string[]> = Object.create(null);
  for (const argument of arguments_) {
    const [port, bean] = pair(argument, flag);
    if (isList(port)) {
      const items = (inputs[port] ?? []) as string[];
      items.push(bean);
      inputs[port] = items;
    } else {
      if (Object.hasOwn(inputs, port)) throw new CliUsageError(cliText("duplicate", port));
      inputs[port] = bean;
    }
  }
  return inputs;
}

function parameters(arguments_: string[]): Record<string, unknown> {
  return Object.fromEntries(arguments_.map((argument) => {
    const [key, value] = pair(argument, "--param");
    try { return [key, JSON.parse(value)]; }
    catch { throw new CliUsageError(cliText("json", `--param ${key}`)); }
  }));
}

async function provider(options: Options): Promise<ContainerProvider> {
  if (options.provider && !["local", "kiri", "podman"].includes(options.provider)) {
    throw new CliUsageError(cliText("usage", "--provider podman|kiri|local"));
  }
  if (options.provider !== "local") {
    if (options.localCommands) throw new CliUsageError(cliText("required", "--local-commands + --provider local"));
    return selectedContainerProvider(options.provider);
  }
  if (!options.localCommands) return new LocalProvider();
  let data: unknown;
  try { data = JSON.parse(await Bun.file(options.localCommands).text()); }
  catch { throw new CliUsageError(cliText("read", "--local-commands JSON")); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.values(data).some(
    (entry) => !Array.isArray(entry) || entry.length === 0 || entry.some((item) => typeof item !== "string"),
  )) throw new CliUsageError(cliText("usage", "--local-commands {NAME: [ARG, ...]}"));
  return new LocalProvider(Object.assign(Object.create(null), data));
}

function openStationContext(root: string, scope: string): { context: Context; close(): void } {
  if (scope !== "epoch" && scope !== "changeset" && scope !== "governance") {
    const context = Context.open(root);
    return { context, close: () => context.close() };
  }
  const config = resolveStorageProviderConfig();
  if (config.state === "sqlite") {
    const context = Context.open(root);
    return { context, close: () => context.close() };
  }
  const state = stateProviderFor(config.state, root);
  try {
    const status = state.status();
    if (!status.available || !state.database) {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Registry governance SQL provider is unavailable", { state: config.state, reason: status.reason });
    }
    const blob = config.blob === "local" ? new LocalBlobProvider(join(root, "cas")) : S3BlobProvider.fromEnvironment();
    const context = Context.open(root, { database: state.database, provider: state, blob });
    return { context, close: () => { try { context.close(); } finally { state.close(); } } };
  } catch (error) {
    state.close();
    throw error;
  }
}

export async function runStationCli(argv: string[]): Promise<number> {
  const { options, args: [scope, operation, ...args] } = parse(argv);
  if (!isStationScope(scope)) {
    throw new CliUsageError(cliText("invalid", "factory"));
  }
  const root = options.root ?? process.env.FACTORY_ROOT ?? ".factory";
  if (scope === "metrics" && operation === "station") {
    const [station, metric, ...flags] = args;
    if (!station || !metric || station.startsWith("--") || metric.startsWith("--") || options.registry || options.epoch || options.provider || options.localCommands) {
      throw new CliUsageError(cliText("usage", "factory metrics station STATION METRIC [--since ISO] [--until ISO]"));
    }
    const window = readOptions(flags, ["--since", "--until"]);
    const since = window.has("--since") ? required(window, "--since") : undefined;
    const until = window.has("--until") ? required(window, "--until") : undefined;
    const state = resolveStorageProviderConfig().state;
    if (state === "sqlite") {
      const dsn = options.root ? undefined : process.env.MAO_SQLITE_DSN;
      const factoryDatabase = process.env.MAO_ASYNC_SQL === "1"
        ? process.env.BUSINESS_DB_PATH ?? process.env.FACTORY_DB_PATH : process.env.FACTORY_DB_PATH;
      const databasePath = dsn?.replace(/^sqlite:\/\//i, "") ?? (options.root ? undefined : factoryDatabase) ?? join(root, "factory.db");
      const snapshotRoot = options.root ?? process.env.FACTORY_ROOT ?? dirname(databasePath);
      if (!existsSync(databasePath)) throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
      const database = new ManagedDatabase(databasePath, { readonly: true });
      try {
        const result = await stationMetrics({
          hasTable: (table) => hasTable(database, table),
          read: (sql, params) => database.query(sql).all(...params),
        }, snapshotRoot, station, metric, { since, until });
        console.log(canonicalJson(result));
      } finally { database.close(); }
    } else {
      const database = AsyncProviderStateDatabase.from(state === "postgres" ? new BunPostgresStateProvider() : new BunMysqlStateProvider());
      try {
        const result = await stationMetrics({
          hasTable: async (table) => (await asyncTableColumns(database, table)).size > 0,
          read: (sql, params) => database.query(sql).all(...params),
        }, root, station, metric, { since, until });
        console.log(canonicalJson(result));
      } finally { await database.close(); }
    }
    return 0;
  }
  if ((scope === "status" || scope === "metrics") && operation !== "help" && operation !== "--help") {
    if (operation) throw new CliUsageError(cliText("unexpected", operation));
    const factory = (options.root ? undefined : process.env.FACTORY_DB_PATH) ?? join(root, "factory.db");
    const business = (options.root ? undefined : process.env.BUSINESS_DB_PATH) ?? factory;
    const statusRoot = options.root ?? process.env.FACTORY_ROOT ?? dirname(factory);
    const state = resolveStorageProviderConfig().state;
    const health = state === "sqlite" ? factoryStatus({ root: statusRoot, factory, business }) : await (async () => {
      const provider = state === "postgres" ? new BunPostgresStateProvider() : new BunMysqlStateProvider();
      try { return await remoteFactoryStatus(statusRoot, provider); }
      finally { await provider.close(); }
    })();
    console.log(scope === "status" ? canonicalJson(health.status) : renderMetrics(health));
    return scope === "metrics" || health.status.ok ? 0 : 1;
  }
  if (scope === "events" && operation !== "help" && operation !== "--help") {
    return runEventsCli(root, operation === undefined ? [] : [operation, ...args]);
  }
  if (!operation || operation === "help" || operation === "--help") {
    console.log(stationUsage(scope));
    return 0;
  }
  if (operation === "events" && (scope === "job" || scope === "line")) {
    const [id, ...flags] = args;
    if (!id || id.startsWith("--")) throw new CliUsageError(scope === "job" ? cliText("required", "JOB") : cliText("required", "RUN"));
    return runEventsCli(root, flags, scope === "job" ? { job: id } : { run: id });
  }
  const registry = options.registry ?? process.env.FACTORY_REGISTRY ?? "registry";
  if (scope === "backup") return await runBackupCli(operation, args, root, options);
  if (scope === "gateway") return await runGatewayCli(operation, args);
  if (scope === "objective") {
    if (options.registry || options.epoch || options.provider || options.localCommands) throw new CliUsageError(cliText("objective"));
    const [id, ...flags] = args;
    if (operation === "ls" && !args.length) console.log(canonicalJson(await runObjectiveCli(root, operation, "", {})));
    else if (operation === "show" && id && !id.startsWith("--") && !flags.length) console.log(canonicalJson(await runObjectiveCli(root, operation, id, {})));
    else if (operation === "accept-restore" && id && /^[1-9][0-9]*$/.test(id)) {
      const parsed = readOptions(flags, ["--by"]);
      console.log(canonicalJson(await runObjectiveCli(root, operation, id, { by: required(parsed, "--by") })));
    }
    else if (operation === "release-source" && id && !id.startsWith("--")) {
      const parsed = readOptions(flags, ["--by", "--transfer-id"]);
      console.log(canonicalJson(await runObjectiveCli(root, operation, id, {
        by: required(parsed, "--by"), transferId: required(parsed, "--transfer-id"),
      })));
    }
    else if ((operation === "authorize" || operation === "pause" || operation === "resume" || operation === "revoke") && id && !id.startsWith("--")) {
      const allowed = operation === "authorize" ? ["--by", "--grant"] : operation === "resume" ? ["--by"] : ["--by", "--reason"];
      const parsed = readOptions(flags, allowed);
      console.log(canonicalJson(await runObjectiveCli(root, operation, id, {
        by: required(parsed, "--by"), file: operation === "authorize" ? required(parsed, "--grant") : undefined,
        reason: operation === "pause" || operation === "revoke" ? required(parsed, "--reason") : undefined,
      })));
    } else throw new CliUsageError(cliText("invalid", "objective"));
    return 0;
  }
  if (scope === "asset" || scope === "knowledge") {
    const [target, ...flags] = args;
    const action = scope === "asset" ? (operation === "put" || operation === "show" ? operation : undefined)
      : (operation === "authorize" ? operation : undefined);
    if (!action || !target || target.startsWith("--") || options.registry || options.epoch || options.provider || options.localCommands
      || (operation === "show" && flags.length)) {
      throw new CliUsageError(scope === "asset" ? cliText("usage", "factory asset put FILE --by NAME | factory asset show ID") : cliText("usage", "factory knowledge authorize ID --by NAME"));
    }
    const by = action === "show" ? undefined : required(readOptions(flags, ["--by"]), "--by");
    const result = await runAssetCli(root, action, target, by);
    console.log(canonicalJson(result));
    return 0;
  }
  const isPlanning = scope === "line" && operation === "plan";
  if (isPlanning && (args.length !== 1 || args[0].startsWith("--"))) throw new CliUsageError(cliText("required", "LINE"));
  if (isPlanning && !options.epoch && !readGovernedRegistry(root)) return printPlan(await loadSnapshot(registry), args[0]);
  const { context, close } = openStationContext(root, scope);
  const snapshots = new RegistrySelection(context, registry, options.epoch, options.registry ?? process.env.FACTORY_REGISTRY);
  try {
    if (isPlanning) return printPlan(await snapshots.current(), args[0]);
    if (scope === "epoch") return await runEpochCli(context, operation, args, { registry: options.registry ?? process.env.FACTORY_REGISTRY });
    if (scope === "changeset") return await runChangeSetCli(context, operation, args, {
      registry: options.registry ?? process.env.FACTORY_REGISTRY, provider: () => provider(options),
    });
    if (scope === "governance") return await runGovernanceCli(context, operation, args, {
      registry: options.registry ?? process.env.FACTORY_REGISTRY, provider: () => provider(options),
    });
    if (scope === "source" || scope === "receipt") return await runConnectorCli(context, {
      scope, operation, args, snapshots, json: options.json, provider: () => provider(options),
    });
    if (scope === "approval") return await runApprovalCli(context, snapshots, operation, args);
    if (scope === "cache") return runCacheCli(context, operation, args);
    if (scope === "schedule") return await runScheduleCli(context, snapshots, operation, args, options);
    if (scope === "instance") return await runInstanceCli(context, snapshots, operation, args, options);
    if (scope === "line") return await runLineCli(context, snapshots, operation, args, options);
    if (scope === "contract") return await runContractCli(context, snapshots, operation, args, options);
    if (scope === "bean" && operation === "lineage") {
      const [id, ...rest] = args;
      if (!id || id.startsWith("--")) throw new CliUsageError(cliText("required", "BEAN"));
      const direction = rest.length === 1 && rest[0] === "--down" ? "down" : required(readOptions(rest, ["--direction"]), "--direction");
      if (direction !== "up" && direction !== "down") throw new CliUsageError(cliText("usage", "--direction up|down"));
      const lineage = context.warehouse.lineage(id, direction);
      console.log(canonicalJson(direction === "up" ? lineage : { ...lineage, receipts: new ReceiptStore(context).forBean(id).map(({ id }) => id) }));
      return 0;
    }
    if (scope === "job" && operation === "show") {
      if (args.length !== 1 || args[0].startsWith("--")) throw new CliUsageError(cliText("required", "JOB"));
      console.log(canonicalJson(dumpJob(new JobStore(context.db, context.clock, context.ids).get(args[0]))));
      return 0;
    }
    if (scope === "bean" && operation === "import") {
      const fields = readOptions(args, ["--type", "--file"]);
      const type = required(fields, "--type");
      const paths = fields.get("--file");
      if (!paths?.length) throw new CliUsageError(cliText("required", "--file"));
      const files = Object.fromEntries(paths.map((value) => pair(value, "--file")));
      const snapshot = await snapshots.current();
      const runtime = await provider(options);
      const gate = new Gate(snapshot, context.warehouse, join(context.root, "tmp", "gate"), runtime);
      const { report, bean } = await gate.admitExternal(type, files, {});
      if (!bean) {
        console.error(report.data.feedback || report.data.verdict);
        return report.data.verdict === "error" ? 4 : 1;
      }
      context.warehouse.sealMany([[bean.id, report.data.facts[bean.id] ?? {}]], null, report.digest());
      console.log(options.json ? canonicalJson({ id: bean.id }) : bean.id);
      return 0;
    }
    if (scope !== "job" || (operation !== "run" && operation !== "exec")) {
      throw new CliUsageError(unknownCommand(scope, operation));
    }
    const [target, ...rest] = args;
    if (!target || target.startsWith("--")) throw new CliUsageError(operation === "run" ? cliText("required", "STATION") : cliText("required", "JOB"));
    const useCache = operation === "run" && rest.includes("--cache");
    const fields = readOptions(useCache ? rest.filter((entry) => entry !== "--cache") : rest, operation === "run" ? ["--input", "--param"] : []);
    const snapshot = operation === "run"
      ? await snapshots.current()
      : await snapshots.saved(new JobStore(context.db, context.clock, context.ids).get(target).epoch);
    const runner = new Runner(context, snapshot, await provider(options), { gateway: new ServiceGateway(context, snapshot) });
    let id = target;
    let hit = false;
    if (operation === "run") {
      const station = snapshot.spec(snapshot.key("Station", target));
      const inputs = materialInputs(fields.get("--input") ?? [], "--input", (port) => station.inputs?.[port]?.type?.startsWith("list<") ?? false);
      const params = parameters(fields.get("--param") ?? []);
      if (cacheableRoles.has(station.role)) {
        const cache = new JobCache(context, runner.jobs);
        const material = cache.material(snapshot, target, inputs, params);
        id = context.db.transaction(() => {
          const cached = useCache ? cache.lookup(material.key()) : null;
          if (cached) {
            const gate = new Gate(snapshot, context.warehouse, join(context.root, "tmp", "gate"), runner.provider);
            gate.checkInputs(cached.station, inputs, params);
            hit = true;
            return cached.id;
          }
          const job = runner.submit(target, inputs, params);
          cache.bind(job.id, material);
          return job.id;
        }).immediate();
      } else id = runner.submit(target, inputs, params).id;
    }
    const job = await runner.run(id);
    if (options.json) console.log(canonicalJson(hit ? { ...dumpJob(job), cache_hit: true } : dumpJob(job)));
    else if (job.state === "AWAITING_APPROVAL") console.log(`${cliText("approval")} ${job.id}`);
    else if (job.state === "SEALED") {
      if (hit) console.log(`${cliText("cacheHit")} ${job.id}`);
      for (const port of Object.keys(job.outputs).sort()) {
        for (const bean of job.outputs[port]) console.log(`${port}\t${bean}`);
      }
    } else console.error(`${job.error?.code ?? job.state}: ${job.error?.message ?? job.feedback ?? cliText("jobFailed")}`);
    return job.state === "SEALED" || job.state === "AWAITING_APPROVAL" ? 0 : 1;
  } catch (error) {
    if (scope === "job" && operation === "run" && options.json && error instanceof FactoryError && error.code === "INTAKE_REJECTED") {
      console.log(canonicalJson({ error: { code: error.code, message: error.message, detail: error.detail } }));
      return 1;
    }
    throw error;
  } finally {
    close();
  }
}

function runCacheCli(context: Context, operation: string, args: string[]): number {
  const cache = new JobCache(context);
  if (operation === "ls") {
    const fields = readOptions(args, ["--station"]);
    console.log(canonicalJson(cache.list(fields.has("--station") ? required(fields, "--station") : undefined)));
  } else if (operation === "explain") {
    if (args.length !== 1 || args[0].startsWith("--")) throw new CliUsageError(cliText("required", "JOB"));
    console.log(canonicalJson(cache.explain(args[0])));
  } else if (operation === "invalidate") {
    const scopes = ["--key", "--job", "--station", "--bean"];
    const fields = readOptions(args, [...scopes, "--reason"]);
    const selected = scopes.filter((scope) => fields.has(scope));
    if (selected.length !== 1) throw new CliUsageError(cliText("oneValue", "--key | --job | --station | --bean"));
    const scope = selected[0].slice(2) as InvalidationScope;
    const value = required(fields, selected[0]);
    const key = scope === "station" && !value.startsWith("Station:") ? `Station:${value}` : value;
    const id = cache.invalidate(scope, key, { reason: required(fields, "--reason"), by: process.env.FACTORY_HUMAN_BY ?? "human" });
    console.log(canonicalJson({ id }));
  } else throw new CliUsageError(unknownCommand("cache", operation));
  return 0;
}

function printPlan(snapshot: Awaited<ReturnType<typeof loadSnapshot>>, line: string): number {
  console.log(canonicalJson(compileDynamicRunPlan(snapshot, line).toJSON()));
  return 0;
}

async function runContractCli(context: Context, snapshots: RegistrySelection, operation: string, args: string[], options: Options): Promise<number> {
  if (!["validator", "golden", "equivalence", "diff", "sink-dry-run", "canary", "ls", "show"].includes(operation)) {
    throw new CliUsageError(unknownCommand("contract", operation));
  }
  const snapshot = await snapshots.current();
  const contract = new ContractRunner(new Runner(context, snapshot, await provider(options), { gateway: new ServiceGateway(context, snapshot) }));
  if (operation === "ls") {
    const fields = readOptions(args, ["--kind", "--subject"]);
    const kind = fields.has("--kind") ? required(fields, "--kind") : undefined;
    if (kind && !["validator", "golden", "equivalence", "diff", "sink_dry_run", "fixture_set"].includes(kind)) {
      throw new CliUsageError(cliText("invalid", "--kind"));
    }
    const subject = fields.has("--subject") ? required(fields, "--subject") : undefined;
    console.log(canonicalJson(contract.list({ kind: kind as ContractKind | undefined, subject })));
    return 0;
  }
  const [target, ...rest] = args;
  if (!target || target.startsWith("--")) throw new CliUsageError(cliText("required", "SUBJECT"));
  if (operation === "show") {
    readOptions(rest, []);
    console.log(canonicalJson(contract.get(target)));
    return 0;
  }
  const validator = operation === "validator" ? rest.shift() : undefined;
  if (operation === "validator" && (!validator || validator.startsWith("--"))) throw new CliUsageError(cliText("required", "VALIDATOR"));
  const extra = operation === "golden" ? ["--baseline"] : operation === "sink-dry-run" ? ["--in", "--param"] : [];
  const fields = readOptions(rest, ["--timeout", ...extra]);
  const requiresTimeout = operation === "validator" || operation === "golden";
  const timeoutS = requiresTimeout || fields.has("--timeout") ? Number(required(fields, "--timeout")) : undefined;
  if (timeoutS !== undefined && (!Number.isFinite(timeoutS) || timeoutS <= 0)) throw new CliUsageError(cliText("usage", "--timeout SECONDS (SECONDS > 0)"));
  const timeout = { timeoutS };
  let result: ContractResult;
  switch (operation) {
    case "validator":
      result = await contract.runValidator(target, validator!, timeout);
      break;
    case "golden":
      result = await contract.runGolden(target, fields.has("--baseline") ? required(fields, "--baseline") : undefined, timeout);
      break;
    case "equivalence":
      result = await contract.runEquivalence(target, timeout);
      break;
    case "diff":
      result = await contract.runDiff(target, timeout);
      break;
    case "canary":
      result = await contract.canary(target, timeout);
      break;
    default: {
      const key = snapshot.key("Station", target);
      const station = snapshot.docs[key]?.spec;
      const inputs = materialInputs(fields.get("--in") ?? [], "--in", (port) => station?.inputs?.[port]?.type?.startsWith("list<") ?? false);
      result = await contract.runSinkDryRun(target, { ...timeout, inputs, params: parameters(fields.get("--param") ?? []) });
    }
  }
  console.log(canonicalJson(result));
  return result.verdict === "pass" ? 0 : 1;
}

async function runApprovalCli(context: Context, snapshots: RegistrySelection, operation: string, args: string[]): Promise<number> {
  const approvals = new Approvals(context);
  if (operation === "ls") {
    const options = readOptions(args, ["--job", "--status"]);
    const status = options.has("--status") ? required(options, "--status") : undefined;
    const jobId = options.has("--job") ? required(options, "--job") : undefined;
    if (status !== undefined && !["pending", "approved", "denied"].includes(status)) throw new CliUsageError(cliText("usage", "--status pending|approved|denied"));
    console.log(canonicalJson(approvals.list({ jobId, status: status as ApprovalStatus | undefined })));
    return 0;
  }
  const [id, ...rest] = args;
  if (!id || id.startsWith("--")) throw new CliUsageError(cliText("required", "APPROVAL"));
  if (operation === "show" && !rest.length) console.log(canonicalJson(approvals.get(id)));
  else if (operation === "approve" || operation === "deny") {
    const options = readOptions(rest, ["--note"]);
    const note = options.has("--note") ? required(options, "--note") : undefined;
    const jobs = new JobStore(context.db, context.clock, context.ids);
    const job = jobs.get(approvals.get(id).jobId);
    const snapshot = await snapshots.saved(job.epoch);
    console.log(canonicalJson(new Approvals(context, snapshot, jobs).applyDecision(id, operation, { by: process.env.FACTORY_HUMAN_BY ?? "human", note })));
  } else throw new CliUsageError(unknownCommand("approval", operation));
  return 0;
}

async function runBackupCli(operation: string, args: string[], root: string, options: Options): Promise<number> {
  const [destination, ...rest] = args;
  if (!destination || destination.startsWith("--")) throw new CliUsageError(cliText("required", "DEST"));
  if (operation === "create" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--with-logs"))) {
    const businessDatabase = process.env.BUSINESS_DB_PATH ?? process.env.FACTORY_DB_PATH;
    const result = await createBackup({ root, businessDatabase, registry: options.registry, withLogs: rest.length === 1, by: process.env.FACTORY_HUMAN_BY }, destination);
    console.log(canonicalJson(result));
    return 0;
  }
  if (operation === "verify" && rest.length === 0) {
    const result = await verifyBackup(destination);
    console.log(canonicalJson(result));
    return result.ok ? 0 : 1;
  }
  const restoreRoot = options.root === undefined && rest.length === 1 && !rest[0].startsWith("--") ? rest[0] : undefined;
  if (operation === "restore" && ((rest.length === 0 && options.root !== undefined) || restoreRoot)) {
    console.log(canonicalJson(await restoreBackup(destination, restoreRoot ?? root)));
    return 0;
  }
  throw new CliUsageError(cliText("usage", "factory backup create DEST | factory backup verify DEST | factory backup restore DEST --root NEW_ROOT"));
}

async function runScheduleCli(context: Context, snapshots: RegistrySelection, operation: string, args: string[], options: Options): Promise<number> {
  const snapshot = await snapshots.current();
  const runtime = await provider(options);
  const runner = new Runner(context, snapshot, runtime, { gateway: new ServiceGateway(context, snapshot) });
  const scheduler = new Scheduler(context, snapshot, runner, {
    resolveRunner: async (epoch) => { const saved = await snapshots.saved(epoch); return new Runner(context, saved, runtime, { gateway: new ServiceGateway(context, saved) }); },
  });
  const by = process.env.FACTORY_HUMAN_BY ?? "human";
  if (operation === "tick") {
    const fields = readOptions(args, ["--config"]);
    scheduler.loadConfig(fields.has("--config") ? required(fields, "--config") : undefined);
    await runner.instances.recover();
    const instances = await runner.instances.reconcile(snapshot);
    console.log(canonicalJson({ ...(await scheduler.tick()), instances }));
  } else if (operation === "enqueue" && args.length && args.every((arg) => !arg.startsWith("--"))) {
    scheduler.enqueue(args);
    console.log(canonicalJson(scheduler.queued()));
  } else if (operation === "dlq" && args.length === 1 && args[0] === "ls") {
    console.log(canonicalJson(scheduler.listDead()));
  } else if (operation === "quarantine" || operation === "release") {
    const [id, ...rest] = args;
    if (!id || id.startsWith("--")) throw new CliUsageError(cliText("required", "BEAN"));
    if (operation === "quarantine") {
      scheduler.quarantine(id, { by, reason: required(readOptions(rest, ["--reason"]), "--reason") });
    } else {
      readOptions(rest, []);
      scheduler.release(id, { by });
    }
    if (options.json) console.log(canonicalJson({ id, quarantined: scheduler.isQuarantined(id) }));
  } else throw new CliUsageError(cliText("invalid", `schedule ${operation}`));
  return 0;
}

async function runInstanceCli(context: Context, snapshots: RegistrySelection, operation: string, args: string[], options: Options): Promise<number> {
  const snapshot = await snapshots.current();
  const runtime = await provider(options);
  const runner = new Runner(context, snapshot, runtime, { gateway: new ServiceGateway(context, snapshot) });
  const instances = runner.instances as typeof runner.instances & {
    restart?: (ref: string) => Promise<unknown>;
  };
  await instances.recover();
  const print = (value: unknown) => console.log(canonicalJson(value));
  if (operation === "list") {
    const fields = readOptions(args, ["--station", "--state"]);
    const station = fields.has("--station") ? required(fields, "--station") : undefined;
    const state = fields.has("--state") ? required(fields, "--state") : undefined;
    const allowed = ["starting", "ready", "busy", "failed", "crashed", "stopped"];
    if (state !== undefined && !allowed.includes(state)) throw new CliUsageError(cliText("invalid", "--state"));
    const rows = instances.list(station, { includeStopped: true }).filter((record) => state === undefined || record.state === state);
    print(rows);
    return 0;
  }
  if (operation === "restart" || operation === "stop") {
    if (args.length !== 1 || args[0].startsWith("--")) throw new CliUsageError(cliText("required", "INSTANCE_OR_STATION"));
    const ref = args[0];
    if (operation === "restart") {
      if (typeof instances.restart !== "function") throw new FactoryError("INSTANCE_UNSUPPORTED", "实例重启尚未接入");
      print(await instances.restart(ref));
    } else {
      print(await instances.stop(ref));
    }
    return 0;
  }
  throw new CliUsageError(unknownCommand("instance", operation));
}

async function runLineCli(context: Context, snapshots: RegistrySelection, operation: string, args: string[], options: Options): Promise<number> {
  const store = new RunStore(context.db, context.clock, context.ids);
  const [target, ...rest] = args;
  const print = (value: unknown) => console.log(canonicalJson(value));
  if (operation === "ls") {
    const values = readOptions(args, ["--state"]);
    const state = values.has("--state") ? required(values, "--state") : undefined;
    if (state !== undefined && !["PENDING", "RUNNING", "FAILING", "CANCELLING", "SUCCEEDED", "FAILED", "CANCELLED"].includes(state)) {
      throw new CliUsageError(cliText("invalid", "--state"));
    }
    print(store.list(state as RunState | undefined));
    return 0;
  }
  if (!target || target.startsWith("--")) throw new CliUsageError(cliText("required", "RUN | LINE"));
  const by = process.env.FACTORY_HUMAN_BY ?? "human";
  if (operation === "retry") {
    if (rest.length !== 1 || rest[0].startsWith("--")) throw new CliUsageError(cliText("required", "NODE"));
    print(store.retryNode(target, rest[0], by));
    return 0;
  }
  if (["show", "nodes", "cancel"].includes(operation)) {
    if (rest.length) throw new CliUsageError(cliText("unexpected", rest[0]));
    print(operation === "show" ? store.get(target) : operation === "nodes" ? store.nodes(target) : store.cancel(target, by));
    return 0;
  }
  if (!["run", "exec", "rebuild"].includes(operation)) throw new CliUsageError(unknownCommand("line", operation));
  const noCache = operation === "run" && rest.includes("--no-cache");
  const fields = readOptions(rest.filter((word) => !noCache || word !== "--no-cache"), operation === "run" ? ["--in", "--budget", "--variant"] : []);
  const lineInputs = (snapshot: Awaited<ReturnType<RegistrySelection["current"]>>) => {
    const spec = snapshot.spec(snapshot.key("Line", target));
    return materialInputs(fields.get("--in") ?? [], "--in", (port) => spec.interface?.inputs?.[port]?.type.startsWith("list<") ?? false);
  };
  const snapshot = operation === "exec"
    ? await snapshots.saved(store.get(target).epoch)
    : operation === "run" ? await snapshots.forLine(target, lineInputs) : await snapshots.current();
  const lines = new LineRunner(new Runner(context, snapshot, await provider(options), { gateway: new ServiceGateway(context, snapshot) }));
  if (operation === "rebuild") {
    print(lines.rebuild(target, by));
    return 0;
  }
  let id = target;
  if (operation === "run") {
    id = lines.start(target, {
      inputs: lineInputs(snapshot), budgetCapUsd: fields.has("--budget") ? Number(required(fields, "--budget")) : undefined,
      variants: Object.fromEntries((fields.get("--variant") ?? []).map((value) => pair(value, "--variant"))),
      useCache: !noCache,
      trigger: { on: "manual", by },
    }).id;
  }
  const run = await lines.run(id);
  print(run);
  return run.state === "SUCCEEDED" ? 0 : 1;
}

export function stationErrorExit(error: unknown): number {
  if (!(error instanceof FactoryError || error instanceof PodmanError || error instanceof ProviderError)) return 1;
  if (error.code === "CLI_USAGE") return 2;
  if (error.code === "REGISTRY_INVALID") return 3;
  if (["IMAGE_NOT_FOUND", "PODMAN_UNAVAILABLE", "PODMAN_FAILED", "RUNTIME_UNAVAILABLE", "GIT_FAILED", "REGISTRY_NOT_CONFIGURED", "PROVIDER_UNAVAILABLE", "PROVIDER_CONFIG_INVALID", "CAS_CONFLICT", "CAS_MISSING"].includes(error.code)) return 4;
  return 1;
}

function runEventsCli(root: string, args: string[], scope?: EventScope): number {
  const fields = readOptions(args, ["--since", "--kind", "--limit"]);
  const since = fields.has("--since") ? required(fields, "--since") : undefined;
  const kind = fields.has("--kind") ? required(fields, "--kind") : undefined;
  const limit = fields.has("--limit") ? required(fields, "--limit") : undefined;
  if (limit !== undefined && !/^\d+$/.test(limit)) throw new CliUsageError(cliText("integer", "--limit"));
  try {
    console.log(canonicalJson(tailEvents(root, { since, kind, limit: limit === undefined ? undefined : Number(limit), scope })));
    return 0;
  } catch (error) {
    if (error instanceof FactoryError && error.code === "EVENTS_QUERY_INVALID") throw new CliUsageError(error.message);
    throw error;
  }
}

async function runGatewayCli(operation: string, args: string[]): Promise<number> {
  if (operation !== "manifest") throw new CliUsageError(unknownCommand("gateway", operation));
  const [document, ...rest] = args;
  if (!document || document.startsWith("--")) throw new CliUsageError(cliText("required", "OPENAPI"));
  const fields = readOptions(rest, ["--allow"]);
  let parsed: unknown;
  try { parsed = JSON.parse(await Bun.file(document).text()); }
  catch { throw new CliUsageError(cliText("json", "OPENAPI")); }
  const tools = openapiToTools(parsed, fields.has("--allow") ? fields.get("--allow") : undefined);
  console.log(canonicalJson(mcpManifest(tools)));
  return 0;
}
