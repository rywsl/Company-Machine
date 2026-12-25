import "./test-windows";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { freemem, tmpdir } from "node:os";
import { strict as assert } from "node:assert";
import { resolveChrome } from "../backend/src/chrome-install";

const root = resolve(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "mao local acceptance "));
const bin = join(temp, "bin");
const bun = join(bin, process.platform === "win32" ? "bun.exe" : "bun");
const home = join(temp, "home");
const factory = join(temp, "factory");
const checkout = join(temp, "checkout");
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|windir|comspec|pathext|lang|lc_all|bun_config_registry|https?_proxy|no_proxy|ssl_cert_file)$/i.test(key))),
  HOME: home, USERPROFILE: home, XDG_CACHE_HOME: home,
  // Chrome on Windows must resolve the standard AppData folders even when
  // its private profile is supplied explicitly.
  APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
  TMP: temp, TEMP: temp, TMPDIR: temp, PATH: bin, BUN_INSTALL_CACHE_DIR: join(temp, "cache"),
  FACTORY_ROOT: factory, HOST: "127.0.0.1", PORT: "0",
};
async function run(...args: string[]) {
  const child = Bun.spawn([bun, ...args], { cwd: root, env, stdout: "inherit", stderr: "inherit" });
  assert.equal(await child.exited, 0, args.join(" "));
}

// Google's Linux launcher is a shell script. Expose only its core utilities
// to the browser smoke test, keeping the startup and business PATH unchanged.
function browserPath() {
  if (process.platform !== "linux") return bin;
  const helpers = join(temp, "chrome-tools");
  mkdirSync(helpers);
  for (const name of ["readlink", "dirname", "mkdir", "touch", "cat"]) {
    const executable = Bun.which(name, { path: "/usr/bin:/bin" });
    if (executable) symlinkSync(executable, join(helpers, name));
  }
  return [bin, helpers].join(delimiter);
}

async function checkIsolation(PATH: string) {
  const check = Bun.spawn([bun, "--no-env-file", "-e", `
    if (!process.versions.bun) throw Error("Bun required");
    for (const name of ["node","npm","npx","git","podman","docker","kiri","unzip","tar"]) {
      if (Bun.which(name)) throw Error(name + " visible in isolated PATH");
    }
  `], { cwd: root, env: { ...env, PATH }, stdout: "inherit", stderr: "inherit" });
  assert.equal(await check.exited, 0, "isolated Bun environment");
}

async function startup(asyncSql: boolean) {
  const child = Bun.spawn([bun, "--no-install", "tools/start.ts"], {
    cwd: checkout, env: { ...env, BUN_CONFIG_REGISTRY: "http://127.0.0.1:1",
      MAO_ASYNC_SQL: asyncSql ? "1" : "0", FACTORY_ROOT: factory + (asyncSql ? "-async" : "") },
    stdout: "pipe", stderr: "inherit", timeout: 180_000,
  });
  try {
    let log = "";
    const decoder = new TextDecoder();
    for await (const bytes of child.stdout) {
      log += decoder.decode(bytes, { stream: true });
      const url = /MAO (http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1];
      if (!url) continue;
      const get = async (path: string) => {
        const response = await fetch(new URL(path, url), { signal: AbortSignal.timeout(10_000) });
        assert.equal(response.status, 200, path);
        return response;
      };
      await get("/");
      await get("/healthz");
      await get("/readyz");
      const boot = await (await get("/api/web/bootstrap")).json() as any;
      const hosts = await (await get("/api/v1/hosts")).json() as {remote:boolean;items:{current:boolean;state:string}[]};
      assert.equal(hosts.remote, false);
      assert.equal(hosts.items.length, 1);
      assert(hosts.items[0].current && hosts.items[0].state === "ready", "built-in node unavailable");
      const node = await fetch(new URL("/api/node/v1/pair", url), {method:"POST",signal:AbortSignal.timeout(10_000)});
      assert.equal(node.status, 404, "local startup exposed a pairing endpoint");
      await node.body?.cancel();
      assert.equal(boot.platform_settings.runtime.provider, "local");
      assert.equal(boot.dependencies.local.state, "online");
      assert.equal(boot.dependencies.podman.state, "inactive");
      assert.equal(boot.dependencies.kiri.state, "inactive");
      assert.equal(boot.harnesses.find((item: any) => item.id === "codex").execution_scope, "local");
      assert(existsSync(join(env.FACTORY_ROOT + (asyncSql ? "-async" : ""), "factory.db")));
      assert(!existsSync(join(checkout, "node_modules")), "prebuilt startup installed dependencies");
      console.log(`Bun ${Bun.version} ${process.platform}/${process.arch} ${asyncSql ? "async" : "sync"} startup OK`);
      return;
    }
    throw new Error("Startup failed: " + log.slice(-1024));
  } finally {
    child.kill();
    await child.exited;
  }
}

try {
  for (const dir of [home, env.APPDATA, env.LOCALAPPDATA, bin, checkout]) mkdirSync(dir, { recursive: true });
  copyFileSync(process.execPath, bun);
  await checkIsolation(env.PATH);
  if (process.argv.includes("--install")) {
    for (const file of ["package.json", "bun.lock", "frontend/package.json", "frontend/dist", "backend/src", "backend/runtime", "skills", "prompts", "shared",
      "backend/mrl", "backend/tests/managed-browser.test.ts", "deploy/harness", "spec/mrl", "tools/start.ts",
      "tools/execution-node.ts", "tools/execution-update.ts"]) {
      const dest = join(checkout, file);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(root, file), dest, { recursive: true, filter: path => !/(?:^|[\\/])node_modules(?:[\\/]|$)/.test(path) });
    }
    await startup(false);
    await startup(true);
    const check = Bun.spawn([bun, "--no-install", "--no-env-file", "tools/execution-node.ts", "check", "https://manager.invalid"], {
      cwd: checkout, env: {...env, BUN_CONFIG_REGISTRY: "http://127.0.0.1:1", MAO_NODE_ROOT: join(temp,"node")},
      timeout: 30_000, stdout: "pipe", stderr: "inherit",
    });
    const output = await new Response(check.stdout).text();
    assert.equal(await check.exited, 0, "standalone worker cannot start from the same prebuilt release");
    assert.equal(JSON.parse(output).protocol, "mao.execution/1");
    assert(!existsSync(join(checkout,"node_modules")), "worker installed dependencies");
    console.log("Bun-only execution node startup OK");
  }
  if (process.argv.includes("--chrome")) {
    const { executable } = await resolveChrome({ chromeExecutable: process.env.MAO_TEST_CHROME }, {
      signal: AbortSignal.timeout(300_000), progress() {},
    });
    assert(existsSync(executable), "Chrome unavailable");
    const PATH = browserPath();
    await checkIsolation(PATH);
    const cwd = process.argv.includes("--install") ? checkout : root;
    const live = Bun.spawn([bun, "test", "--no-env-file", "./backend/tests/managed-browser.test.ts",
      "--test-name-pattern", "real local Chrome probes its version"], {
      cwd, env: { ...env, PATH, MAO_TEST_CHROME: executable }, stdout: "inherit", stderr: "inherit",
    });
    assert.equal(await live.exited, 0, "real Chrome smoke test");
    const driver = "rebrowser-puppeteer-core";
    const manifest = await Bun.file(join(cwd, "package.json")).json();
    const installed = await Bun.file(join(cwd, "node_modules", driver, "package.json")).json();
    assert.equal(installed.version, manifest.dependencies[driver], "real Chrome used the pinned browser driver");
  }
  if (process.platform === "darwin") {
    const { darwinMemorySnapshot } = await import("../backend/src/execution-worker");
    console.log("macOS worker memory (MiB)", { free: Math.floor(freemem()/1048576), estimated: await darwinMemorySnapshot() });
  }
  await run("test", "--no-env-file", "./backend/tests/local-runtime.test.ts", "./backend/tests/local-business-matrix.test.ts",
    "./backend/tests/execution-plane.test.ts", "./backend/tests/execution-capacity-backoff.test.ts", "./backend/tests/remote-harness.test.ts",
    "./backend/tests/backup.test.ts", "./backend/tests/async-kernel.test.ts", "./backend/tests/legacy-scheduler.test.ts",
    "./backend/tests/async-db.test.ts", "./backend/tests/bun-runtime.test.ts", "./backend/tests/deepseek-ptc.test.ts",
    "./backend/tests/legacy-sandbox.test.ts", "./backend/tests/machine-development.test.ts", "./backend/tests/authored-machine.test.ts",
    "./backend/tests/machine-web-runtime.test.ts", "./backend/tests/managed-browser.test.ts", "./backend/tests/harness.test.ts",
    "--test-name-pattern", [
      "fresh factories use local", "local CLI login", "local execution isolates", "local business runs", "Bun M1 local sandbox",
      "both stores run the published script and Machine", "execution plane runs the same Bun machine locally",
      "node memory checks", "portable Machine declines back off", "capacity backoff follows the connection generation",
      "Objective CLI waits for the restoring SQLite writer",
      "Registry recovery waits for the current host acceptance", "historical Registry restores require fresh acceptance",
      "Registry restore holds queue dispatch", "Registry cron skips through acceptance", "a new recovery hold between dispatches",
      "a delegated Foreman turn follows", "remote Operator dispatches scoped Machine tools",
      "an explicitly approved Machine hands sealed work", "a pure Machine changes hosts before start",
      "uses an isolated Bun entrypoint for DeepSeek checkpoint transfer", "Bun runtime",
      "local Bun Machine", "local Web Machines", "published local Bun revisions", "Bun-only Machine Git",
      "Chrome installs from a verified ZIP", "an existing Chrome installation", "host Chrome uses its reported version",
      "reuses a host ACP program", "keeps pinned ACP adapters",
      "runs host JavaScript Harness commands", "starts managed JavaScript ACP adapters",
      "runs portable ZCode CLI", "binds the DeepSeek Bun resolver", "DeepSeek PTC", "uses a private local Antigravity home",
      "confines native Operator permission", "inherits the current local ACP model", "starts the native Objective Worker MCP",
    ].join("|"));
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
