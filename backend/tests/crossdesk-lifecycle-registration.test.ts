import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";

const root = () => mkdtempSync(join(tmpdir(), "mao-desktop-lifecycle-registration-"));

test("sync LocalDesktop fails closed when MAO_DESKTOP_MACHINE_ID is absent", async () => {
  const storageRoot = root();
  const old = process.env.MAO_DESKTOP_MACHINE_ID;
  delete process.env.MAO_DESKTOP_MACHINE_ID;
  const app = createApp({ storageRoot, dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const local = app.desktop.list().find(item => item.id === "local")!.desktop;
    await expect(local.enable()).rejects.toMatchObject({ code: "CROSSDESK_UNAVAILABLE" });
    expect(local.status()).toBe("failed");
  } finally {
    if (old === undefined) delete process.env.MAO_DESKTOP_MACHINE_ID;
    else process.env.MAO_DESKTOP_MACHINE_ID = old;
    await app.shutdown();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});

test("async LocalDesktop fails closed when MAO_DESKTOP_MACHINE_ID is absent", async () => {
  const storageRoot = root();
  const old = process.env.MAO_DESKTOP_MACHINE_ID;
  delete process.env.MAO_DESKTOP_MACHINE_ID;
  const app = createAsyncApp({ root: storageRoot, env: { MAO_STORAGE_MODE: "local", FACTORY_ROOT: storageRoot, MAO_SQLITE_DSN: "sqlite://:memory:" } });
  try {
    const local = app.desktop.list().find(item => item.id === "local")!.desktop;
    await expect(local.enable()).rejects.toMatchObject({ code: "CROSSDESK_UNAVAILABLE" });
    expect(local.status()).toBe("failed");
  } finally {
    if (old === undefined) delete process.env.MAO_DESKTOP_MACHINE_ID;
    else process.env.MAO_DESKTOP_MACHINE_ID = old;
    await app.shutdown();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});
