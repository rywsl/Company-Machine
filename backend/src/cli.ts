import { cliLocale, cliText, unknownCommand } from "./cli-messages";
import { readFileSync, statSync } from "node:fs";
import { enrollRegisteredRelease, launchRegisteredRelease, runMaintenance } from "./factory-maintenance";
import { request as maintenanceRequest } from "./legacy/factoryctl";
import { basename, dirname, join, resolve } from "node:path";
import { createApp, startServer, validateDag } from "./server";
import { startAsyncServer } from "./async-server";
import { SqliteStore } from "./db";
import { checkRegistry, type RegistryCheckResult } from "../mrl/factory";
import { Context } from "./legacy/context";
import { ConversionStore, conversionDocument } from "./legacy/conversion-requests";
import { FactoryError } from "./legacy/errors";
import { RandomIds } from "./legacy/foundation";
import { Warehouse } from "./legacy/warehouse";
import { businessPackageBlob, installPortableBlob, publishBusinessDirectory, readBusinessPackage, registerVerifiedArtifactFiles } from "./business-package";
import { exportBusinessSystemAsync, importBusinessSystem } from "./business-portability";
import { parseRepositoryRegistration } from "./project-registration";
import { projectCredentialName } from "./operator";
import { VaultStore } from "./vault";
import { CliUsageError, isStationFlag, isStationScope, runStationCli, stationCommands, stationErrorExit, stationUsage } from "./station-cli";
import { selectedContainerProvider } from "../runtime/selected";
import { createStorageProviders, probeStorageStatus, storageStatus } from "./storage-factory";
import { ProviderError, migrateStorage, resolveStorageProviderConfig } from "./storage";
import { inspectRemoteObjectiveMigration } from "./remote-storage-preflight";
import { withSourceObjectiveClosureReaders } from "./objective-source-closure";
import { BunMysqlStateProvider, BunPostgresStateProvider } from "./storage-bun-sql";
import { createAsyncStorageProviders, closeAsyncStorage } from "./storage-factory";
import { AsyncBusinessStore, openAsyncBusinessStore } from "./async-db";
import { AsyncProviderStateDatabase } from "./state-database";
import { CommandLedger, rejectManagement } from "./management-command";
import { localAuthorityGuard } from "./management-plane";
import { acceptAsyncBusinessSystem, createAsyncBusinessPackage, exportAsyncBusinessSystem, exportPortableRegistry, importAsyncBusinessSystem, installPortableRegistry, packageAcceptanceBindings, validatePortableBusinessDocument } from "./async-portability";
import { AsyncBusinessKernel } from "./async-kernel";
import { createPlatformBackup, restorePlatformBackup, verifyPlatformBackup } from "./platform-backup";
import { archiveCommands, parseArchiveCliFlags, runArchiveCli, withArchiveStore } from "./archive-cli";
import { prepareArchiveDocument, installWithArchiveResources, withArchiveCuts } from "./archive-workflow";
import { scopeArchiveLinks } from "./archive-continuity";
import { managementCapabilities, managementCapabilityDocument } from "./management-capabilities";
export { CliUsageError } from "./station-cli";

const redactText = (text: string) => text.replace(/(api[_-]?key|secret|token|password|authorization|cookie)\s*[:=]\s*\S+/gi, (match) => `${match.split(/[:=]/, 1)[0]}=[REDACTED]`);

function parseProjectSecretRequest(args: string[]): { projectId: string; name: string; purpose: string } {
  const [, operation, projectId, ...flags] = args;
  const usage = cliText("usage", "factory project secret request PROJECT --name KEY --purpose PURPOSE");
  if (operation !== "request" || !projectId || projectId.startsWith("--")) throw new CliUsageError(usage);
  const options = new Map<string, string>();
  for (let index = 0; index < flags.length; index += 2) {
    const [flag, argument] = [flags[index], flags[index + 1]];
    if ((flag !== "--name" && flag !== "--purpose") || !argument || argument.startsWith("--") || options.has(flag)) {
      throw new CliUsageError(usage);
    }
    options.set(flag, argument);
  }
  const name = options.get("--name");
  const purpose = options.get("--purpose")?.trim();
  if (!projectCredentialName(name) || !purpose || /[\u0000-\u001f\u007f]/.test(purpose)) {
    throw new CliUsageError(cliText("credential"));
  }
  return { projectId, name, purpose };
}

function value(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function values(args: string[], name: string): string[] {
  return args.flatMap((item, index) => item === name && args[index + 1] ? [args[index + 1]] : []);
}

export const factoryCommands = {
  web: [""],
  serve: [""],
  project: [
    "register (--repo URL | --requirements TEXT) [--name NAME] [--system ID]",
    "intake [--name NAME] (--repo URL | --folder PATH | --file PATH | --file-ref REF)",
    "fetch PROJECT SHA256 --output PATH",
    "secret request PROJECT --name KEY --purpose PURPOSE",
  ],
  business: [
    "units ID",
    "bind ID UNIT --harness ID [--model ID]",
    "links",
    "link SOURCE_SYSTEM TARGET_SYSTEM",
    "unlink SOURCE_SYSTEM TARGET_SYSTEM",
    "run ID [--input REF] [--mode debug|start]",
    "runs ID",
    "run-show SYSTEM RUN",
    "action-retry SYSTEM RUN UNIT_RUN ACTION",
    "improvements ID",
    "improvement-plan ID --decision retry|new_run|patch_machine|patch_operator|combined",
    "revisions ID",
    "controls ID",
    "permission-grant ID --target-id OPERATOR --grant JSON|--grant-file PATH [--scope future|queued|running]",
    "revision-create ID --target-kind machine|operator --target-id ID --patch-summary TEXT",
    "control-request ID --target-kind machine|operator --target-id ID --kind patch|restart",
    "control-apply ID --control-id ID",
    "export ID [--package DEST]",
    "verify PACKAGE",
    "import PACKAGE --root NEW_ROOT",
    "accept ID [--bindings FILE]",
    "graph ID [--file PATH]",
  ],
  foreman: [
    "inbox [--limit N]",
    "claim ID",
    "done ID",
    "conversion ls [--status open|in_progress|resolved] [--root PATH] [--json]",
  ],
  runtime: [
    "status",
    "ensure-ready",
    "doctor [--image REPOSITORY@sha256:DIGEST]",
  ],
  lean: [
    "status [--root PATH]",
    "ensure [--root PATH]",
  ],
  storage: [
    "status [--json]",
    "verify [--json]",
    "migrate [--dry-run] [--json] [--root PATH]",
    "migrate --source postgres|mysql --dry-run [--source-closure] [--json]",
  ],
  platform: [
    "backup create DEST [--root ROOT] [--include-sensitive PATH]...",
    "backup verify DEST",
    "backup restore DEST --root ROOT",
  ],
  registry: ["check PATH [--json] [--strict]"],
  talk: ["send TEXT", "reply TEXT --turn-id ID"],
  management: ["discover [--prefix PREFIX]", "help OP"],
  maintenance: [
    "enroll",
    "serve",
    "launch",
    "resources",
    "jobs",
    "repair RESOURCE REQUEST_ID",
    "releases",
    "release REVISION EXPECTED REQUEST_ID",
    "rollback REVISION EXPECTED REQUEST_ID",
  ],
  archive: archiveCommands,
  ...stationCommands,
};

export function usage(scope?: string): string {
  if (scope && isStationScope(scope)) return stationUsage(scope);
  if (scope && Object.hasOwn(factoryCommands, scope)) {
    const lines = factoryCommands[scope as keyof typeof factoryCommands];
    if (scope === "management" || lines.length === 1) {
      return lines.map(line => ("factory " + scope + " " + line).trimEnd()).join("\n");
    }
    return "factory " + scope + " " + cliText("commands") + "\n  " + lines.join("\n  ");
  }
  const commands = Object.entries(factoryCommands).flatMap(([name, lines]) =>
    lines.map(line => ("  " + name + " " + line).trimEnd()));
  return ["factory-bun " + cliText("commands"), ...commands].join("\n");
}

function requireValue(args: string[], name: string): string {
  const result = value(args, name);
  if (!result) throw new CliUsageError(cliText("value", name));
  return result;
}

async function requestJson(app: ReturnType<typeof createApp>, path: string, init?: RequestInit): Promise<any> {
  const headers = new Headers(init?.headers);
  const turnId = process.env.MAO_FOREMAN_TURN_ID;
  if (turnId) headers.set("x-mao-foreman-turn", turnId);
  const result = await app.fetch(new Request(`http://localhost${path}`, { ...init, headers }));
  const body = await result.text();
  let parsed: unknown;
  try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = { error: body }; }
  if (!result.ok) {
    if (parsed && typeof parsed === "object") {
      if ("error" in parsed) throw new Error(String(parsed.error));
      if ("message" in parsed && typeof parsed.message === "string") throw new Error(parsed.message);
    }
    throw new Error(cliText("requestFailed", result.status));
  }
  return parsed;
}

async function runProductionBusinessExport(args: string[]): Promise<number> {
  const id = args[1];
  if (!id) throw new CliUsageError(cliText("required", "SYSTEM"));
  if (args.length !== 2) throw new CliUsageError(cliText("usage", "factory business export ID"));
  const root = resolve(process.env.FACTORY_ROOT ?? ".factory");
  const storage = createStorageProviders({ root });
  const store = new SqliteStore(":memory:", ":memory:", { database: storage.state.database });
  try {
    const system = store.getBusinessSystem(id);
    if (!system) throw new Error(cliText("systemMissing"));
    const document = JSON.parse(JSON.stringify(await exportBusinessSystemAsync(
      store,
      id,
      () => system.metadata.graph ?? { nodes: [], edges: [] },
      (ref) => storage.secret.get(ref),
    )));
    if (!document) throw new Error(cliText("systemMissing"));
    console.log(JSON.stringify(document, null, 2));
    return 0;
  } finally {
    store.close();
    storage.state.close();
  }
}

async function runAsyncProductionBusinessExport(args: string[]): Promise<number> {
  if (args.length !== 2 || !args[1]) throw new CliUsageError(cliText("usage", "factory business export ID"));
  const root = resolve(process.env.FACTORY_ROOT ?? ".factory");
  return withArchiveStore(root, async ({ store, secret }) => {
    const document = await exportAsyncBusinessSystem(store, args[1], (ref) => secret.get(ref));
    if (!document) throw new Error(cliText("systemMissing"));
    console.log(JSON.stringify(document, null, 2));
    return 0;
  });
}

async function runReviewedBusinessExport(args: string[]): Promise<number> {
  const { positional, flags } = parseArchiveCliFlags(args, ["--package", "--include-sensitive", "--root"]);
  const destination = flags.get("--package")?.[0];
  if (positional.length !== 1 || !destination) throw new CliUsageError(cliText("usage", "factory business export ID --package DEST"));
  requireAsyncRemoteProductionState();
  const root = resolve(flags.get("--root")?.[0] ?? process.env.FACTORY_ROOT ?? dirname(process.env.FACTORY_DB_PATH ?? ".factory/factory.db"));
  const manifest = await withArchiveStore(root, async (context) => {
    const { store, secret, blob } = context;
    const id = positional[0];
    const knownSecrets: string[] = [];
    const includeSensitive = flags.get("--include-sensitive");
    const reviewed = await withArchiveCuts([id], context, { includeSensitive }, async cuts => {
      const document = await store.transaction((transaction) => {
        const snapshot = new AsyncBusinessStore(transaction, { clock: store.clock, uuid: store.uuid });
        return exportAsyncBusinessSystem(snapshot, id, (ref) => secret.get(ref), undefined, (value) => knownSecrets.push(value), true);
      });
      if (!document) throw new Error(cliText("systemMissing"));
      const registry = await exportPortableRegistry(store, id, root, blob);
      if (registry) document.registry = registry;
      scopeArchiveLinks([document]);
      return prepareArchiveDocument(document, { ...context, knownSecrets }, {
        includeSensitive, ...cuts.get(id),
      });
    });
    return createAsyncBusinessPackage(destination, reviewed, root, knownSecrets, blob);
  });
  console.log(JSON.stringify(manifest, null, 2));
  return 0;
}

function platformRoot(args: string[], required: boolean): string {
  const roots = args.flatMap((item, index) => item === "--root" && args[index + 1] ? [args[index + 1]] : []);
  if (roots.length > 1 || (roots.length === 1 && roots[0].startsWith("--"))) throw new CliUsageError(cliText("oneValue", "--root"));
  if (required && !roots.length) throw new CliUsageError(cliText("required", "--root ROOT"));
  return resolve(roots[0] ?? process.env.FACTORY_ROOT ?? ".factory");
}

async function runPlatformBackupCli(args: string[]): Promise<number> {
  if (args[0] !== "backup") throw new CliUsageError(cliText("usage", "factory platform backup create|verify|restore DEST"));
  const operation = args[1];
  if (operation === "verify") {
    if (args.length !== 3 || args[2].startsWith("--")) throw new CliUsageError(cliText("usage", "factory platform backup verify DEST"));
    const report = await verifyPlatformBackup(args[2]);
    console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }
  if (operation !== "create" && operation !== "restore") throw new CliUsageError(cliText("usage", "factory platform backup create|verify|restore DEST"));
  const destination = args[2];
  if (!destination || destination.startsWith("--")) throw new CliUsageError(cliText("usage", `factory platform backup ${operation} DEST`));
  requireAsyncRemoteProductionState();
  const platformOptions = parseArchiveCliFlags(args.slice(3), operation === "create" ? ["--root", "--include-sensitive"] : ["--root"]);
  if (platformOptions.positional.length) throw new CliUsageError(cliText("invalid", "platform backup"));
  const root = platformRoot(args.slice(3), operation === "restore");
  const environment = { ...process.env, FACTORY_ROOT: root };
  const storage = createAsyncStorageProviders({ root, env: environment });
  const store = await openAsyncBusinessStore(storage);
  try {
    const context = { store, blob: storage.blob, secret: storage.secret, readSecret: (ref: string) => storage.secret.get(ref), stateProvider: storage.config.state, blobProvider: storage.config.blob, root, validateGraph: validateDag };
    if (operation === "create") {
      const report = await createPlatformBackup(resolve(destination), { ...context, archiveOptions: { includeSensitive: platformOptions.flags.get("--include-sensitive") } });
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }
    const report = await restorePlatformBackup(resolve(destination), context);
    console.log(JSON.stringify(report, null, 2));
    return 0;
  } finally {
    await store.close();
    await closeAsyncStorage(storage);
  }
}

function requireAsyncRemoteProductionState(): void {
  const config = resolveStorageProviderConfig(process.env);
  if (config.state !== "sqlite" && process.env.MAO_ASYNC_SQL !== "1") {
    throw new ProviderError("PROVIDER_CONFIG_INVALID", cliText("sql"), { state: config.state, required: "MAO_ASYNC_SQL=1" });
  }
}

function rejectSynchronousRemoteCliControl(): void {
  const config = resolveStorageProviderConfig(process.env);
  if (config.state === "sqlite") return;
  requireAsyncRemoteProductionState();
  throw new ProviderError("PROVIDER_CONFIG_INVALID", cliText("remote"), { state: config.state, required: "MAO_ASYNC_SQL=1" });
}

function runRegistryCli(args: string[]): number {
  const [operation, root, ...options] = args;
  if (operation !== "check" || !root || root.startsWith("--")
    || new Set(options).size !== options.length || options.some((option) => option !== "--json" && option !== "--strict")) {
    throw new CliUsageError(cliText("usage", "factory registry check PATH [--json] [--strict]"));
  }
  const { ok, stats, diagnostics }: Pick<RegistryCheckResult, "ok" | "stats" | "diagnostics"> =
    statSync(root, { throwIfNoEntry: false })?.isDirectory()
      ? checkRegistry(root)
      : { ok: false, stats: {}, diagnostics: [{ severity: "error", code: "E-LAYOUT", subject: root, message: "Registry path must be an existing directory" }] };
  const counts = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of diagnostics) counts[diagnostic.severity]++;
  const passed = ok && (!options.includes("--strict") || counts.warning === 0);
  if (options.includes("--json")) {
    console.log(JSON.stringify({ root, ok, counts, stats, diagnostics }, null, 2));
  } else {
    for (const diagnostic of diagnostics) {
      const location = diagnostic.file ? `${diagnostic.file}:${diagnostic.line ?? 0}` : "(registry)";
      console.log(`${diagnostic.severity === "error" ? "✖" : "⚠"} ${diagnostic.code} ${location} ${diagnostic.subject}\n    ${diagnostic.message}`);
    }
    console.log(passed ? "✔ " + cliText("passed") : "✖ " + cliText("failed"));
  }
  return passed ? 0 : 1;
}

async function runCommand(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (args.length === 1 && (args[0] === "--help" || args[0] === "help") && Object.hasOwn(factoryCommands, command)) {
    console.log(usage(command));
    return 0;
  }
  if (command === "management") {
    const [action, value, prefix] = args;
    const locale = process.env.MAO_LOCALE?.trim() ? cliLocale() : undefined;
    if (!action || action === "--help" || (action === "help" && args.length === 1)) {
      console.log(usage("management"));
      return 0;
    }
    if (action === "discover" && (args.length === 1 || (args.length === 3 && value === "--prefix" && prefix))) {
      console.log(JSON.stringify(managementCapabilityDocument({ prefix }, undefined, locale), null, 2));
      return 0;
    }
    if (action === "help" && args.length === 2 && managementCapabilities.has(value)) {
      console.log(JSON.stringify(managementCapabilityDocument({ op: value }, undefined, locale), null, 2));
      return 0;
    }
    throw new CliUsageError(usage("management"));
  }
  if (command === "lean") {
    if (!["status", "ensure"].includes(args[0] ?? "") || args.some((item, index) => item === "--root" && (!args[index + 1] || args[index + 1]!.startsWith("--")))) {
      throw new CliUsageError(usage("lean"));
    }
    const root = value(args, "--root") ?? join(process.env.FACTORY_ROOT ?? ".factory", "lean");
    const { enableLeanRuntime, leanRuntimeStatus } = await import("./lean-runtime");
    if (args[0] === "status") {
      console.log(JSON.stringify(await leanRuntimeStatus(root), null, 2));
      return 0;
    }
    if (process.env.MAO_LEAN_ENABLE !== "1") throw new Error("Lean 工具链未启用，请设置 MAO_LEAN_ENABLE=1 后显式执行 ensure");
    console.log(JSON.stringify(await enableLeanRuntime({ root }), null, 2));
    return 0;
  }
  if (command === "maintenance") {
    const directory = process.env.MAO_MAINTENANCE_DIR;
    if (!directory) throw new CliUsageError(cliText("required", "MAO_MAINTENANCE_DIR"));
    if (args.length === 1 && args[0] === "serve") { await runMaintenance(directory); return 0; }
    if (args.length === 1 && args[0] === "enroll") { console.log(JSON.stringify(await enrollRegisteredRelease(directory))); return 0; }
    if (args.length === 1 && args[0] === "launch") return launchRegisteredRelease(directory);
    const launch = args[0] === "release" || args[0] === "rollback";
    if (!["resources", "jobs", "repair", "releases", "release", "rollback"].includes(args[0])
        || args.length !== (launch ? 4 : args[0] === "repair" ? 3 : 1)) {
      throw new CliUsageError("factory maintenance enroll|serve|launch|resources|jobs|repair RESOURCE REQUEST_ID|releases|release REVISION EXPECTED REQUEST_ID|rollback REVISION EXPECTED REQUEST_ID");
    }
    const argumentsByOperation = launch ? { revision: args[1], expected: args[2], requestId: args[3] }
      : args[0] === "repair" ? { resource: args[1], requestId: args[2] } : {};
    const result = await maintenanceRequest("maintenance." + args[0], argumentsByOperation, { ctl: directory, timeoutMs: 15000 });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }
  if (command === "archive") return runArchiveCli(args, validateDag, importBusinessPackage, (value) => console.log(value));
  if (command === "platform") return runPlatformBackupCli(args);
  if (command === "storage") return runStorageCommand(args);
  if (command === "registry") return runRegistryCli(args);
  if (command === "foreman" && args[0] === "conversion") {
    return listConversions(args.slice(1));
  }
  if (command === "business" && args[0] === "verify") {
    if (args.length !== 2 || args[1].startsWith("--")) throw new CliUsageError(cliText("usage", "factory business verify PACKAGE"));
    try {
      await readBusinessPackage(args[1]);
      console.log(JSON.stringify({ ok: true, problems: [], acceptance: "not_run" }, null, 2));
      return 0;
    } catch (error) {
      if (!(error instanceof FactoryError) || error.code !== "PACKAGE_CORRUPT") throw error;
      console.log(JSON.stringify({ ok: false, problems: [error.detail], acceptance: "not_run" }, null, 2));
      return 1;
    }
  }
  if (command === "business" && args[0] === "import") {
    if (args.length !== 4 || args[1].startsWith("--") || args[2] !== "--root" || args[3].startsWith("--")) {
      throw new CliUsageError(cliText("usage", "factory business import PACKAGE --root NEW_ROOT"));
    }
    const result = await importBusinessPackage(args[1], args[3]);
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (command === "business" && args[0] === "accept") return runBusinessAcceptance(args.slice(1));
  if (isStationScope(command) || isStationFlag(command)) {
    return runStationCli(argv);
  }
  if (command === "business" && args[0] === "export" && args.length > 2) return runReviewedBusinessExport(args.slice(1));
  if (command === "business" && args[0] === "export" && (process.env.MAO_STORAGE_MODE === "production" || process.env.MAO_ASYNC_SQL === "1")) {
    requireAsyncRemoteProductionState();
    return process.env.MAO_ASYNC_SQL === "1" ? runAsyncProductionBusinessExport(args) : runProductionBusinessExport(args);
  }
  if (!command || command === "help" || command === "--help") {
    console.log(usage());
    return 0;
  }
  if (command === "serve" || command === "web") {
    const config = resolveStorageProviderConfig(process.env);
    requireAsyncRemoteProductionState();
    const options = { port: Number(process.env.PORT ?? 3000), hostname: command === "web" ? "127.0.0.1" : undefined };
    if (config.state !== "sqlite" || process.env.MAO_ASYNC_SQL === "1") {
      const started = await startAsyncServer(options);
      console.log(cliText("listeningAsync", String(started.server.url)));
      return 0;
    }
    const started = startServer(options);
    console.log(cliText("listening", String(started.server.url)));
    return 0;
  }

  if (process.env.MAO_STORAGE_MODE === "production") rejectSynchronousRemoteCliControl();
  const projectSecretRequest = command === "project" && args[0] === "secret"
    ? parseProjectSecretRequest(args) : undefined;
  const app = createApp({ dispatchWork: false });
  try {
    if (command === "runtime") {
      if (args[0] === "status") {
        console.log(JSON.stringify(await requestJson(app, "/api/v1/runtime"), null, 2));
        return 0;
      }
      if (args[0] === "ensure-ready") {
        const result = await app.fetch(new Request("http://localhost/api/v1/runtime/ensure-ready", { method: "POST", headers: { "content-type": "application/json" } }));
        const body = await result.json();
        console.log(JSON.stringify(body, null, 2));
        return result.ok ? 0 : 4;
      }
      if (args[0] === "doctor") {
        const image = value(args, "--image");
        if (image && (!/^\S+@sha256:[0-9a-f]{64}$/i.test(image) || args.filter((item) => item === "--image").length !== 1)) {
          throw new CliUsageError(cliText("image"));
        }
        const provider = selectedContainerProvider();
        const health = await provider.ensureReady();
        const result: Record<string, unknown> = { provider: provider.name, health };
        if (image) {
          try {
            if (provider.name === "local") throw new Error("本机模式不运行容器镜像");
            const resolved = provider.ensureImage ? await provider.ensureImage(image) : await provider.resolveImage(image);
            result.image = { requested: image, resolved, state: "ready" };
          } catch (error) {
            result.image = { requested: image, state: "failed", reason: error instanceof Error ? error.message : String(error) };
          }
        }
        console.log(JSON.stringify(result, null, 2));
        return health.available && (!image || (result.image as { state: string }).state === "ready") ? 0 : 4;
      }
      throw new CliUsageError(unknownCommand("runtime", args[0]));
    }
    if (command === "project") {
      if (args[0] === "secret") {
        const { projectId, name, purpose } = projectSecretRequest ?? parseProjectSecretRequest(args);
        const { request_id, state } = await requestJson(app, "/api/v1/secrets/requests", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ project_id: projectId, name, purpose: redactText(purpose) }),
        });
        console.log(JSON.stringify({ request_id, state }, null, 2));
        return 0;
      }
      if (args[0] === "register") {
        const options = new Map<string, string>();
        for (let index = 1; index < args.length; index += 2) {
          const [flag, argument] = [args[index], args[index + 1]];
          if (!["--repo", "--requirements", "--name", "--system"].includes(flag) || !argument || argument.startsWith("--") || options.has(flag)) {
            throw new CliUsageError(cliText("usage", "factory project register (--repo URL | --requirements TEXT) [--name NAME] [--system ID]"));
          }
          options.set(flag, argument);
        }
        const input = parseRepositoryRegistration({ repoUrl: options.get("--repo"), requirements: options.get("--requirements"), name: options.get("--name"), systemId: options.get("--system") });
        if (!input) throw new CliUsageError(cliText("project"));
        const result = app.registerRepository(input);
        if (!result) throw new Error(cliText("systemMissing"));
        console.log(JSON.stringify(result, null, 2));
        return 0;
      }
      if (args[0] === "fetch") {
        const [, projectId, digest] = args;
        if (!projectId || !/^sha256:[0-9a-f]{64}$/.test(digest ?? "")) throw new CliUsageError(cliText("required", "PROJECT SHA256"));
        const output = requireValue(args, "--output");
        const result = await app.fetch(new Request(`http://localhost/api/v1/projects/${encodeURIComponent(projectId)}/files/${digest}`));
        if (!result.ok) throw new Error(cliText("uploadMissing"));
        await Bun.write(output, result);
        console.log(output);
        return 0;
      }
      if (args[0] !== "intake") throw new CliUsageError(unknownCommand("project", args[0]));
      const repo = value(args, "--repo");
      const folder = value(args, "--folder");
      const fileRef = value(args, "--file-ref");
      const files = values(args, "--file");
      if (!repo && !folder && !fileRef && !files.length) throw new CliUsageError(cliText("source"));
      const name = value(args, "--name") ?? "新项目";
      let request: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, repo_url: repo, local_folder: folder, uploaded_file_refs: fileRef ? [fileRef] : [] }) };
      if (files.length) {
        const form = new FormData();
        form.set("name", name);
        if (repo) form.set("repo_url", repo);
        if (folder) form.set("local_folder", folder);
        if (fileRef) form.append("uploaded_file_refs", fileRef);
        for (const file of files) form.append("files", Bun.file(file), basename(file));
        request = { method: "POST", body: form };
      }
      const body = await requestJson(app, "/api/v1/projects/intake", request);
      console.log(JSON.stringify(body, null, 2));
      return 0;
    }
    if (command === "business") {
      const subcommand = args[0];
      if (subcommand === "links" || subcommand === "link" || subcommand === "unlink") {
        if (subcommand === "links") {
          if (args.length !== 1) throw new CliUsageError(cliText("usage", "factory business links"));
          console.log(JSON.stringify(await requestJson(app, "/api/v1/factory/links"), null, 2));
        } else {
          const [, sourceSystemId, targetSystemId] = args;
          if (args.length !== 3 || !sourceSystemId || !targetSystemId || sourceSystemId.startsWith("--") || targetSystemId.startsWith("--")) {
            throw new CliUsageError(cliText("usage", `factory business ${subcommand} SOURCE_SYSTEM TARGET_SYSTEM`));
          }
          const path = subcommand === "link" ? "/api/v1/factory/links" : "/api/v1/factory/links/disconnect";
          console.log(JSON.stringify(await requestJson(app, path, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceSystemId, targetSystemId }),
          }), null, 2));
        }
        return 0;
      }
      if (subcommand === "run-show" || subcommand === "action-retry") {
        const retry = subcommand === "action-retry";
        if (args.length !== (retry ? 5 : 3) || args.slice(1).some((id) => !id || id.startsWith("--"))) {
          throw new CliUsageError(retry ? cliText("usage", "factory business action-retry SYSTEM RUN UNIT_RUN ACTION") : cliText("usage", "factory business run-show SYSTEM RUN"));
        }
        const [, systemId, runId, unitRunId, actionId] = args.map(encodeURIComponent);
        const path = `/api/v1/business-systems/${systemId}/runs/${runId}`;
        const result = retry
          ? await requestJson(app, `${path}/unit-runs/${unitRunId}/actions/${actionId}/retry`, { method: "POST" })
          : await requestJson(app, `${path}/diagnosis`);
        console.log(JSON.stringify(result, null, 2));
        return 0;
      }
      if (subcommand === "bind") {
        const [, systemId, unitId, ...flags] = args;
        if (!systemId || !unitId || systemId.startsWith("--") || unitId.startsWith("--")) throw new CliUsageError(cliText("required", "SYSTEM UNIT"));
        const options = new Map<string, string>();
        for (let index = 0; index < flags.length; index += 2) {
          const [key, value] = [flags[index], flags[index + 1]];
          if ((key !== "--harness" && key !== "--model") || !value || value.startsWith("--") || options.has(key)) {
            throw new CliUsageError(cliText("usage", "factory business bind ID UNIT --harness ID [--model ID]"));
          }
          options.set(key, value);
        }
        const harness = options.get("--harness");
        if (!harness) throw new CliUsageError(cliText("value", "--harness"));
        const route = `/api/v1/business-systems/${encodeURIComponent(systemId)}/units/${encodeURIComponent(unitId)}/binding`;
        const binding = await requestJson(app, route, {
          method: "PATCH", headers: { "content-type": "application/json" },
          body: JSON.stringify({ harness_runtime: harness, model: options.get("--model") ?? null }),
        });
        console.log(JSON.stringify(binding, null, 2));
        return 0;
      }
      if (["improvements", "revisions", "controls"].includes(subcommand ?? "")) {
        const id = args[1];
        if (!id) throw new CliUsageError(cliText("required", "SYSTEM"));
        const suffix = subcommand === "improvements" ? "/improvements" : subcommand === "revisions" ? "/runtime/revisions" : "/runtime/controls";
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(id)}${suffix}`), null, 2));
        return 0;
      }
      if (subcommand === "improvement-plan") {
        const systemId = args[1];
        if (!systemId) throw new CliUsageError(cliText("required", "SYSTEM"));
        const decision = requireValue(args, "--decision");
        if (!["retry", "new_run", "patch_machine", "patch_operator", "combined"].includes(decision)) throw new CliUsageError(cliText("usage", "--decision retry|new_run|patch_machine|patch_operator|combined"));
        const improvementId = value(args, "--improvement") ?? (args[2] && !args[2].startsWith("--") ? args[2] : undefined);
        if (!improvementId) throw new CliUsageError(cliText("required", "--improvement ID"));
        const body: Record<string, unknown> = { decision };
        for (const [flag, key] of [["--target-run", "target_run_id"], ["--target-kind", "target_kind"], ["--target-id", "target_id"], ["--patch-summary", "patch_summary"], ["--scope", "scope"], ["--reason", "reason"]] as const) {
          const argument = value(args, flag);
          if (argument !== undefined) body[key] = argument;
        }
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(systemId)}/improvements/${encodeURIComponent(improvementId)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), null, 2));
        return 0;
      }
      if (subcommand === "revision-create") {
        const systemId = args[1];
        if (!systemId) throw new CliUsageError(cliText("required", "SYSTEM"));
        const targetKind = requireValue(args, "--target-kind");
        const targetId = requireValue(args, "--target-id");
        const patchSummary = requireValue(args, "--patch-summary");
        if (targetKind !== "machine" && targetKind !== "operator") throw new CliUsageError(cliText("usage", "--target-kind machine|operator"));
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(systemId)}/runtime/revisions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target_kind: targetKind, target_id: targetId, patch_summary: patchSummary }) }), null, 2));
        return 0;
      }
      if (subcommand === "permission-grant") {
        const systemId = args[1];
        if (!systemId) throw new CliUsageError(cliText("required", "SYSTEM"));
        const targetId = requireValue(args, "--target-id");
        const encoded = value(args, "--grant") ?? (() => {
          const path = value(args, "--grant-file");
          if (!path) return undefined;
          try { return readFileSync(resolve(path), "utf8"); }
          catch { throw new CliUsageError(cliText("read", "--grant-file")); }
        })();
        if (!encoded) throw new CliUsageError(cliText("required", "--grant JSON | --grant-file PATH"));
        let grant: unknown;
        try { grant = JSON.parse(encoded); } catch { throw new CliUsageError(cliText("json", "--grant")); }
        if (!grant || typeof grant !== "object" || Array.isArray(grant)) throw new CliUsageError(cliText("jsonObject", "--grant"));
        const scope = value(args, "--scope");
        if (scope !== undefined && scope !== "future" && scope !== "queued" && scope !== "running") throw new CliUsageError(cliText("usage", "--scope future|queued|running"));
        const body: Record<string, unknown> = { target_id: targetId, grant };
        for (const [flag, key] of [["--scope", "scope"], ["--signal-id", "signal_id"], ["--unit-run-id", "unit_run_id"], ["--reason", "reason"], ["--patch-summary", "patch_summary"]] as const) {
          const argument = value(args, flag);
          if (argument !== undefined) body[key] = argument;
        }
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(systemId)}/runtime/permission-grants`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), null, 2));
        return 0;
      }
      if (subcommand === "control-request") {
        const systemId = args[1];
        if (!systemId) throw new CliUsageError(cliText("required", "SYSTEM"));
        const targetKind = requireValue(args, "--target-kind");
        const targetId = requireValue(args, "--target-id");
        const kind = requireValue(args, "--kind");
        if ((targetKind !== "machine" && targetKind !== "operator") || (kind !== "patch" && kind !== "restart")) throw new CliUsageError(cliText("usage", "--target-kind machine|operator --kind patch|restart"));
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(systemId)}/runtime/controls`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target_kind: targetKind, target_id: targetId, kind, revision_id: value(args, "--revision"), scope: value(args, "--scope"), reason: value(args, "--reason") }) }), null, 2));
        return 0;
      }
      if (subcommand === "control-apply") {
        const systemId = args[1];
        if (!systemId) throw new CliUsageError(cliText("required", "SYSTEM"));
        const controlId = requireValue(args, "--control-id");
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(systemId)}/runtime/controls/${encodeURIComponent(controlId)}/apply`, { method: "POST" }), null, 2));
        return 0;
      }
      if (["units", "runs", "export"].includes(subcommand ?? "")) {
        const id = args[1];
        if (!id) throw new CliUsageError(cliText("required", "SYSTEM"));
        const route = subcommand === "units" ? `/api/v1/business-systems/${encodeURIComponent(id)}/units` : subcommand === "runs" ? `/api/v1/business-systems/${encodeURIComponent(id)}/runs` : `/api/v1/business-systems/${encodeURIComponent(id)}/export`;
        const document = await requestJson(app, route);
        console.log(JSON.stringify(document, null, 2));
        return 0;
      }
      if (subcommand === "run") {
        const id = args[1];
        if (!id) throw new CliUsageError(cliText("required", "SYSTEM"));
        const mode = value(args, "--mode");
        if (args.includes("--mode") && (args.filter((arg) => arg === "--mode").length !== 1 || (mode !== "debug" && mode !== "start"))) {
          throw new CliUsageError(cliText("usage", "--mode debug|start"));
        }
        console.log(JSON.stringify(await requestJson(app, `/api/v1/business-systems/${encodeURIComponent(id)}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inputs: values(args, "--input"), mode }) }), null, 2));
        return 0;
      }
      if (subcommand === "graph" || subcommand === "artifact") {
        const id = args[1];
        if (!id || id.startsWith("--")) throw new CliUsageError(cliText("required", "ID"));
        if (subcommand === "artifact") throw new CliUsageError(cliText("artifacts"));
        const route = subcommand === "graph" ? `/api/v1/business-systems/${encodeURIComponent(id)}/graph` : `/api/v1/projects/${encodeURIComponent(id)}/artifacts`;
        if (subcommand === "graph" && args.length === 2) {
          console.log(JSON.stringify(await requestJson(app, route), null, 2));
          return 0;
        }
        const file = requireValue(args, "--file");
        let document: unknown;
        try { document = JSON.parse(await Bun.file(file).text()); } catch (error) { throw new CliUsageError(`${cliText("read", "JSON")}: ${error instanceof Error ? error.message : String(error)}`); }
        const body = subcommand === "graph" && document && typeof document === "object" && "graph" in document ? (document as Record<string, unknown>).graph : document;
        console.log(JSON.stringify(await requestJson(app, route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(subcommand === "graph" ? { graph: body, by: "official-harness" } : body) }), null, 2));
        return 0;
      }
      if (subcommand === "conversion") {
        throw new CliUsageError(cliText("conversions"));
      }
      throw new CliUsageError(unknownCommand("business", subcommand));
    }
    if (command === "foreman") {
      if (args[0] === "inbox") {
        console.log(JSON.stringify(app.store.listForemanInbox(Number(value(args, "--limit") ?? 50)), null, 2));
        return 0;
      }
      if (args[0] === "claim" || args[0] === "done") {
        const id = args[1];
        if (!id) throw new CliUsageError(cliText("required", "MESSAGE"));
        const result = args[0] === "claim" ? app.store.claimForemanMessage(id) : app.store.completeForemanMessage(id);
        if (!result) throw new Error(cliText("messageMissing"));
        if (args[0] === "done" && result.status !== "done") throw new Error(cliText("turnEnded"));
        console.log(JSON.stringify(result, null, 2));
        return 0;
      }
      throw new CliUsageError(unknownCommand("foreman", args[0]));
    }
    if (command === "talk" && args[0] === "send") {
      const text = args.slice(1).join(" ").trim();
      if (!text) throw new CliUsageError(cliText("required", "TEXT"));
      const { message } = await requestJson(app, "/api/v1/talk", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
      });
      console.log(JSON.stringify(message, null, 2));
      return 0;
    }
    if (command === "talk" && args[0] === "reply") {
      const turnId = requireValue(args, "--turn-id");
      const text = args.filter((item) => item !== "--turn-id" && item !== turnId).join(" ").trim();
      if (!text) throw new CliUsageError(cliText("required", "TEXT"));
      const message = app.store.addTalkMessage({ role: "foreman", body: redactText(text), metadata: { turn_id: turnId } });
      app.events.publish("talk.foreman.replied", message);
      console.log(JSON.stringify(message, null, 2));
      return 0;
    }
    throw new CliUsageError(unknownCommand("factory", command));
  } finally {
    app.stop();
  }
}

function storageJsonError(error: unknown): Record<string, unknown> {
  if (error instanceof ProviderError) return { ok: false, error: { code: error.code, message: error.message, details: error.details } };
  return { ok: false, error: { code: "PROVIDER_UNAVAILABLE", message: error instanceof Error ? error.message : String(error) } };
}

async function runStorageCommand(args: string[]): Promise<number> {
  const operation = args[0];
  const json = args.includes("--json");
  if (!operation || operation === "help" || operation === "--help") { console.log(usage("storage")); return 0; }
  if (!["status", "verify", "migrate"].includes(operation)) throw new CliUsageError(unknownCommand("storage", operation));
  const sourceFlag = args.indexOf("--source");
  if (sourceFlag >= 0) {
    const kind = args[sourceFlag + 1];
    if (operation !== "migrate" || (kind !== "postgres" && kind !== "mysql") || !args.includes("--dry-run")
      || args.filter((item) => item === "--source").length !== 1
      || args.some((item, index) => index !== sourceFlag + 1 && ![operation, "--json", "--dry-run", "--source", "--source-closure"].includes(item))) {
      throw new CliUsageError(cliText("usage", "factory storage migrate --source postgres|mysql --dry-run"));
    }
    const dsn = process.env.MAO_MIGRATION_SOURCE_DSN?.trim();
    if (!dsn) throw new ProviderError("PROVIDER_CONFIG_INVALID", cliText("required", "MAO_MIGRATION_SOURCE_DSN"));
    const options = { dsn, max: 1, connectionTimeout: 10 };
    const source = kind === "postgres" ? new BunPostgresStateProvider(options) : new BunMysqlStateProvider(options);
    try {
      const result = args.includes("--source-closure")
        ? await withSourceObjectiveClosureReaders(process.env, (readers) => inspectRemoteObjectiveMigration(source, undefined, readers))
        : await inspectRemoteObjectiveMigration(source);
      console.log(JSON.stringify(result, null, 2));
      return result.eligible ? 0 : 1;
    } finally {
      // The read transaction has finished. Bound connection teardown so a
      // stalled MySQL TLS close does not keep the CLI alive after its report.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, 5_000); });
      try { await Promise.race([source.close(), deadline]); }
      finally { clearTimeout(timer); }
    }
  }
  const rootFlag = args.indexOf("--root");
  if (rootFlag >= 0 && (!args[rootFlag + 1] || args[rootFlag + 1].startsWith("--") || args.filter((item) => item === "--root").length !== 1)) {
    throw new CliUsageError(cliText("oneValue", "--root PATH"));
  }
  if (args.some((item, index) => ![operation, "--json", "--dry-run", "--root", rootFlag >= 0 ? args[rootFlag + 1] : ""].includes(item) && index !== rootFlag + 1)) {
    throw new CliUsageError(cliText("usage", "factory storage status|verify|migrate [--dry-run] [--json] [--root PATH]"));
  }
  const root = rootFlag >= 0 ? args[rootFlag + 1]! : process.env.FACTORY_ROOT ?? ".factory";
  const providerEnvironment = rootFlag >= 0
    ? { ...process.env, FACTORY_ROOT: root }
    : process.env;
  if (operation === "migrate" && resolveStorageProviderConfig(providerEnvironment).state !== "sqlite") {
    const target = createAsyncStorageProviders({ root, env: providerEnvironment });
    try {
      const dsn=providerEnvironment.MAO_SQLITE_DSN;
      if(dsn && !/^sqlite:\/\/[^?#]+$/i.test(dsn))throw new ProviderError("PROVIDER_CONFIG_INVALID","Invalid source SQLite DSN");
      const report = await migrateStorage({ root, target, asyncTarget: true, dryRun: args.includes("--dry-run"),
        sourceDatabase:dsn?.slice(9)??providerEnvironment.BUSINESS_DB_PATH, factoryDatabase:providerEnvironment.FACTORY_DB_PATH,
        sourceVaultPath:providerEnvironment.MAO_VAULT_PATH, sourceVaultKeyPath:providerEnvironment.MAO_VAULT_KEY_PATH });
      console.log(JSON.stringify({ ok: true, ...report }, null, 2));
      return 0;
    } finally { await closeAsyncStorage(target); }
  }
  let storage;
  try { storage = createStorageProviders({ root, env: providerEnvironment }); }
  catch (error) { console.log(JSON.stringify(storageJsonError(error), null, 2)); return 4; }
  try {
    if (operation === "status") {
      const status = await probeStorageStatus(storage);
      const providers = [status.state, status.blob, status.secret, status.kms] as Array<{ available?: boolean }>;
      const ok = providers.every((item) => item.available === true);
      console.log(JSON.stringify({ ok, ...status }, null, 2));
      return ok ? 0 : 4;
    }
    if (operation === "verify") {
      const problems = await storage.blob.verify();
      const stateProblems = storage.state.verify();
      console.log(JSON.stringify({ ok: problems.length === 0 && stateProblems.length === 0, ...storageStatus(storage), problems, state_problems: stateProblems }, null, 2));
      return problems.length || stateProblems.length ? 1 : 0;
    }
    const config = resolveStorageProviderConfig(providerEnvironment);
    if (config.state === "sqlite" && config.blob === "local" && config.secret === "local") {
      console.log(JSON.stringify({ ok: true, migrated: false, switched: false, dry_run: args.includes("--dry-run"), mode: "local", reason: "local provider is already active" }, null, 2));
      return 0;
    }
    const report = await migrateStorage({ root, target: storage, dryRun: args.includes("--dry-run") });
    console.log(JSON.stringify({ ok: true, ...report }, null, 2));
    return 0;
  } finally { storage.state.close(); }
}

async function openBusinessWriter(storage: ReturnType<typeof createAsyncStorageProviders>) {
  const db = AsyncProviderStateDatabase.from(storage.state);
  const ledger = new CommandLedger(db,process.env.MAO_DEPLOYMENT_MODE==="ha"?(await import("./management-writer")).sqlWriterIdentity:undefined);
  if (!(await ledger.status()).writer) rejectManagement("MANAGEMENT_FENCED");
  const store = await AsyncBusinessStore.open(db);
  store.fenceWrites(tx => ledger.authority(tx));
  return store;
}

async function runBusinessAcceptance(args: string[]): Promise<number> {
  const [id, ...flags] = args;
  const bindingFile = value(flags, "--bindings");
  if (!id || id.startsWith("--") || (flags.length && (flags.length !== 2 || flags[0] !== "--bindings" || !bindingFile))) {
    throw new CliUsageError(cliText("usage", "factory business accept ID [--bindings FILE]"));
  }
  if (process.env.MAO_ASYNC_SQL !== "1") throw new CliUsageError(cliText("required", "MAO_ASYNC_SQL=1"));
  const bindings = packageAcceptanceBindings(bindingFile ? JSON.parse(await Bun.file(bindingFile).text()) : {});
  if (!bindings) throw new CliUsageError(cliText("invalid", "--bindings (registry_root | kernel_inputs | inputs | run_key)"));
  const root = resolve(process.env.FACTORY_ROOT ?? ".factory");
  const storage = createAsyncStorageProviders({ root });
  try {
    const store = await openBusinessWriter(storage);
    const kernel = await AsyncBusinessKernel.open({ store, root, blob: storage.blob });
    try {
      const report = await acceptAsyncBusinessSystem(store, id, storage.secret, (system, admitInputs) => kernel.acceptPortableSystem(system, admitInputs), bindings);
      console.log(JSON.stringify(report, null, 2));
      return report.runStatus === "failed" || report.runStatus === "cancelled" ? 1 : 0;
    } finally { await kernel.close(); }
  } finally { await closeAsyncStorage(storage); }
}

async function importBusinessPackage(source: string, destination: string) {
  const verified = await readBusinessPackage(source);
  const document = verified.document as Record<string, unknown>;
  validatePortableBusinessDocument(document, validateDag);
  if (process.env.MAO_STORAGE_MODE === "production") requireAsyncRemoteProductionState();
  if (process.env.MAO_ASYNC_SQL === "1" || Array.isArray(document.externalResources) && document.externalResources.length) {
    const root = resolve(destination);
    const environment = { ...process.env, FACTORY_ROOT: root };
    const storage = createAsyncStorageProviders({ root, env: environment });
    try {
      const store = await openBusinessWriter(storage);
      for (const blob of verified.blobs) {
        await installPortableBlob(storage.blob, businessPackageBlob(verified.root, blob.digest), blob);
      }
      const registryRoot = await installPortableRegistry(document, root, storage.blob);
      const system = await installWithArchiveResources([document], { store, root, blob: storage.blob, secret: storage.secret }, store.uuid(),
        ([archiveInstallation]) => importAsyncBusinessSystem(store, document, {
          blobSizes: new Map(verified.blobs.map(({ digest, size }) => [digest, size])),
          validateGraph: validateDag, registryRoot, requireAcceptance: true, archiveInstallation,
        }));
      return { root, system, acceptance: "needs_acceptance", storage: storage.config };
    } finally {
      await closeAsyncStorage(storage);
    }
  }
  if (Array.isArray(document.ingress) && document.ingress.length
    || Array.isArray(document.deliveryWebhooks) && document.deliveryWebhooks.length
    || document.registry !== undefined) throw new CliUsageError(cliText("required", "MAO_ASYNC_SQL=1"));
  if (process.env.MAO_STORAGE_MODE === "production") {
    const root = resolve(destination);
    const environment = { ...process.env, FACTORY_ROOT: root };
    const storage = createStorageProviders({ root, env: environment });
    let store: SqliteStore | undefined;
    try {
      const database = storage.state.database;
      if (!database) rejectManagement("MANAGEMENT_FENCED");
      const writable = localAuthorityGuard(database);
      if (!writable()) rejectManagement("MANAGEMENT_FENCED");
      store = new SqliteStore(":memory:", ":memory:", { database });
      store.fenceWrites(writable);
      for (const blob of verified.blobs) {
        await installPortableBlob(storage.blob, businessPackageBlob(verified.root, blob.digest), blob);
        store.recordIntakeUpload(blob.digest, blob.size);
      }
      const system = importBusinessSystem(store, verified.document as Record<string, unknown>, validateDag);
      registerVerifiedArtifactFiles(store, system.id, verified.blobs);
      return { root, system, acceptance: "not_run", storage: storage.config };
    } finally {
      store?.close();
      storage.state.close();
    }
  }
  return publishBusinessDirectory(destination, async (stage) => {
    const database = join(stage, "factory.db");
    const vault = new VaultStore(join(stage, "vault.json"), join(stage, "vault.key"));
    const buyer = createApp({ storageRoot: stage, dbPath: database, legacyPath: database, vault, dispatchWork: false });
    try {
      const warehouse = new Warehouse(stage, buyer.store.db, buyer.store.clock, new RandomIds());
      for (const { digest, size } of verified.blobs) {
        const actual = await warehouse.putFile(businessPackageBlob(verified.root, digest));
        if (actual !== digest) throw new FactoryError("PACKAGE_CORRUPT", "安装时内容摘要不匹配", { digest });
        buyer.store.recordIntakeUpload(digest, size);
      }
      const document = await requestJson(buyer, "/api/v1/business-systems/import", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(verified.document),
      });
      registerVerifiedArtifactFiles(buyer.store, document.system.id, verified.blobs);
      return { root: resolve(destination), system: document.system, acceptance: "not_run" };
    } finally { buyer.stop(); }
  });
}

function listConversions(args: string[]): number {
  const [operation, ...flags] = args;
  if (operation !== "ls") throw new CliUsageError(cliText("usage", "factory foreman conversion ls"));
  const options = new Map<string, string>();
  for (let index = 0; index < flags.length; index++) {
    const key = flags[index];
    if (key === "--json") continue;
    const argument = flags[++index];
    if ((key !== "--status" && key !== "--root") || !argument || argument.startsWith("--") || options.has(key)) {
      throw new CliUsageError(cliText("oneValue", "--status | --root"));
    }
    options.set(key, argument);
  }
  const status = options.get("--status");
  if (status !== undefined && status !== "open" && status !== "in_progress" && status !== "resolved") {
    throw new CliUsageError(cliText("usage", "--status open|in_progress|resolved"));
  }
  const context = Context.open(options.get("--root") ?? process.env.FACTORY_ROOT ?? ".factory");
  try {
    console.log(JSON.stringify(new ConversionStore(context).list(status).map(conversionDocument), null, 2));
    return 0;
  } finally { context.close(); }
}

export async function main(argv = Bun.argv.slice(2)): Promise<number> {
  try {
    return await runCommand(argv);
  } catch (error) {
    const code = error instanceof CliUsageError ? 2 : stationErrorExit(error);
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof CliUsageError) console.error(usage(argv[0]));
    return code;
  }
}

if (import.meta.main) {
  const code = await main();
  const command = Bun.argv[2];
  if (code !== 0 || (command !== "serve" && command !== "web")) process.exit(code);
}
