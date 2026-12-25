import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, resolve } from "node:path";
import { foremanCredential } from "../src/foreman-credentials";
import { selectedContainerProvider } from "../runtime/selected";
import { createApp } from "../src/server";
import { createAsyncApp } from "../src/async-server";
import { defaultPlatformSettings, setActivePlatformSettingsOverride, validatePlatformSettingsPatch } from "../src/platform-settings";

test("fresh factories use local Bun and retain the selected provider across restarts on both stores", { timeout: 30_000 }, async () => {
  expect(defaultPlatformSettings({}).runtime.provider).toBe("local");
  expect(() => defaultPlatformSettings({ MAO_CONTAINER_RUNTIME: "podamn" })).toThrow("MAO_CONTAINER_RUNTIME");
  const path = "C:/Program Files (x86)/工具/codex.exe";
  expect(validatePlatformSettingsPatch({ acp: { overrides: { codex: { executable: path } } } }).acp?.overrides?.codex?.executable).toBe(path);
  for (const provider of ["local", "podman", "kiri"]) {
    expect(defaultPlatformSettings({ MAO_CONTAINER_RUNTIME: provider }).runtime.provider).toBe(provider);
  }
  for (const asynchronous of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "mao local smoke "));
    const db = join(root, "factory.db");
    const open = () => asynchronous
      ? createAsyncApp({ root, env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://" + db }, dispatchers: {} })
      : createApp({ storageRoot: root, dbPath: db, legacyPath: db, dispatchWork: false });
    let app = open();
    const call = (route: string, method = "GET", body?: object) => app.fetch(new Request("http://localhost" + route, {
      method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    }));
    const select = (provider: string) => call("/api/v1/platform/settings", "PATCH", { runtime: { provider, podmanExecutable: "mao-no-such-podman" } });
    const verifyLocal = async () => {
      expect(await (await call("/api/web/bootstrap")).json()).toMatchObject({ dependencies: { local: { state: "online" } } });
      expect((await call("/healthz")).status).toBe(200);
      expect((await call("/readyz")).status).toBe(200);
      expect(await (await call("/api/v1/runtime")).json()).toMatchObject({ provider: "local", health: { available: true, executable: process.execPath } });
      expect((await call("/api/v1/runtime/ensure-ready", "POST", {})).status).toBe(200);
      const boot = await (await call("/api/web/bootstrap")).json() as any;
      expect(boot.dependencies).toMatchObject({ local: { state: "online" }, podman: { state: "inactive" }, kiri: { state: "inactive" } });
      expect(boot.platform_settings.runtime.provider).toBe("local");
      expect(boot.harnesses.find((entry: any) => entry.id === "codex").execution_scope).toBe("local");
    };
    try {
      await verifyLocal();
      for (const role of ["operator", "foreman"]) {
        const response = await call("/api/web/harnesses/configure", "POST", { role, model: "default", runtime: "codex" });
        expect(response.status).toBe(200);
        expect((await response.json() as any).profile).toMatchObject({ execution_mode: "native_host", local_configured: true });
      }
      expect((await select("unknown")).status).toBe(400);
      expect((await select("podman")).status).toBe(200);
      expect((await call("/readyz")).status).toBe(503);
      const pinned = "fixture.invalid/agent@sha256:" + "a".repeat(64);
      expect((await call("/api/web/harnesses/configure", "POST", {
        role: "operator", model: "fixture", runtime: "codex", execution_mode: "trusted_container", image: pinned, harness_access: "full_container",
      })).status).toBe(200);
      await app.shutdown();
      app = open();
      expect(await (await call("/api/v1/runtime")).json()).toMatchObject({ provider: "podman", health: { available: false } });
      expect((await select("local")).status).toBe(200);
      await verifyLocal();
      await app.shutdown();
      app = open();
      await verifyLocal();
      const operator = async () => (await (await call("/api/web/bootstrap")).json() as any).harness_profiles.find((entry: any) => entry.role === "operator");
      expect(await operator()).toMatchObject({ execution_mode: "native_host", harness_access: "standard" });
      expect((await operator()).image).toBeFalsy();
      await (await app.store).markHarnessVerification("operator:codex", "requested");
      expect((await select("podman")).status).toBe(200);
      expect(await operator()).toMatchObject({ execution_mode: "trusted_container", image: pinned, harness_access: "full_container" });
      expect((await call("/api/v1/platform/settings", "PATCH", { acp: { scope: { codex: "local" } } })).status).toBe(200);
      expect(await operator()).toMatchObject({ execution_mode: "native_host", harness_access: "standard" });
    } finally {
      await app.shutdown();
      setActivePlatformSettingsOverride({});
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

test("local CLI login does not inject a separate deployment key", () => {
  const key = "MAO_FOREMAN_ANTHROPIC_API_KEY";
  const previous = process.env[key];
  try {
    process.env[key] = "deployment-test-key";
    const native = { runtime: "claude-code", role: "foreman", baseUrl: "", executionMode: "native_host" as const };
    expect(foremanCredential(native)).toBeUndefined();
    expect(foremanCredential({ ...native, secretRef: "vault://configured" }, () => "profile-test-key")?.value).toBe("profile-test-key");
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});

// The outer limit covers Windows process creation, the five-second exec
// deadline below, the independent cancellation probe and scratch cleanup.
test("a completed local command releases its process group before the sandbox can be reused", {timeout:15_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"mao-local-tree-"));
  const sandbox=await selectedContainerProvider("local").open({name:"one-shot",image:"bun",mounts:[]});
  const logs={stdout:join(root,"out"),stderr:join(root,"err"),timeoutMs:5000};
  try {
    const code=process.platform==="win32" ? `
      const child=Bun.spawn([process.execPath,"--no-env-file","-e","await Bun.sleep(8000)"],
        {windowsHide:true,stdin:"ignore",stdout:"ignore",stderr:"ignore"});
      console.log(child.pid);
      process.exit(0);
    ` : "process.exit(0)";
    const first=await sandbox.exec(["bun","-e",code],logs);
    expect(first.exitCode).toBe(0);
    const proof=sandbox.stopReceipt!()!;
    expect(proof).toMatchObject({exitCode:0,failed:false});
    if (process.platform==="win32") {
      expect(proof).toMatchObject({group:"windows-job",remaining:0});
      const pid=Number(await Bun.file(logs.stdout).text());
      expect(pid).toBeGreaterThan(0);
      expect(()=>process.kill(pid,0)).toThrow();
    }
    expect(await sandbox.exec(["bun","-e","process.exit(7)"],logs)).toMatchObject({exitCode:7,timedOut:false});
    expect(sandbox.stopReceipt!()!.generation).not.toBe(proof.generation);
  } finally {
    await sandbox.close();
    rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test("local execution isolates scratch paths, maps stdin and rejects traversal or use after close", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mao sandbox "));
  const host = selectedContainerProvider("local");
  const nested = join(root, "nested");
  mkdirSync(nested);
  const sandbox = await host.open({
    name: "local", image: "bun", workdir: "/workspace",
    mounts: [{ source: root, target: "/workspace", readonly: false }, { source: nested, target: "/workspace/inputs", readonly: true }],
    env: { PAYLOAD: "/workspace/inputs/test.json" },
  });
  const output = { stdout: join(root, "out"), stderr: join(root, "err"), timeoutMs: 5000 };
  const command = ["bun", "-e", "console.log(JSON.stringify([process.cwd(), process.env.HOME, process.env.PAYLOAD, await Bun.stdin.text(), process.env.MAO_UNRELATED_ENV]))"];
  try {
    await Bun.write(join(root, ".env"), "MAO_UNRELATED_ENV=do-not-inherit");
    const run = await sandbox.exec(command, { ...output, stdin: new TextEncoder().encode("输入样本") });
    expect(run).toMatchObject({ exitCode: 0, timedOut: false });
    const [cwd, home, path, value, inherited] = JSON.parse(await Bun.file(output.stdout).text());
    expect(normalize(cwd).toLowerCase()).toBe(normalize(realpathSync(resolve(root))).toLowerCase());
    expect(path).toBe(join(nested, "test.json"));
    expect(value).toBe("输入样本");
    expect(inherited).toBeNull();
    expect(existsSync(home)).toBe(true);
    await expect(sandbox.exec(["bun", "/workspace/../escape"], output)).rejects.toMatchObject({ code: "SANDBOX_SPEC_INVALID" });
    const slow = await sandbox.exec(["bun", "-e", "await Bun.sleep(30000)"], { ...output, timeoutMs: 50 });
    expect(slow).toMatchObject({ timedOut: true, exitCode: null });
    await sandbox.close();
    expect(existsSync(home)).toBe(false);
    await expect(sandbox.exec(command, output)).rejects.toMatchObject({ code: "SANDBOX_CLOSED" });
  } finally {
    await sandbox.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
