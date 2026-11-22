import { mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ManagedDatabase } from "../sqlite";
import type { StateDatabase } from "../state-database";
import { randomUuid, RandomIds, SystemClock, type Clock, type IdSource } from "./foundation";
import { Warehouse } from "./warehouse";
import type { BlobProvider } from "../providers";

export interface ContextOptions { provider?: unknown; database?: StateDatabase; blob?: BlobProvider; clock?: Clock; ids?: IdSource; }
export class Context {
  readonly root: string;
  readonly db: StateDatabase;
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly warehouse: Warehouse;
  readonly provider: unknown;
  private constructor(root: string, db: StateDatabase, options: ContextOptions, private readonly ownsDatabase: boolean) {
    this.root = root;
    this.db = db;
    this.clock = options.clock ?? new SystemClock();
    this.ids = options.ids ?? new RandomIds();
    this.provider = options.provider;
    this.warehouse = new Warehouse(root, db, this.clock, this.ids, options.blob);
  }
  static open(root: string, options: ContextOptions = {}): Context {
    const absolute = resolve(root);
    for (const directory of [absolute, join(absolute, "cas"), join(absolute, "jobs"), join(absolute, "tmp"), join(absolute, "tools", "factory", "bin")]) mkdirSync(directory, { recursive: true });
    const dbPath = join(absolute, "factory.db");
    if (options.database) {
      return new Context(absolute, options.database, { provider: options.provider, database: options.database, blob: options.blob, clock: options.clock ?? new SystemClock(), ids: options.ids ?? new RandomIds() }, false);
    }
    const db = new ManagedDatabase(dbPath, { create: true });
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    return new Context(absolute, db, { provider: options.provider, blob: options.blob, clock: options.clock ?? new SystemClock(), ids: options.ids ?? new RandomIds() }, true);
  }
  close(): void { if (this.ownsDatabase) this.db.close(); }
}
let clientBundle: Promise<string> | undefined;

export async function installFactoryctl(root: string): Promise<string> {
  clientBundle ??= Bun.build({ entrypoints: [join(import.meta.dir, "factoryctl.ts")], target: "bun" })
    .then(async ({ outputs }) => {
      const body = (await outputs[0].text()).replace(/^#![^\n]*\n/, "");
      return `#!/usr/bin/env bun\n${body}`;
    })
    .catch((error: unknown) => {
      clientBundle = undefined;
      throw error;
    });
  const data = await clientBundle;
  const target = join(root, "tools", "factory", "bin", "factoryctl");
  try {
    if (readFileSync(target, "utf8") === data) return target;
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
  }
  const directory = dirname(target);
  mkdirSync(directory, { recursive: true });
  const part = join(directory, `.factoryctl.${randomUuid()}.part`);
  writeFileSync(part, data, { encoding: "utf8", mode: 0o755, flag: "wx" });
  try {
    renameSync(part, target);
  } catch (error) {
    unlinkSync(part);
    throw error;
  }
  return target;
}
