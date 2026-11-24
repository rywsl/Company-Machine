import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { JobEvidenceAssetStore } from "./job-evidence-assets";
import { AsyncRegistrySnapshots } from "./legacy/async-registry-snapshots";
import { FactoryError } from "./legacy/errors";
import { readGovernedRegistry } from "./legacy/registry-config";
import type { Snapshot } from "./legacy/snapshot";
import { ObjectiveContractAuthority } from "./objective-authority";
import { LocalSecretProvider, type BlobProvider } from "./providers";
import { AsyncProviderStateDatabase, asyncTableColumns, type AsyncStateDatabase } from "./state-database";
import { createAsyncStorageProviders, type AsyncStorageProviders } from "./storage-factory";

export const assetCommands = { asset: ["put FILE --by NAME", "show ID"], knowledge: ["authorize ID --by NAME"] };

export async function readAssetFactoryConfig(root: string) {
  try {
    return JSON.parse(await readFile(join(root, "factory.json"), "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    if (error instanceof SyntaxError) throw new FactoryError("ASSET_INVALID", "factory.json 不是有效 JSON", { field: "assets" });
    throw error;
  }
}

export async function rejectKnownAssetSecrets(db: AsyncStateDatabase, secret: AsyncStorageProviders["secret"], payload: string): Promise<void> {
  const refs = new Set(secret instanceof LocalSecretProvider ? secret.vault.refs() : []);
  const inventories = [
    ["secret_requests", "SELECT vault_ref AS ref FROM secret_requests"],
    ["async_harness_profiles", "SELECT secret_ref AS ref FROM async_harness_profiles"],
    ["ingress_routes", "SELECT secret_ref AS ref FROM ingress_routes"],
    ["delivery_webhooks", "SELECT secret_ref AS ref FROM delivery_webhooks"],
  ];
  for (const [table, sql] of inventories) {
    if (!(await asyncTableColumns(db, table)).size) continue;
    for (const { ref } of await db.query<{ ref: string | null }>(sql).all()) if (ref) refs.add(ref);
  }
  for (const ref of refs) {
    const value = await secret.get(ref);
    if (value && payload.includes(JSON.stringify(value).slice(1, -1))) {
      throw new FactoryError("ASSET_SECRET", "资产登记包含已配置的密钥", { path: "document" });
    }
  }
}

export async function withActiveAssetSnapshot<T>(db: AsyncStateDatabase, blob: BlobProvider, root: string, work: (snapshot: Snapshot) => Promise<T>): Promise<T> {
  const registry = readGovernedRegistry(root);
  if (!registry || !(await asyncTableColumns(db, "epoch_pointers")).size) {
    throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
  }
  const active = await db.query<{ commit: string | null }>('SELECT "commit" FROM epoch_pointers WHERE name=?').get("active");
  if (!active?.commit) throw new FactoryError("EPOCH_UNSET", "没有已激活的 Registry epoch");
  const snapshots = new AsyncRegistrySnapshots(db, blob);
  await snapshots.init();
  await snapshots.capture(registry.registry, active.commit);
  return snapshots.withSnapshot(active.commit, work);
}

export async function runAssetCli(root: string, operation: "put" | "show" | "authorize", target: string, by?: string) {
  const environment = (await readAssetFactoryConfig(root))?.assets?.environment;
  if (!environment || typeof environment !== "object" || Array.isArray(environment) || !Object.keys(environment).length) {
    throw new FactoryError("ASSET_NOT_ENABLED", "在 factory.json 中配置 assets.environment 后才能登记与授权资产", { field: "assets.environment" });
  }
  let document: unknown;
  if (operation === "put") {
    try { document = JSON.parse(await readFile(target, "utf8")); }
    catch { throw new FactoryError("ASSET_INVALID", "无法读取资产 JSON 文件"); }
  }
  const storage = createAsyncStorageProviders({ root });
  const db = AsyncProviderStateDatabase.from(storage.state);
  try {
    const evidence = new JobEvidenceAssetStore(db, root, storage.blob);
    if (operation === "show") return await evidence.get(target);
    if (!by) throw new FactoryError("ASSET_INVALID", "缺少宿主审计身份", { field: "by" });
    if (operation === "put" && document && typeof document === "object" && "kind" in document && document.kind === "evidence") {
      return await evidence.put(document, by, (transaction, serialized) =>
        rejectKnownAssetSecrets(transaction, storage.secret, serialized + "\n" + JSON.stringify({ by, environment })));
    }
    await rejectKnownAssetSecrets(db, storage.secret, JSON.stringify({ document, by, environment }));
    const authority = await ObjectiveContractAuthority.open(db);
    if (operation === "put") {
      if (document && typeof document === "object" && "kind" in document && document.kind === "objective") {
        return await authority.registerObjective(document, by);
      }
      return await authority.register(document, by);
    }
    return await withActiveAssetSnapshot(db, storage.blob, root, (snapshot) => authority.authorize(target, snapshot, by, { requireActiveEpoch: true }));
  } finally { await db.close(); }
}
