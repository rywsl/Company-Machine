import type { ContainerProvider } from "../runtime/podman";
import type { AsyncBusinessStore } from "./async-db";
import type { SqliteStore } from "./db";
import { harnessCatalog, officialHarness, type OfficialHarnessName } from "./harness";
import { buildLatestHarnessImage } from "./harness-image-upgrade";
import { defaultPlatformSettings, mergePlatformSettings, stripRemovedPlatformSettings } from "./platform-settings";
import { isManagedHarnessImageReference } from "./trusted-foreman-image";

export const harnessUpgradePath = "/api/web/harnesses/upgrade";
export type HarnessImageBuilder = typeof buildLatestHarnessImage;
type Image = Awaited<ReturnType<HarnessImageBuilder>>;
type Store = { sync: SqliteStore } | { async: AsyncBusinessStore };
type Row = { id: string; execution_mode?: string; image?: string | null; settings?: string };
type Result = { status: number; body: Record<string, unknown> };

export const upgradedImageKey = (runtime: string) => `harness-image:${runtime}`;

export function upgradedImage(runtime: string, image: unknown): string | undefined {
  return typeof image === "string" && isManagedHarnessImageReference(image)
    && image.split(/[:@]/, 1)[0] === `localhost/mao-managed/foreman-${runtime}` ? image : undefined;
}

class UpgradeConflict extends Error {}

// Recheck scope and bindings inside the publish transaction. A long build must
// never write back a stale profile or replace a user's private image.
function targets(runtime: OfficialHarnessName, rows: Row[], settings: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv) {
  const platform = mergePlatformSettings(defaultPlatformSettings(env), stripRemovedPlatformSettings(settings));
  const profiles = rows.map(row => ({ ...row, runtime, image: row.image ?? undefined }));
  const scope = harnessCatalog(profiles, platform).find(item => item.id === runtime)?.execution_scope;
  if (platform.runtime.provider === "local" || scope !== "container") throw new UpgradeConflict("仅容器中的 Harness 支持升级");
  const containers = rows.filter(row => row.execution_mode === "trusted_container" || (!row.execution_mode && row.image));
  const selected = containers.filter(row => !row.image || upgradedImage(runtime, row.image));
  if (containers.length && !selected.length) throw new UpgradeConflict("当前 Harness 仅使用自定义镜像，请在配置中更新镜像摘要");
  return selected;
}

const selectProfiles = "SELECT id,execution_mode,image FROM harness_profiles WHERE runtime=?";
const selectAsyncProfiles = "SELECT id,execution_mode,image,settings FROM async_harness_profiles WHERE runtime=?";

// Builds run outside the transaction. Only a verified digest becomes the
// default for future profiles. Existing execution snapshots are never edited.
async function publish(store: Store, runtime: OfficialHarnessName, env: NodeJS.ProcessEnv, check: () => void, result?: Image) {
  if ("sync" in store) {
    const db = store.sync.db;
    return db.transaction(() => {
      const rows = db.query<Row, [string]>(selectProfiles).all(runtime);
      const selected = targets(runtime, rows, store.sync.getPlatformRecord("platform_settings")?.value, env);
      check();
      if (!result) return [];
      const update = db.query("UPDATE harness_profiles SET image=?,image_origin='managed',verification='{}',updated_at=? WHERE id=?");
      for (const row of selected) update.run(result.image, store.sync.timestamp(), row.id);
      store.sync.setPlatformRecord(upgradedImageKey(runtime), result);
      return selected.map(row => row.id);
    }).immediate();
  }
  return store.async.db.transaction(async db => {
    const settings = await store.async.getPlatformRecord("platform_settings", db, Boolean(result));
    const lock = result && (db.dialect === "mysql" || db.dialect === "postgres") ? " FOR UPDATE" : "";
    const rows = await db.query<Row>(selectAsyncProfiles + lock).all(runtime);
    const selected = targets(runtime, rows, settings?.value, env);
    check();
    if (!result) return [];
    for (const row of selected) {
      const settings = JSON.parse(row.settings ?? "{}");
      delete settings.verification;
      await db.query("UPDATE async_harness_profiles SET image=?,image_origin='managed',settings=?,updated_at=? WHERE id=?")
        .run(result.image, JSON.stringify(settings), store.async.timestamp(), row.id);
    }
    await store.async.setPlatformRecord(upgradedImageKey(runtime), result, db);
    check();
    return selected.map(row => row.id);
  });
}

export function createHarnessUpgrade(options: {
  provider: () => ContainerProvider | undefined;
  ensureRuntime: () => Promise<void>;
  build?: HarnessImageBuilder;
  verificationJobs: Map<string, AbortController>;
  env?: NodeJS.ProcessEnv;
  response: (body: unknown, status: number) => Response;
}) {
  const pending = new Map<string, Promise<Result>>();
  async function run(runtime: OfficialHarnessName, store: Store): Promise<Result> {
    const provider = options.provider();
    const check = () => {
      if (provider !== options.provider()) throw new UpgradeConflict("容器运行时已改变，请重新升级");
    };
    const env = options.env ?? process.env;
    try {
      if (!provider || provider.name === "local") throw new UpgradeConflict("仅容器中的 Harness 支持升级");
      await publish(store, runtime, env, check);
      await options.ensureRuntime();
      check();
      const build = options.build ?? buildLatestHarnessImage;
      const result = await build(provider, runtime);
      if (!upgradedImage(runtime, result.image)) throw new Error("Invalid managed image digest");
      const probes = new Map(options.verificationJobs);
      const updatedIds = await publish(store, runtime, env, check, result);
      // Cancel only probes for replaced images, after commit. Business sessions
      // and probes already started against the new digest retain their owners.
      for (const id of updatedIds) {
        const probe = probes.get(id);
        if (probe && options.verificationJobs.get(id) === probe) {
          options.verificationJobs.delete(id);
          probe.abort();
        }
      }
      return { status: 200, body: { ok: true, runtime, image: result.image, versions: result.versions, updated: updatedIds.length } };
    } catch (error) {
      if (error instanceof UpgradeConflict) return { status: 409, body: { code: "HARNESS_UPGRADE_CONFLICT", message: error.message } };
      // Raw build output may include registry credentials.
      return { status: 502, body: { code: "HARNESS_UPGRADE_FAILED", message: "Harness 升级失败，已保留原镜像。请检查容器运行时和软件源后重试。" } };
    }
  }
  return async (input: Record<string, unknown>, store: Store) => {
    const runtime = typeof input?.runtime === "string" && officialHarness(input.runtime)?.id;
    if (!runtime) return options.response({ code: "INVALID_HARNESS", message: "请选择官方 Harness" }, 400);
    let work = pending.get(runtime);
    if (!work) {
      work = run(runtime, store).finally(() => pending.delete(runtime));
      pending.set(runtime, work);
    }
    const { body, status } = await work;
    return options.response(body, status);
  };
}
