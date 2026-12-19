import { readFile } from "node:fs/promises";
import { readAssetFactoryConfig, rejectKnownAssetSecrets, withActiveAssetSnapshot } from "./asset-cli";
import { FactoryError } from "./legacy/errors";
import { ObjectiveGrantStore, requireObjectiveRestoreAcceptance } from "./objective-grants";
import { releaseObjectiveSource } from "./objective-source-release";
import { AsyncProviderStateDatabase } from "./state-database";
import { createAsyncStorageProviders } from "./storage-factory";

export const objectiveCommands = {
  objective: ["authorize ASSET --grant FILE --by NAME", "ls", "show ID", "pause ID --reason TEXT --by NAME",
    "resume ID --by NAME", "revoke ID --reason TEXT --by NAME", "accept-restore GENERATION --by NAME",
    "release-source ID --transfer-id ID --by NAME"],
};

export type ObjectiveOperation = "authorize" | "ls" | "show" | "pause" | "resume" | "revoke" | "accept-restore" | "release-source";

export async function runObjectiveCli(root: string, operation: ObjectiveOperation, id: string, flags: { by?: string; reason?: string; file?: string; transferId?: string }) {
  const config = await readAssetFactoryConfig(root);
  const environment = config?.assets?.environment;
  if (["authorize", "resume"].includes(operation) && (config?.continuity?.enabled !== true || config?.foreman?.mode !== "resident"
    || !environment || typeof environment !== "object" || Array.isArray(environment) || !Object.keys(environment).length
    || typeof config?.governance?.registry !== "string" || !config.governance.registry.trim())) {
    throw new FactoryError("CONTINUITY_CONFIG_INVALID", "目标授权需启用 continuity、资产、常驻 Foreman 和 Registry");
  }
  let grant: unknown;
  if (operation === "authorize") {
    try { grant = JSON.parse(await readFile(flags.file!, "utf8")); }
    catch { throw new FactoryError("OBJECTIVE_INVALID", "无法读取目标授权 JSON 文件", { field: "grant" }); }
  }
  const storage = createAsyncStorageProviders({ root });
  const db = AsyncProviderStateDatabase.from(storage.state);
  try {
    // Recovery can still be committing when a separate CLI process opens the
    // store. Wait on this connection before schema reads, never replay a grant.
    if (db.dialect === "sqlite") await db.exec("PRAGMA busy_timeout = 5000");
    const store = await ObjectiveGrantStore.open(db);
    if (operation === "ls") return await store.list();
    if (operation === "show") return await store.get(id);
    await rejectKnownAssetSecrets(db, storage.secret, JSON.stringify({ grant, by: flags.by, reason: flags.reason, transferId: flags.transferId, environment }));
    if (operation === "accept-restore") return await store.acceptRestore(Number(id), flags.by!);
    if (operation === "release-source") return await releaseObjectiveSource(db, id, flags.transferId!, flags.by!);
    if (operation === "authorize") return await withActiveAssetSnapshot(db, storage.blob, root, (snapshot) => store.authorize(id, grant, snapshot, flags.by!));
    if (operation === "resume") {
      await requireObjectiveRestoreAcceptance(db);
      return await withActiveAssetSnapshot(db, storage.blob, root, (snapshot) => store.change(id, operation, flags.by!, undefined, snapshot));
    }
    return await store.change(id, operation, flags.by!, flags.reason);
  } finally { await db.close(); }
}
