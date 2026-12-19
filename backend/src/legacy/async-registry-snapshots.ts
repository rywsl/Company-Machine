import { mkdtempSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BlobProvider } from "../providers";
import { insertIgnore } from "../sql";
import type { AsyncStateDatabase } from "../state-database";
import type { readConfiguredConstitutionAuthority } from "../constitution-authority";
import { FactoryError } from "./errors";
import { canonicalBytes, canonicalJson, digestBytes } from "./foundation";
import { applyConstitutionAuthority, freezeRegistrySnapshot, loadRegistryTree, readRegistryTree, restoreRegistrySnapshot, Snapshot, type FrozenRegistryRow } from "./snapshot";
type ArchiveProcess = { stdout: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void };

export class AsyncRegistrySnapshots {
  constructor(private readonly db: AsyncStateDatabase, private readonly blob: BlobProvider) {}

  async init(): Promise<void> {
    // A protected constitution can give the same source commit several
    // effective epochs. Never substitute a live pointer for this mapping.
    await this.db.exec("CREATE TABLE IF NOT EXISTS async_registry_sources (source_oid VARCHAR(64) NOT NULL,epoch VARCHAR(64) NOT NULL,tree_digest VARCHAR(71) NOT NULL,payload_digest VARCHAR(71) NOT NULL,PRIMARY KEY(source_oid,epoch))");
    if (this.db.dialect === "mysql") {
      await this.db.exec("CREATE TABLE IF NOT EXISTS registry_snapshots (epoch VARCHAR(255) PRIMARY KEY, tree_digest VARCHAR(255) NOT NULL, payload LONGTEXT NOT NULL, payload_digest VARCHAR(255) NOT NULL)");
      await this.db.exec("CREATE TABLE IF NOT EXISTS async_registry_files (epoch VARCHAR(255) PRIMARY KEY, files LONGTEXT NOT NULL)");
    } else {
      await this.db.exec("CREATE TABLE IF NOT EXISTS registry_snapshots (epoch VARCHAR(255) PRIMARY KEY, tree_digest VARCHAR(255) NOT NULL, payload TEXT NOT NULL, payload_digest VARCHAR(255) NOT NULL)");
      await this.db.exec("CREATE TABLE IF NOT EXISTS async_registry_files (epoch VARCHAR(255) PRIMARY KEY, files TEXT NOT NULL)");
    }
  }

  async has(epoch: string): Promise<boolean> {
    return Boolean(await this.find(epoch));
  }

  async readFrozen(epoch: string): Promise<Snapshot | undefined> {
    const row = await this.find(epoch);
    if (!row || !await this.db.query("SELECT epoch FROM async_registry_files WHERE epoch=?").get(epoch)) return undefined;
    return restoreRegistrySnapshot(epoch, row);
  }

  async capture(registry: string, commit?: string, authority?: ReturnType<typeof readConfiguredConstitutionAuthority>): Promise<Snapshot> {
    if (!commit) return this.captureTree(registry, undefined, authority);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new FactoryError("EPOCH_CORRUPT", "Registry commit 无效", { commit });
    const stage = mkdtempSync(join(tmpdir(), "mao-registry-"));
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
      const runtime = Bun as unknown as { spawn(argv: string[], options: Record<string, unknown>): ArchiveProcess };
      const child = runtime.spawn(["git", "-C", registry, "archive", "--format=tar", commit], {
        stdout: "pipe", stderr: "ignore", env: { ...env, GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" },
      });
      const timer = setTimeout(() => child.kill(), 60_000);
      try {
        const [archive, status] = await Promise.all([new Response(child.stdout).blob(), child.exited]);
        if (status !== 0) throw new FactoryError("EPOCH_NOT_FOUND", "无法读取已激活的 Registry commit", { commit });
        const Archive = (Bun as unknown as { Archive: new (blob: Blob) => { files(): Promise<Map<string, Blob>> } }).Archive;
        for (const [path, file] of await new Archive(archive).files()) {
          const segments = path.split("/");
          if (segments.some((part) => !part || part === "." || part === ".." || /[\\:\0]/.test(part))) {
            throw new FactoryError("EPOCH_CORRUPT", "Registry 归档包含无效路径", { commit });
          }
          const destination = join(stage, ...segments);
          await mkdir(dirname(destination), { recursive: true });
          await Bun.write(destination, file);
        }
      } finally { clearTimeout(timer); }
      return await this.captureTree(stage, commit, authority);
    } finally { await rm(stage, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }); }
  }

  private async captureTree(registry: string, commit?: string, authority?: ReturnType<typeof readConfiguredConstitutionAuthority>): Promise<Snapshot> {
    const original = await readRegistryTree(registry);
    const tree = applyConstitutionAuthority(original, authority);
    const parsed = loadRegistryTree(tree);
    const snapshot = commit && !authority ? new Snapshot(parsed.root, commit, parsed.docs, parsed.result) : parsed;
    const frozen = freezeRegistrySnapshot(snapshot, tree.digest);
    const files = Object.entries(tree.entries);
    if (!(await this.find(snapshot.epoch)) || !await this.db.query("SELECT epoch FROM async_registry_files WHERE epoch=?").get(snapshot.epoch)) {
      for (const [path, expected] of files) {
        const actual = original.entries[path] === expected ? await this.blob.putFile(join(registry, ...path.split("/")))
          : await this.blob.put(new TextEncoder().encode(tree.sources[path]), expected);
        if (actual !== expected) throw new FactoryError("EPOCH_MISMATCH", "Registry 文件在冻结期间发生变化", { path });
      }
    }
    await this.db.transaction(async (db) => {
      await db.query(insertIgnore(db.dialect ?? "sqlite", "registry_snapshots", ["epoch", "tree_digest", "payload", "payload_digest"], ["epoch"]))
        .run(snapshot.epoch, frozen.tree_digest, frozen.payload, frozen.payload_digest);
      const stored = await db.query<FrozenRegistryRow>("SELECT tree_digest,payload,payload_digest FROM registry_snapshots WHERE epoch=?").get(snapshot.epoch);
      if (!stored) throw new FactoryError("EPOCH_NOT_FOUND", "无法登记 Registry 快照", { epoch: snapshot.epoch });
      restoreRegistrySnapshot(snapshot.epoch, stored, tree.digest);
      if(commit&&authority)await db.query(insertIgnore(db.dialect??"sqlite","async_registry_sources",
        ["source_oid","epoch","tree_digest","payload_digest"],["source_oid","epoch"]))
        .run(commit,snapshot.epoch,stored.tree_digest,stored.payload_digest);
      await db.query(insertIgnore(db.dialect ?? "sqlite", "async_registry_files", ["epoch", "files"], ["epoch"]))
        .run(snapshot.epoch, canonicalJson(tree.entries));
    });
    return snapshot;
  }

  async withSnapshot<T>(epoch: string, work: (snapshot: Snapshot) => Promise<T>): Promise<T> {
    const row = await this.find(epoch);
    if (!row) throw new FactoryError("EPOCH_NOT_FOUND", "找不到已冻结的 Registry 快照", { epoch });
    const manifest = await this.db.query<{ files: string }>("SELECT files FROM async_registry_files WHERE epoch=?").get(epoch);
    if (!manifest) return work(restoreRegistrySnapshot(epoch, row));
    const files = JSON.parse(manifest.files) as Record<string, string>;
    if (digestBytes(canonicalBytes(files)) !== row.tree_digest) throw new FactoryError("EPOCH_CORRUPT", "Registry 文件清单摘要不匹配", { epoch });
    const stage = mkdtempSync(join(tmpdir(), "mao-registry-"));
    try {
      for (const [path, digest] of Object.entries(files)) {
        const segments = path.split("/");
        if (segments.some((part) => !part || part === "." || part === ".." || /[\\:\0]/.test(part))) throw new FactoryError("EPOCH_CORRUPT", "Registry 文件清单路径无效", { epoch });
        const destination = join(stage, ...segments);
        await mkdir(dirname(destination), { recursive: true });
        await this.blob.getFile(digest, destination);
      }
      return await work(restoreRegistrySnapshot(epoch, row, undefined, stage));
    } finally { await rm(stage, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 }); }
  }

  private find(epoch: string): Promise<FrozenRegistryRow | null> {
    return this.db.query<FrozenRegistryRow>("SELECT tree_digest,payload,payload_digest FROM registry_snapshots WHERE epoch=?").get(epoch);
  }
}
