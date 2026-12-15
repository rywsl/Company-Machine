import { linkSync, lstatSync, mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { archiveIdentity } from "./archive-import-receipt";
import { archiveReviewOperatorId } from "./archive-review";
import { createArchiveInventory } from "./archive-inventory";
import { rebindArchiveResources } from "./archive-workflow";
import { openAsyncBusinessStore } from "./async-db";
import { extractBusinessTar, extractBusinessZip, writeBusinessTar } from "./business-archive-files";
import { BUSINESS_BUNDLE_FORMAT, importBusinessBundleDirectory, readBusinessBundleDirectory, writeBusinessBundleDirectory, writeBusinessBundleFile } from "./business-bundle";
import { publishBusinessDirectory, readBusinessPackage } from "./business-package";
import { PLATFORM_BACKUP_FORMAT, restorePlatformBackup, verifyPlatformBackup } from "./platform-backup";
import { setActivePlatformSettingsOverride, stripRemovedPlatformSettings } from "./platform-settings";
import { CliUsageError } from "./station-cli";
import { closeAsyncStorage, createAsyncStorageProviders } from "./storage-factory";

type Json = Record<string, unknown>;
type GraphValidator = (graph: unknown) => string | undefined;
type LegacyImport = (source: string, root: string) => Promise<unknown>;

export const archiveCommands = [
  "inspect SOURCE",
  "verify SOURCE",
  "export DEST ID... [--include-sensitive PATH]... [--root ROOT]",
  "import SOURCE --root ROOT",
  "rebind SYSTEM --root ROOT",
  "reviewer SYSTEM [--operator UNIT | --clear] [--root ROOT]",
];
export const archiveCliUsage = "factory archive commands\n  " + archiveCommands.join("\n  ");

export function parseArchiveCliFlags(args: readonly string[], allowedValueFlags: readonly string[], allowedSwitches: readonly string[] = []) {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const switches = new Set<string>();
  for (let index = 0; index < args.length; index++) {
    const field = args[index];
    if (!field.startsWith("--")) { positional.push(field); continue; }
    if (allowedSwitches.includes(field) && !switches.has(field)) { switches.add(field); continue; }
    if (!allowedValueFlags.includes(field)) throw new CliUsageError(`unexpected option ${field}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new CliUsageError(`${field} requires a value`);
    const previous = flags.get(field) ?? [];
    if (previous.length && field !== "--include-sensitive") throw new CliUsageError(`repeated option ${field}`);
    if (field === "--include-sensitive" && value !== "*" && !/^[A-Za-z0-9_.:%/-]{1,512}$/.test(value)) {
      throw new CliUsageError("--include-sensitive expects a path from the archive resource tree");
    }
    flags.set(field, [...previous, value]);
  }
  return { positional, flags, switches };
}

async function withArchiveSource<T>(source: string, action: (root: string, format: string) => Promise<T>): Promise<T> {
  const absolute = resolve(source);
  const info = lstatSync(absolute);
  if (!info.isDirectory() && !info.isFile()) throw new Error("archive source must be a regular file or directory");
  const stage = info.isDirectory() ? undefined : mkdtempSync(join(tmpdir(), "mao-archive-command-"));
  try {
    if (stage) {
      if (extname(absolute).toLowerCase() === ".tar") await extractBusinessTar(absolute, stage);
      else await extractBusinessZip(absolute, stage);
    }
    const root = stage ?? absolute;
    const manifest = join(root, "manifest.json");
    if (!lstatSync(manifest).isFile()) throw new Error("archive manifest must be a regular file");
    const { format } = JSON.parse(await Bun.file(manifest).text()) as Json;
    if (typeof format !== "string") throw new Error("archive format is missing");
    return await action(root, format);
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function inspectArchive(source: string, validateGraph: GraphValidator) {
  return withArchiveSource(source, async (directory, format) => {
    if (format === BUSINESS_BUNDLE_FORMAT) {
      const { manifest, documents } = await readBusinessBundleDirectory(directory, validateGraph);
      return { format, inventory: manifest.inventory ?? createArchiveInventory(documents), review: documents.flatMap(({ archiveReview }) => archiveReview ? [archiveReview] : []) };
    }
    if (format === PLATFORM_BACKUP_FORMAT) {
      const { ok, manifest, problems } = await verifyPlatformBackup(directory);
      if (!ok || !manifest) throw new Error(`platform backup verification failed (${problems[0]?.kind ?? "manifest"})`);
      const documents = await Promise.all(manifest.systems.map(async ({ path }) => JSON.parse(await Bun.file(join(directory, path)).text()) as Json));
      return { format, inventory: manifest.inventory ?? createArchiveInventory(documents), review: documents.flatMap(({ archiveReview }) => archiveReview ? [archiveReview] : []) };
    }
    const parsed = await readBusinessPackage(directory);
    return { format, inventory: parsed.inventory, review: (parsed.document as Json).archiveReview };
  });
}

export async function withArchiveStore<T>(root: string, work: (context: {
  root: string;
  store: Awaited<ReturnType<typeof openAsyncBusinessStore>>;
  blob: ReturnType<typeof createAsyncStorageProviders>["blob"];
  secret: ReturnType<typeof createAsyncStorageProviders>["secret"];
}) => Promise<T>): Promise<T> {
  const storage = createAsyncStorageProviders({ root, env: { ...process.env, FACTORY_ROOT: root } });
  let store: Awaited<ReturnType<typeof openAsyncBusinessStore>> | undefined;
  try {
    store = await openAsyncBusinessStore(storage);
    const settings = await store.getPlatformRecord("platform_settings");
    setActivePlatformSettingsOverride(stripRemovedPlatformSettings(settings?.value));
    return await work({ root, store, blob: storage.blob, secret: storage.secret });
  } finally {
    await store?.close();
    await closeAsyncStorage(storage);
  }
}

export async function runArchiveCli(args: string[], validateGraph: GraphValidator, legacyImport: LegacyImport, write: (value: string) => void): Promise<number> {
  const [operation, ...options] = args;
  if (operation === "help" || operation === "--help" || operation === undefined) {
    write(archiveCliUsage);
    return 0;
  }
  const readOnly = operation === "inspect" || operation === "verify";
  const { positional, flags, switches } = parseArchiveCliFlags(options,
    readOnly ? [] : operation === "export" ? ["--include-sensitive", "--root"] : operation === "reviewer" ? ["--root", "--operator"] : ["--root"],
    operation === "reviewer" ? ["--clear"] : []);
  const [source, ...ids] = positional;
  if (!source || (operation === "export" ? !ids.length : ids.length)) throw new CliUsageError(`invalid arguments for archive ${operation}`);
  const print = (value: unknown) => write(JSON.stringify(value, null, 2));
  if (readOnly) {
    try {
      const result = await inspectArchive(source, validateGraph);
      print(operation === "inspect" ? { ok: true, ...result } : { ok: true, format: result.format });
      return 0;
    } catch {
      print({ ok: false, code: "ARCHIVE_INVALID" });
      return 1;
    }
  }
  const root = resolve(flags.get("--root")?.[0] ?? process.env.FACTORY_ROOT ?? ".factory");
  if (operation === "export") {
    const destination = resolve(source);
    const targets = ids.map((id) => ({ id }));
    const archiveOptions = { includeSensitive: flags.get("--include-sensitive") };
    const extension = extname(destination).toLowerCase();
    const manifest = await withArchiveStore(root, async (context) => {
      if (extension !== ".zip" && extension !== ".tar") {
        return publishBusinessDirectory(destination, (stage) => writeBusinessBundleDirectory(context, targets, stage, archiveOptions));
      }
      const parent = dirname(destination);
      mkdirSync(parent, { recursive: true });
      const stage = mkdtempSync(join(parent, "." + basename(destination) + "-"));
      try {
        const directory = join(stage, "package");
        const file = join(stage, "archive" + extension);
        const report = await writeBusinessBundleDirectory(context, targets, directory, archiveOptions);
        if (extension === ".zip") await writeBusinessBundleFile(file, directory, report);
        else await writeBusinessTar(file, new Map(["manifest.json", ...report.files.map(({ path }) => path)]
          .map((path) => [path, join(directory, path)])));
        linkSync(file, destination);
        return report;
      } finally {
        await rm(stage, { recursive: true, force: true, maxRetries: 5 });
      }
    });
    print(manifest);
    return 0;
  }
  if (operation === "import") {
    if (!flags.has("--root")) throw new CliUsageError("archive import requires --root ROOT");
    const imported = await withArchiveSource(source, async (directory, format) => {
      const installationId = archiveIdentity(await Bun.file(join(directory, "manifest.json")).json());
      if (format === BUSINESS_BUNDLE_FORMAT) return withArchiveStore(root, (context) => importBusinessBundleDirectory(context, directory, validateGraph, installationId));
      if (format === PLATFORM_BACKUP_FORMAT) return withArchiveStore(root, (context) => restorePlatformBackup(directory, { ...context, validateGraph, installationId }));
      return legacyImport(directory, root);
    });
    print(imported);
    return 0;
  }
  if (operation === "rebind") {
    if (!flags.has("--root")) throw new CliUsageError("archive rebind requires --root ROOT");
    print(await withArchiveStore(root, (context) => rebindArchiveResources(source, context)));
    return 0;
  }
  if (operation === "reviewer") {
    const operatorUnitId = flags.get("--operator")?.[0];
    if (operatorUnitId && switches.has("--clear")) throw new CliUsageError("choose --operator or --clear");
    const settings = await withArchiveStore(root, async ({ store }) => {
      const system = await store.getBusinessSystem(source);
      if (!system) throw new Error("business system not found");
      if (!operatorUnitId && !switches.has("--clear")) return { operatorUnitId: archiveReviewOperatorId(system.metadata.archiveReview) ?? null };
      const unit = operatorUnitId ? await store.getBusinessUnit(operatorUnitId) : undefined;
      if (operatorUnitId && (!archiveReviewOperatorId({ operatorUnitId }) || unit?.kind !== "operator" || unit.businessSystemId !== source || unit.status === "archived")) {
        throw new Error("archive review requires an active Operator in the business system");
      }
      await store.updateBusinessSystemMetadata(source, { archiveReview: unit ? { operatorUnitId: unit.id } : null });
      return { operatorUnitId: unit?.id ?? null };
    });
    print(settings);
    return 0;
  }
  throw new CliUsageError("invalid archive command");
}
