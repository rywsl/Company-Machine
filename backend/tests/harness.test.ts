import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseTransport, compileOperatorSandboxGrant, decodeOfficialLine, foremanContainerNetwork, harnessCredentialVariable, harnessEndpointEnv, harnessFailureReason, harnessProcessCommand, harnessPrompt, officialAcpExecutable, officialCliInvocation, officialHarness, officialHarnesses, OfficialCliTransport, perceptionContextTailMarker, spawnOfficialProcess, supportsContainerMounts, windowsClaudeExecutable } from "../src/harness";
import { openDshPerception } from "../src/dsh-perception";
import { harnessEgressPlan } from "../src/harness-sandbox";
import { AcpTransport, decodeAcpLine, defaultAcpSpawn } from "../src/acp";
import { hostHarness, localHarnessCommand, managedWindowsExecutable, windowsProcessPath } from "../src/harness-local";
import { adapterOnlyRelease, managedAcpCommand, releaseDirectory } from "../src/harness-adapters";
import { zcodeCliPrefix } from "../src/zcode-harness";
import { openObjectiveWorkerMcp, objectiveWorkerMcpBridge } from "../src/objective-worker-mcp";
import { operatorAcpPermission } from "../src/operator-acp-permission";
import { harnessEventOfficialFailure, harnessEventTerminal, harnessFailurePayload } from "../src/harness";
import type { HarnessEvent, HarnessSession, HarnessSessionRequest } from "../src/harness";
import { writePlatformContract } from "../src/platform-contract";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";
import { selectedContainerClient, selectedContainerProvider } from "../runtime/selected";
import { installArchiveFiles } from "../../deploy/harness/native-release";

const acpRequest = { task: "构建项目", contract: "你是厂长", model: "kimi", cwd: "/workspace" };
const acpDefinition = officialHarness("kimi-code")!;
const encoder = new TextEncoder();

test("reuses a host ACP program and the selected CLI without installing packages or passing unrelated credentials", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao native acp "));
  const previous = process.env.FACTORY_ROOT;
  const marker = process.env.MAO_HARNESS_UNRELATED_SECRET;
  try {
    process.env.FACTORY_ROOT = root;
    process.env.MAO_HARNESS_UNRELATED_SECRET = "do-not-forward";
    for (const runtime of ["codex", "claude-code"] as const) {
      const key = runtime === "codex" ? "CODEX_PATH" : "CLAUDE_CODE_EXECUTABLE";
      const inspect = "console.log(JSON.stringify({cli:process.env." + key + ",other:process.env.MAO_HARNESS_UNRELATED_SECRET}))";
      setActivePlatformSettingsOverride({ runtime: { provider: "local" }, acp: {
        enabled: { [runtime]: true }, overrides: { [runtime]: { executable: process.execPath, acpExecutable: process.execPath, acpArgs: ["-e", inspect] } },
      } });
      const definition = officialHarness(runtime)!;
      expect(hostHarness(definition).bindings[key]).toBe(process.execPath);
      expect(officialAcpExecutable(definition, "container")).toEqual([definition.acpExecutable]);
      const child = await defaultAcpSpawn(officialAcpExecutable(definition), {
        cwd: root, env: {}, stdout: "pipe", stdin: "pipe", runtimeId: runtime,
      });
      try {
        expect(JSON.parse(await new Response(child.stdout).text())).toEqual({ cli: process.execPath });
      } finally { await child.kill(); }
      expect(existsSync(join(root, "harness"))).toBe(false);
      setActivePlatformSettingsOverride({ acp: { enabled: { [runtime]: false } } });
      await expect(defaultAcpSpawn(officialAcpExecutable(definition), {
        cwd: root, env: {}, stdout: "pipe", stdin: "pipe", runtimeId: runtime,
      })).rejects.toThrow("尚未启用");
      expect(existsSync(join(root, "harness"))).toBe(false);
    }
  } finally {
    setActivePlatformSettingsOverride({});
    if (previous === undefined) delete process.env.FACTORY_ROOT; else process.env.FACTORY_ROOT = previous;
    if (marker === undefined) delete process.env.MAO_HARNESS_UNRELATED_SECRET; else process.env.MAO_HARNESS_UNRELATED_SECRET = marker;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("resolves npm shims in paths with spaces and prefers the installed Claude native executable", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao npm shims "));
  try {
    for (const prefix of [root, join(root, "project", "node_modules", ".bin")]) {
      const pkg = join(prefix, prefix === root ? "node_modules" : "..", "@anthropic-ai", "claude-code");
      mkdirSync(prefix, { recursive: true });
      mkdirSync(join(pkg, "bin"), { recursive: true });
      const cli = join(prefix, "claude.cmd");
      const script = join(pkg, "cli.js");
      const native = join(pkg, "bin", "claude.exe");
      writeFileSync(cli, "fixture", { mode: 0o755 });
      writeFileSync(script, "fixture");
      setActivePlatformSettingsOverride({ acp: { overrides: { "claude-code": { executable: cli, acpExecutable: process.execPath } } } });
      const selected = () => hostHarness(officialHarness("claude-code")!);
      expect(selected().adapter).toBe(process.execPath);
      expect(selected().bindings.CLAUDE_CODE_EXECUTABLE).toBe(script);
      writeFileSync(native, "fixture");
      expect(selected().bindings.CLAUDE_CODE_EXECUTABLE).toBe(native);
    }
  } finally {
    setActivePlatformSettingsOverride({});
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("keeps pinned ACP adapters without downloading a second host CLI", () => {
  for (const [runtime, adapter, omitted] of [
    ["codex", "@agentclientprotocol/codex-acp", "@openai/codex"],
    ["claude-code", "@agentclientprotocol/claude-agent-acp", "@anthropic-ai/claude-agent-sdk-"],
    ["pi", "@openma/pi-acp", "@earendil-works/pi-coding-agent"],
  ]) {
    const source = readFileSync(join(releaseDirectory, runtime, "bun.lock"), "utf8");
    const { lock, manifest } = adapterOnlyRelease(runtime, source);
    expect(source).toContain(omitted);
    expect(JSON.stringify(lock)).not.toContain(omitted);
    expect(Object.keys(manifest.dependencies ?? {})).toEqual([adapter]);
    expect(lock.packages[adapter][3]).toMatch(/^sha512-/);
    expect(source).toContain(lock.packages[adapter][3]);
    expect(Object.keys(lock.packages).filter(name => /(?:^|\/)node(?:-(?:bin-)?(?:win|linux|darwin)-(?:x64|arm64))?$/.test(name))).toEqual([]);
  }
});

test("runs host JavaScript Harness commands and npm shims with Bun without loading workspace secrets", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao host js "));
  try {
    const args = ["--prompt", "line 1\nline 2 & \"quotes\""];
    const inspect = '#!/usr/bin/env node\nconsole.log(JSON.stringify([process.versions.bun,process.argv.slice(2),Bun.which("node"),process.env.MAO_TEST_WORKSPACE]))';
    writeFileSync(join(root, ".env"), "MAO_TEST_WORKSPACE=secret");
    writeFileSync(join(root, "bunfig.toml"), 'preload=["./inject.js"]');
    writeFileSync(join(root, "inject.js"), 'throw new Error("unexpected workspace preload")');
    const pkg = join(root, "node_modules", "fixture");
    mkdirSync(pkg, { recursive: true });
    const entry = join(pkg, "adapter.mjs");
    writeFileSync(entry, inspect);
    const npm = join(root, "fixture.cmd");
    writeFileSync(npm, '@echo off\r\nSET "_prog=node"\r\n"%_prog%" "%dp0%/node_modules/fixture/adapter.mjs" %*\r\n', { mode: 0o755 });
    const pi = join(root, "pi.cmd");
    writeFileSync(pi, '@echo off\r\nSET "node=node"\r\n"%node%" "%~dp0pi-launcher.js" %*\r\n', { mode: 0o755 });
    writeFileSync(join(root, "pi-launcher.js"), inspect);
    const commands = [entry, npm, pi];
    if (process.platform !== "win32") {
      const command = join(root, "agent-with-shebang");
      writeFileSync(command, inspect, { mode: 0o755 });
      commands.push(command);
    }
    for (const executable of commands) {
      const processHandle = await spawnOfficialProcess([executable, ...args], { cwd: root, env: { PATH: root }, stdout: "pipe" });
      try {
        expect(await processHandle.exited).toBe(0);
        expect(JSON.parse(await new Response(processHandle.stdout).text())).toEqual([Bun.version, args, null, null]);
      } finally { await processHandle.kill(); }
    }
    const wrapper = join(root, "custom.cmd");
    writeFileSync(wrapper, '@echo off\r\n"%CUSTOM%" "%dp0%/node_modules/fixture/adapter.mjs" %*\r\n', { mode: 0o755 });
    expect(await localHarnessCommand([wrapper, ...args], {})).toEqual([wrapper, ...args]);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("starts managed JavaScript ACP adapters under Bun without a Node executable", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao managed acp "));
  try {
    const pkg = join(root, "node_modules", "fixture");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { fixture: "1" } }));
    const bin = Object.fromEntries(officialHarnesses().map(definition => [definition.acpExecutable ?? definition.executable, "adapter.mjs"]));
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ bin }));
    const entry = join(pkg, "adapter.mjs");
    writeFileSync(join(root, ".env"), "MAO_TEST_WORKSPACE=secret");
    writeFileSync(join(root, "bunfig.toml"), 'preload=["./inject.js"]');
    writeFileSync(join(root, "inject.js"), 'throw new Error("unexpected workspace preload")');
    writeFileSync(join(pkg, "child.js"), 'console.log(JSON.stringify([process.versions.bun, process.argv.slice(2), Bun.which("node"), process.env.MAO_TEST_WORKSPACE]))');
    writeFileSync(entry, `#!/usr/bin/env node
      import {spawnSync} from "node:child_process";
      const child = spawnSync(process.execPath, [import.meta.dir + "/child.js", ...process.argv.slice(2)], { stdio: "inherit", windowsHide: true });
      process.exitCode = child.status;`);
    for (const definition of officialHarnesses()) {
      const launch = managedAcpCommand(root, definition, {});
      if (definition.id === "antigravity-cli") {
        expect(launch).toEqual([join(root, process.platform === "win32" ? "agy.exe" : "agy")]);
      } else {
        expect(launch[0]).toBe(process.execPath);
        expect(launch.at(-1)).toBe(entry);
      }
    }
    const env = { PATH: root };
    const command = managedAcpCommand(root, officialHarness("codex")!, env);
    const child = await spawnOfficialProcess(["codex-acp", "cli"], { localLaunch: command, cwd: root, env, stdout: "pipe" });
    try {
      expect(await child.exited).toBe(0);
      expect(JSON.parse(await new Response(child.stdout).text())).toEqual([Bun.version, ["cli"], null, null]);
    } finally { await child.kill(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("runs portable ZCode CLI and ACP probes through the Bun compatibility preload", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao zcode ACP "));
  const previous = process.env.MAO_ZCODE_CLI_ENTRY;
  try {
    const entry = join(root, "zcode.cjs");
    const adapter = join(root, "probe.mjs");
    writeFileSync(entry, 'new (require("node:sqlite").DatabaseSync)(":memory:"); console.log(JSON.stringify([process.versions.bun,require("node:sea").isSea()]));');
    writeFileSync(adapter, 'const r=Bun.spawnSync([process.env.ZCODE_NODE,process.env.ZCODE_BIN]); process.stdout.write(r.stdout); process.exitCode=r.exitCode');
    process.env.MAO_ZCODE_CLI_ENTRY = entry;
    const cli = Bun.spawnSync(zcodeCliPrefix()!, { cwd: root, env: { PATH: root } });
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(new TextDecoder().decode(cli.stdout))).toEqual([Bun.version, false]);
    setActivePlatformSettingsOverride({ acp: { enabled: { zcode: true }, overrides: { zcode: { acpExecutable: adapter } } } });
    const child = await defaultAcpSpawn([adapter], { cwd: root, env: {}, stdout: "pipe", stdin: "pipe", runtimeId: "zcode" });
    try {
      expect(JSON.parse(await new Response(child.stdout).text())).toEqual([Bun.version, false]);
    } finally { await child.kill(); }
  } finally {
    setActivePlatformSettingsOverride({});
    if (previous === undefined) delete process.env.MAO_ZCODE_CLI_ENTRY; else process.env.MAO_ZCODE_CLI_ENTRY = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("binds the DeepSeek Bun resolver to the selected runtime and rejects unknown PTC launch protocols", { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao dsh ACP "));
  try {
    const pkg = join(root, "node_modules", "@openma", "deepseek-harness-acp");
    const entry = join(pkg, "dist", "bin.js");
    const cache = join(root, "cache");
    const runtime = join(cache, "1.2.3-" + "a".repeat(12));
    const modules = join(runtime, "node_modules");
    const dsh = join(modules, "@deepseek-ai/dsh/package.json");
    const ptc = join(modules, "@deepseek-ai/dsh-ptc-runtime-node/lib/index.js");
    const files = new Map([
      [join(pkg, "vendor", "runtime.json"), JSON.stringify({ dsh: "1.2.3", sha256: "a".repeat(64) })],
      [dsh, JSON.stringify({ name: "@deepseek-ai/dsh" })],
      [ptc, 'throw new Error("unrecognized provider was executed");'],
      [entry, `import {registerHooks} from "node:module";
        import {pathToFileURL} from "node:url";
        const expected = process.env.EXPECTED_DSH;
        registerHooks({ resolve() { return { url: pathToFileURL(expected).href }; } });
        try { await import("@deepseek-ai/dsh-ptc-runtime-node/lib/index.js"); }
        catch (error) { console.log(error.message); }`],
    ]);
    for (const [path, content] of files) await Bun.write(path, content);
    const env: Record<string, string> = { PATH: root, DSH_ACP_CACHE_DIR: cache, EXPECTED_DSH: dsh };
    const command = await localHarnessCommand([entry], env);
    expect(env.NODE_PATH).toBe(modules);
    const child = Bun.spawnSync(command, { cwd: root, env });
    expect(child.exitCode).toBe(0);
    expect(new TextDecoder().decode(child.stdout)).toContain("DeepSeek PTC 启动协议不兼容");
    const mismatch = Bun.spawnSync(command, { cwd: root, env: { ...env, EXPECTED_DSH: entry } });
    expect(mismatch.exitCode).not.toBe(0);
    expect(new TextDecoder().decode(mismatch.stderr)).toContain("DeepSeek Harness 运行包路径不匹配");
    const custom: Record<string, string> = { DSH_PATH: "unused" };
    await localHarnessCommand([entry, "--dsh-path", runtime], custom);
    expect(custom.NODE_PATH).toBe(modules);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("uses a private local Antigravity home without requiring a container mount", { timeout: 15_000 }, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao native agy "));
  try {
    const inspect = `const home = process.env.HOME;
      const config = await Bun.file(home + "/.gemini/antigravity-cli/settings.json").json();
      console.log(JSON.stringify({ home, config, same: home === process.env.USERPROFILE }));`;
    const child = await spawnOfficialProcess(["agy", "acp"], {
      cwd: root, env: { GOOGLE_GEMINI_BASE_URL: "https://provider.example", GEMINI_API_KEY: "test-key" },
      localLaunch: [process.execPath, "--no-env-file", "-e", inspect], stdout: "pipe",
    });
    try {
      const result = JSON.parse(await new Response(child.stdout).text());
      expect(result.home).not.toBe(process.env.HOME);
      expect(result.same).toBe(true);
      expect(result.config).toEqual({ modelProvider: "gemini" });
      expect(child.stderrRedactions).toContain("test-key");
      expect(await child.exited).toBe(0);
      expect(existsSync(result.home)).toBe(false);
    } finally { await child.kill(); }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("uses extended Windows paths for long managed executable names", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao long path "));
  try {
    const release = join(root, "harness releases", "codex", "a".repeat(90), "b".repeat(90));
    const cpu = process.arch === "arm64" ? "aarch64" : "x86_64";
    const modules = join(release, "node_modules");
    const wrapper = join(modules, "@openai", "codex", "bin");
    const codex = join(modules, "@openai", "codex-win32-" + process.arch, "vendor", cpu + "-pc-windows-msvc", "bin");
    const claude = join(modules, "@anthropic-ai", "claude-agent-sdk-win32-" + process.arch);
    const binaries = { codex: join(codex, "codex.exe"), "claude-code": join(claude, "claude.exe") };
    for (const dir of [wrapper, codex, claude]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(wrapper, "codex.js"), "");
    for (const [runtime, path] of Object.entries(binaries)) {
      writeFileSync(path, "");
      const expected = process.platform === "win32" && path.length >= 260 ? "\\\\?\\" + path : undefined;
      expect(managedWindowsExecutable(release, runtime)).toBe(expected);
      expect(windowsProcessPath(expected ?? path)).toBe(expected ?? path);
    }
    expect(binaries.codex.length).toBeGreaterThanOrEqual(260);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("confines native Operator permission to a single mailbox call and assigned files", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-native-grants-"));
  try {
    const platform = writePlatformContract(join(root, "platform"), "operator");
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const permission = operatorAcpPermission({ ...acpRequest, operatorPermissionActive: () => true, operatorMailbox: root,
      machineWorkspace: workspace, platformContractRoot: platform });
    const ask = async (id: string, kind: string, rawInput: object) => (await permission({
      sessionId: "s", toolCall: { toolCallId: id, kind, rawInput },
      options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
    }, "s")).optionId;
    const call = { command: ["bun", join(platform, "machine.mjs"), "machine.call", '{"machineId":"test"}'] };
    expect(await ask("1", "execute", call)).toBe("yes");
    expect(await ask("1", "execute", call)).toBe("no");
    expect(await ask("2", "execute", { command: ["bun", "unknown.mjs", "machine.call"] })).toBe("no");
    expect(await ask("3", "read", { path: join(platform, "machine.mjs") })).toBe("yes");
    expect(await ask("4", "edit", { path: join(platform, "machine.mjs") })).toBe("no");
    expect(await ask("5", "edit", { path: join(workspace, "code.ts") })).toBe("yes");
    expect(await ask("6", "edit", { path: join(root, "other.ts") })).toBe("no");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("extracts the selected Harness file from an XZ release or Windows ZIP regardless of the URL suffix", { timeout: 30_000 }, async () => {
  const xz = "/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj4Cf/AJJdADecCtoz3oJoblcRyq9vx22Yrm7IEWCtwD8kZesg/7t7yhyzEsFGcVfB030YyccZJP7Mrvzwe705bWlzfkfqi3GSfc4Ygthqz1UhQMlWK0CISZZmRjGsY/3XaQe2O3xnrimYCdKNolP7XyDGjX/G9M88bf+1A/0FJgdqi74CYCus2gISU6X/F7hqS0CrGegArWEAAAAABy9QxKudXUYAAa4BgFAAAHgVxlyxxGf7AgAAAAAEWVo=";
  const zip = "UEsDBBQAAAAIAEYAhl1wnSErBwAAAAUAAAAUAAAAZGlzdC9hbnRpZ3Jhdml0eS5leGVLzSspqgQAUEsDBBQAAAAIAEYAhl0o6kUnBwAAAAUAAAANAAAAdW50b3VjaGVkLnR4dEtJTc6vBABQSwECFAAUAAAACABGAIZdcJ0hKwcAAAAFAAAAFAAAAAAAAAAAAAAAgAEAAAAAZGlzdC9hbnRpZ3Jhdml0eS5leGVQSwECFAAUAAAACABGAIZdKOpFJwcAAAAFAAAADQAAAAAAAAAAAAAAgAE5AAAAdW50b3VjaGVkLnR4dFBLBQYAAAAAAgACAH0AAABrAAAAAAA=";
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-native-archive-"));
  try {
    const variants: [string, string, string][] = [[xz, "opt/ZCode/resources/glm/zcode.cjs", "glm/zcode.cjs"]];
    if (process.platform === "win32") variants.push([zip, "dist/antigravity.exe", "agy.exe"]);
    for (const [archive, member, target] of variants) {
      const installed = await installArchiveFiles(Buffer.from(archive, "base64"), root, (name) => name === member ? target : undefined);
      expect([...installed]).toEqual([target]);
      expect(await Bun.file(join(root, target)).text()).toBe("entry");
      expect(existsSync(join(root, "untouched.txt"))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Foreman platform contract prioritizes declared business operations over environment discovery", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-platform-contract-"));
  try {
    writePlatformContract(root, "foreman", "zh-CN");
    const chinese = await Bun.file(join(root, "AGENTS.md")).text();
    expect(chinese).toContain("你是本工厂的最高运营管理员");
    expect(chinese).toContain("继续跟进故障");
    expect(chinese).toContain("优先使用挂载的平台邮箱或已声明的业务 API");
    expect(chinese).toContain("避免大范围环境探测");
    expect(chinese).toContain("只读下一次业务操作所需的契约主题");
    writePlatformContract(root, "foreman", "en-US");
    const instructions = await Bun.file(join(root, "AGENTS.md")).text();
    expect(instructions).toContain("highest operational administrator");
    expect(instructions).toContain("use the mounted platform mailbox or declared business API first");
    expect(instructions).toContain("Do not run broad environment discovery");
    expect(instructions).toContain("Read only the contract topic needed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("preserves every stable Harness prefix byte and appends dynamic perception context at the prompt tail", () => {
  const prompt = harnessPrompt("MAO contract", "user task", "en-US");
  expect(prompt).toMatch(/^Keep the official Harness default system prompt, native tool instructions, and session capabilities active\./);
  expect(prompt).toContain("MAO contract");
  expect(prompt.endsWith("user task")).toBe(true);
  const tail = JSON.stringify({ events: [{ sequence: 3, eventId: "wake-3", type: "FAILED" }] });
  const injected = harnessPrompt("MAO contract", "user task", "en-US", undefined, tail);
  expect(injected.slice(0, injected.indexOf(`[${perceptionContextTailMarker}]`))).toBe(`${prompt}\n\n`);
  expect(injected.endsWith(`${tail}\n[/${perceptionContextTailMarker}]`)).toBe(true);
  expect(injected.lastIndexOf(tail)).toBeGreaterThan(injected.indexOf("user task"));
});

test("Harness endpoints reject credential-bearing query strings", () => {
  expect(() => harnessEndpointEnv(officialHarness("claude-code")!, "https://provider.example/v1?api_key=secret")).toThrow();
  expect(() => harnessEndpointEnv(officialHarness("codex")!, "https://provider.example/v1?token=secret")).toThrow();
  expect(() => harnessEndpointEnv(officialHarness("kimi-code")!, "https://provider.example/acp?credential=secret")).toThrow();
  expect(harnessEndpointEnv(officialHarness("claude-code")!, "https://provider.example/v1?tenant=mao")).toEqual({ ANTHROPIC_BASE_URL: "https://provider.example/v1?tenant=mao" });
  expect(harnessEndpointEnv(officialHarness("qwen-code")!, "https://provider.example/v1")).toEqual({ OPENAI_BASE_URL: "https://provider.example/v1" });
  expect(harnessEndpointEnv(officialHarness("codex")!, "https://openai.createsis.cn")).toEqual({ OPENAI_BASE_URL: "https://openai.createsis.cn/v1" });
  expect(harnessEndpointEnv(officialHarness("kimi-code")!, "https://provider.example/coding/v1")).toEqual({
    KIMI_CODE_BASE_URL: "https://provider.example/coding/v1",
    KIMI_BASE_URL: "https://provider.example/coding/v1",
  });
  expect(harnessEndpointEnv(officialHarness("kimi-code")!, "https://global.createsis.cn")).toEqual({
    KIMI_CODE_BASE_URL: "https://global.createsis.cn/v1",
    KIMI_BASE_URL: "https://global.createsis.cn/v1",
  });
  expect(harnessEndpointEnv(officialHarness("deepseek-harness")!, "https://api.deepseek.com/v1")).toEqual({
    DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1",
  });
  expect(harnessEndpointEnv(officialHarness("antigravity-cli")!, "https://gemini.example/v1")).toEqual({
    GOOGLE_GEMINI_BASE_URL: "https://gemini.example/v1",
  });
});

test("cancels a pending official CLI event read when the owned stream stays open", async () => {
  let cancellations = 0;
  let terminations = 0;
  const transport = new OfficialCliTransport(officialHarness("claude-code")!, () => ({
    stdout: new ReadableStream({ cancel() { cancellations++; } }),
    kill() { terminations++; },
  }));
  const session = await transport.start(acpRequest);
  const events = session.events()[Symbol.asyncIterator]();
  const pending = events.next();
  await Promise.all([session.close(), session.close()]);
  expect(await pending).toMatchObject({ done: true });
  expect(cancellations).toBe(1);
  expect(terminations).toBe(1);
});

test("retains bounded redacted stderr on an official CLI failure", async () => {
  const transport = new OfficialCliTransport(officialHarness("claude-code")!, () => ({
    stdout: new ReadableStream({ start(controller) { controller.close(); } }),
    stderr: new ReadableStream({ start(controller) {
      controller.enqueue(encoder.encode("api_key=private-value\nprovider failed\n"));
      controller.close();
    } }),
    stderrRedactions: ["private-value"],
    exited: Promise.resolve(1),
    kill() {},
  }));
  const session = await transport.start(acpRequest);
  const events = [];
  for await (const event of session.events()) events.push(event);
  expect(events).toEqual([{
    type: "session.failed",
    metadata: { source: "process", exitCode: 1, stderr: "api_key=[REDACTED]\nprovider failed" },
  }]);
});

test("uses official CLI stderr when a failure event has no structured reason", () => {
  expect(harnessFailureReason({ type: "session.failed", metadata: { stderr: "Script not found codex" } })).toBe("Script not found codex");
  expect(harnessFailureReason({ type: "session.failed", metadata: { stderr: "  " } })).toBe("official-harness-session-failed");
});

test("retains only the final session-matched Claude CLI cost report after reading stdout", async () => {
  const sessionId = "claude-session";
  const initial = { type: "system", subtype: "init", session_id: sessionId };
  const result = { type: "result", subtype: "success", session_id: sessionId, total_cost_usd: 0.0145637 };
  const run = async (records: unknown[], runtime: "claude-code" | "codex" = "claude-code", resumeId?: string) => {
    const transport = new OfficialCliTransport(officialHarness(runtime)!, () => ({
      stdout: new Response(records.map((record) => JSON.stringify(record)).join("\n")).body!,
      exited: Promise.resolve(0),
      kill() {},
    }));
    const session = await transport.start({ ...acpRequest, resumeId });
    expect(session.reportedCost).toBeUndefined();
    await collectPrompt(session);
    return session.reportedCost;
  };
  expect(await run([initial, { ...result, total_cost_usd: 0.02 }, result])).toEqual({
    source: "claude-cli-result", sessionId, amountMicrousd: 14564,
  });
  expect(await run([initial, { ...result, total_cost_usd: 0, is_error: true }])).toMatchObject({ amountMicrousd: 0 });
  for (const invalid of [
    { ...result, total_cost_usd: undefined, usage: { total_cost_usd: 10 } },
    { ...result, total_cost_usd: -1 },
    { ...result, total_cost_usd: 1e20 },
    { ...result, total_cost_usd: "0.01" },
    { ...result, session_id: "unrelated-session" },
  ]) expect(await run([initial, result, invalid])).toBeUndefined();
  expect(await run([initial, result], "codex")).toBeUndefined();
  expect(await run([initial, result], "claude-code", "pinned-session")).toBeUndefined();
  expect(await run([initial, { type: "assistant", message: { content: [{ text: JSON.stringify(result) }] } }])).toBeUndefined();
});

test("finds the Windows native Claude executable in PATH or next to the official npm shim", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-claude-executable-"));
  try {
    const launcher = join(root, "claude.cmd");
    const nativeRoot = join(root, "node_modules", "@anthropic-ai", "claude-code", "bin");
    const executable = join(nativeRoot, "claude.exe");
    expect(windowsClaudeExecutable(null)).toBeUndefined();
    expect(windowsClaudeExecutable(launcher)).toBeUndefined();
    mkdirSync(nativeRoot, { recursive: true });
    writeFileSync(executable, "");
    expect(windowsClaudeExecutable(launcher)).toBe(executable);
    expect(windowsClaudeExecutable(executable)).toBe(executable);
    expect(windowsClaudeExecutable(join(root, "custom.cmd"))).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("terminates the owned Windows command wrapper and the native child holding its stdout", { timeout: 20_000 }, async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "mao-owned-harness-"));
  const script = join(root, "native.ts");
  const launcher = join(root, "runner.cmd");
  writeFileSync(script, 'console.log(process.pid); await Bun.sleep(30000);');
  writeFileSync(launcher, '@echo off\r\n"' + Bun.argv[0] + '" "' + script + '"\r\n');
  try {
    const child = await spawnOfficialProcess([launcher], { cwd: root, env: {}, stdout: "pipe" });
    const reader = child.stdout.getReader();
    try {
      const ready = await reader.read();
      const nativePid = Number(new TextDecoder().decode(ready.value).trim());
      expect(Number.isSafeInteger(nativePid) && nativePid > 0).toBe(true);
      expect(process.kill(nativePid, 0)).toBe(true);
      await child.kill();
      expect(await reader.read()).toMatchObject({ done: true });
      let nativeRunning = false;
      try { nativeRunning = process.kill(nativePid, 0); }
      catch (error) { if ((error as { code?: string }).code !== "ESRCH") throw error; }
      expect(nativeRunning).toBe(false);
    } finally {
      await child.kill();
      await reader.cancel();
      reader.releaseLock();
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("uses exact Harness profile and deployment hosts while refusing a named network bypass", () => {
  expect(harnessEgressPlan("https://Provider.Example/api", " AUTH.EXAMPLE.,provider.example").allow).toEqual([
    { tier: "providers", host: "auth.example", methods: ["*"] },
    { tier: "providers", host: "provider.example", methods: ["*"] },
  ]);
  expect(() => harnessEgressPlan("", "")).toThrow("MAO_HARNESS_EGRESS_HOSTS");
  expect(() => harnessEgressPlan("", "*.example.com")).toThrow("exact");
  expect(() => harnessEgressPlan("https://provider.example:8443", "")).toThrow("standard");
  expect(harnessEgressPlan("https://provider.example/api", "unrelated.example", "base-url")).toMatchObject({
    httpsOnly: true, allow: [{ tier: "providers", host: "provider.example", methods: ["*"] }],
  });
  expect(() => harnessEgressPlan("http://provider.example/api", "", "base-url")).toThrow("HTTPS");
  const image = "registry.example/harness@sha256:" + "a".repeat(64);
  expect(() => harnessProcessCommand(["codex"], {
    containerImage: image, network: "egress", env: { MAO_EGRESS_NETWORK: "bridge", HTTPS_PROXY: "http://legacy.example" },
  })).toThrow("verified isolated relay");
});

test("gives container Harness configuration a writable temporary home", () => {
  const image = "registry.example/harness@sha256:" + "a".repeat(64);
  const result = harnessProcessCommand(["claude"], {
    containerImage: image, network: "none", env: { HOME: "/configured", XDG_CONFIG_HOME: "/configured" },
  });
  expect(result.command).toContain("HOME=/tmp");
  expect(result.command).toContain("XDG_CONFIG_HOME=/tmp/.config");
  expect(result.command).toContain("--read-only");
  expect(result.env.HOME).not.toBe("/configured");
});

test("enables Node environment proxy for DeepSeek only on the managed egress path", () => {
  const image = "registry.example/harness@sha256:" + "a".repeat(64);
  const options = { containerImage: image, network: "egress" as const, env: { HTTPS_PROXY: "http://127.0.0.1:18080" } };
  const relay = { image, network: "container:managed-relay" };
  const result = harnessProcessCommand(["deepseek-harness"], options, relay);
  expect(result.env).toMatchObject({ NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: options.env.HTTPS_PROXY });
  expect(result.command).toContain("NODE_USE_ENV_PROXY");
  expect(result.command).toContain(relay.network);
  expect(harnessProcessCommand(["deepseek-harness"], { containerImage: image, network: "none", env: {} }).env.NODE_USE_ENV_PROXY).toBeUndefined();
  expect(harnessProcessCommand(["deepseek-harness"], { env: {} }).env.NODE_USE_ENV_PROXY).toBeUndefined();
  expect(harnessProcessCommand(["codex"], options, relay).env.NODE_USE_ENV_PROXY).toBeUndefined();
});

test("gives a trusted Foreman a root-only private workspace without host engine access", () => {
  const workspace = mkdtempSync(join(realpathSync(tmpdir()), "mao-foreman-workspace-"));
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mao-foreman-home-"));
  const image = "registry.example/foreman@sha256:" + "a".repeat(64);
  try {
    const result = harnessProcessCommand(["claude"], {
      containerImage: image, network: "none", env: {}, trustedForeman: true, foremanWorkspace: workspace, foremanHome: home,
    });
    expect(result.command).toContain("--user");
    expect(result.command).toContain("0:0");
    expect(result.command).toContain("--workdir");
    expect(result.command).toContain("/workspace");
    expect(result.command).toContain(`type=bind,source=${workspace},target=/workspace`);
    expect(result.command).toContain(`type=bind,source=${home},target=/root`);
    expect(result.command).not.toContain("--read-only");
    expect(result.command).not.toContain("--cap-drop");
    expect(result.command).not.toContain("--privileged");
    expect(result.command).toContain("--network");
    expect(result.command).not.toContain("host");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test("keeps trusted Foreman containers on a network that can reach their provider", () => {
  const image = "registry.example/foreman@sha256:" + "a".repeat(64);
  expect(foremanContainerNetwork(image, "none")).toBe("bridge");
  expect(foremanContainerNetwork(image, undefined)).toBe("bridge");
  expect(foremanContainerNetwork(undefined, "none")).toBe("none");
});

test("keeps CLI containers non-interactive while preserving ACP stdin", () => {
  const image = "registry.example/foreman@sha256:" + "a".repeat(64);
  const cli = harnessProcessCommand(["codex"], { containerImage: image, network: "bridge", trustedForeman: true, env: {} });
  expect(cli.command).not.toContain("-i");
  const acp = harnessProcessCommand(["codex-acp"], { containerImage: image, network: "bridge", stdin: "pipe", trustedForeman: true, env: {} });
  expect(acp.command).toContain("-i");
});

test("launches a verified container image ID with pulling disabled and Operator isolation intact", () => {
  const image = "registry.example/operator@sha256:" + "a".repeat(64);
  const imageId = "sha256:" + "b".repeat(64);
  const { command } = harnessProcessCommand(["codex-acp"], {
    containerImage: image, containerImageLaunch: imageId, network: "none", env: {}, stdin: "pipe",
  });
  expect(command.slice(-2)).toEqual([imageId, "codex-acp"]);
  expect(command).toContain("--pull=never");
  expect(command[command.indexOf("--network") + 1]).toBe("none");
  expect(command[command.indexOf("--cap-drop") + 1]).toBe("ALL");
  expect(command).toContain("--read-only");
});

test("uses the saved runtime client and connection for Harness startup and mount checks", () => {
  const image = "registry.example/harness@sha256:" + "a".repeat(64);
  const config = { MAO_CONTAINER_RUNTIME: process.env.MAO_CONTAINER_RUNTIME, CONTAINER_CONNECTION: process.env.CONTAINER_CONNECTION };
  const launch = () => harnessProcessCommand(["codex-acp"], { containerImage: image, network: "none", env: {} });
  try {
    process.env.MAO_CONTAINER_RUNTIME = "podman";
    const socket = "/run/mao-engine/docker.sock";
    setActivePlatformSettingsOverride({ runtime: { provider: "kiri", kiriMode: "linux-socket", kiriSocket: socket } });
    const client = selectedContainerClient();
    expect(client.kind).toBe("kiri");
    if (process.platform === "win32") expect(client.env.KIRI_SOCKET).toBe(socket);
    else expect(client.argv).toContain(`unix://${socket}`);
    expect(launch().command.slice(0, client.argv.length + 1)).toEqual([...client.argv, "run"]);
    expect(selectedContainerProvider().buildRunArgv({ name: "fixture", image, mounts: [] }).slice(0, client.argv.length + 1)).toEqual([...client.argv, "run"]);

    process.env.MAO_CONTAINER_RUNTIME = "kiri";
    process.env.CONTAINER_CONNECTION = "remote-fixture";
    setActivePlatformSettingsOverride({ runtime: { provider: "podman", podmanExecutable: "podman-configured-fixture" } });
    const { command, env } = launch();
    expect(command.slice(0, 2)).toEqual(["podman-configured-fixture", "run"]);
    expect(env.CONTAINER_CONNECTION).toBe("remote-fixture");
    expect(command).not.toContain("CONTAINER_CONNECTION");
    expect(supportsContainerMounts()).toBe(false);
  } finally {
    setActivePlatformSettingsOverride({});
    for (const [key, value] of Object.entries(config)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("compiles an approved Operator sandbox grant into container flags and a tool manifest", async () => {
  if (process.platform !== "linux") return;
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-operator-grant-"));
  const source = join(root, "source");
  const platform = join(root, "platform");
  mkdirSync(source);
  mkdirSync(platform);
  const image = "registry.example/operator@sha256:" + "a".repeat(64);
  try {
    const result = harnessProcessCommand(["claude"], {
      containerImage: image, network: "none", env: {}, platformContractRoot: platform,
      operatorSandboxGrant: {
        runAs: "root", linuxCapabilities: ["CAP_CHOWN"], sourceWrite: true, noNewPrivileges: false, readOnly: false,
        writableMounts: [{ sourceRef: "operator-cache", target: "/workspace/cache" }],
        mcpTools: ["browser"], services: ["render"],
      },
      operatorSandboxMounts: [{ source, target: "/workspace/cache", readonly: false }],
    });
    expect(result.command).toContain("--user");
    expect(result.command).toContain("0:0");
    expect(result.command).toContain("--cap-add");
    expect(result.command).toContain("CAP_CHOWN");
    expect(result.command).toContain(`type=bind,source=${source},target=/workspace/cache`);
    expect(result.command).not.toContain("--security-opt");
    expect(result.command).not.toContain("--read-only");
    expect(result.command).not.toContain("--privileged");
    expect(result.command).not.toContain("host");
    expect(Bun.file(join(platform, "tool-manifest.json"))).toBeTruthy();
    expect(JSON.parse(await Bun.file(join(platform, "tool-manifest.json")).text())).toEqual({ version: 1, mcp: ["browser"], services: ["render"] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("rejects unresolved or unsafe Operator sandbox mounts", () => {
  const image = "registry.example/operator@sha256:" + "a".repeat(64);
  expect(() => harnessProcessCommand(["claude"], {
    containerImage: image, network: "none", env: {},
    operatorSandboxGrant: { writableMounts: [{ sourceRef: "workspace", target: "/workspace/cache" }] },
  })).toThrow("unresolved");
  expect(() => compileOperatorSandboxGrant({
    runAs: "sandbox", writableMounts: [{ sourceRef: "workspace", target: "/workspace/cache" }],
  }, [{ source: "/tmp/docker.sock", target: "/workspace/cache", readonly: false }])).toThrow("socket");
});

test("authorizes bridge through the role or network grant while retaining Operator confinement", () => {
  const image = "registry.example/foreman@sha256:" + "a".repeat(64);
  const result = harnessProcessCommand(["claude"], {
    containerImage: image, network: "bridge", env: {}, trustedForeman: true,
  });
  expect(result.command).toContain("--network");
  expect(result.command).toContain("bridge");
  expect(() => harnessProcessCommand(["claude"], {
    containerImage: image, network: "bridge", env: {},
  })).toThrow("trusted Foreman");
  const baseline = { containerImage: image, network: "bridge" as const, allowOperatorBridge: true, env: {} };
  const operator = harnessProcessCommand(["claude"], baseline);
  expect(operator.command[operator.command.indexOf("--network") + 1]).toBe("bridge");
  expect(operator.command[operator.command.indexOf("--user") + 1]).toBe("10001:10001");
  expect(operator.command).toContain("--cap-drop");
  expect(operator.command).toContain("no-new-privileges");
  expect(operator.command).toContain("--read-only");
  expect(operator.command[operator.command.indexOf("--tmpfs") + 1]).toBe("/workspace:rw,exec,nosuid,nodev,mode=1777");
  expect(result.command).not.toContain("--tmpfs");
  const restricted = harnessProcessCommand(["claude"], { ...baseline, operatorSandboxGrant: { network: "none" } });
  expect(restricted.command[restricted.command.indexOf("--network") + 1]).toBe("none");
  const granted = harnessProcessCommand(["claude"], {
    containerImage: image, network: "none", env: {}, operatorSandboxGrant: { network: "bridge" },
  });
  expect(granted.command[granted.command.indexOf("--network") + 1]).toBe("bridge");
});

test("passes a native Foreman mailbox through its local environment", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-native-foreman-mailbox-"));
  const platform = mkdtempSync(join(realpathSync(tmpdir()), "mao-native-foreman-platform-"));
  try {
    const result = harnessProcessCommand(["codex"], { env: {}, foremanMailbox: root, platformContractRoot: platform });
    expect(result.env.MAO_FOREMAN_MAILBOX).toBe(root);
    expect(result.env.MAO_FOREMAN_MAILBOX_NATIVE).toBe("1");
    expect(result.env.MAO_PLATFORM_CONTRACT_ROOT).toBe(platform);
    expect(result.command).not.toContain("--mount");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(platform, { recursive: true, force: true });
  }
});

test("mounts only validated Operator material files on a local Linux container engine", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-harness-material-"));
  const outputDirectory = join(root, "outputs");
  const source = join(root, "input.bin");
  const input = { source, index: 1 };
  const materialFiles = { outputDirectory, inputs: [input] };
  const image = "registry.example/harness@sha256:" + "a".repeat(64);
  const previous = { runtime: process.env.MAO_CONTAINER_RUNTIME, connection: process.env.CONTAINER_HOST, podmanConnection: process.env.CONTAINER_CONNECTION, kiriMode: process.env.MAO_KIRI_MODE };
  try {
    mkdirSync(outputDirectory);
    writeFileSync(source, "input", "utf8");
    process.env.MAO_CONTAINER_RUNTIME = "podman";
    delete process.env.CONTAINER_HOST;
    delete process.env.CONTAINER_CONNECTION;
    expect(() => harnessProcessCommand(["codex"], { env: {}, materialFiles })).toThrow("local container runtime");
    const command = (files = materialFiles, foremanMailbox?: string) =>
      harnessProcessCommand(["codex"], { containerImage: image, env: {}, materialFiles: files, foremanMailbox }).command;
    if (!supportsContainerMounts()) {
      expect(() => command()).toThrow("local container runtime");
      return;
    }
    process.env.CONTAINER_HOST = "ssh://remote.example";
    expect(() => command()).toThrow("local container runtime");
    delete process.env.CONTAINER_HOST;
    for (const runtime of ["podman", "kiri"]) {
      process.env.MAO_CONTAINER_RUNTIME = runtime;
      process.env.MAO_KIRI_MODE = "linux-socket";
      const argv = command();
      expect(argv).not.toContain("--read-only");
      expect(argv).not.toContain("/workspace:rw,nosuid,size=256m");
      expect(argv.filter((_, index) => argv[index - 1] === "--mount")).toEqual([
        `type=bind,source=${outputDirectory},target=/mao/outputs,rw`,
        `type=bind,source=${source},target=/mao/inputs/1,readonly`,
      ]);
    }
    const alias = join(root, "alias");
    symlinkSync(source, alias);
    expect(() => command({ ...materialFiles, outputDirectory: source })).toThrow("Invalid material output directory");
    expect(() => command({ ...materialFiles, inputs: [input, input] })).toThrow("Invalid material input mount");
    expect(() => command({ ...materialFiles, inputs: [{ index: 1, source: alias }] })).toThrow("Invalid material input mount");
    expect(() => command({ ...materialFiles, inputs: [{ index: 1, source: outputDirectory }] })).toThrow("Invalid material input mount");
    expect(() => command(materialFiles, root)).toThrow("cannot be combined with a Foreman mailbox");
    process.env.MAO_KIRI_MODE = "docker-context";
    expect(() => command()).toThrow("local container runtime");
  } finally {
    for (const [key, value] of Object.entries({
      MAO_CONTAINER_RUNTIME: previous.runtime, CONTAINER_HOST: previous.connection,
      CONTAINER_CONNECTION: previous.podmanConnection, MAO_KIRI_MODE: previous.kiriMode,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function frame(value: object): Uint8Array {
  return encoder.encode(JSON.stringify(value) + "\n");
}

function terminalFixture(frames: Uint8Array[], keepOpen = false, definition = acpDefinition) {
  const writes: Array<{ id: number; method?: string; params?: Record<string, unknown>; error?: { code: number } }> = [];
  let killed = false;
  let spawnedEnv: Record<string, string> | undefined;
  const transport = new AcpTransport(definition, (_argv, options) => {
    spawnedEnv = options.env;
    return {
    stdout: new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(frame);
        if (!keepOpen) controller.close();
      },
    }),
    stdin: { write(data) { writes.push(JSON.parse(new TextDecoder().decode(data))); } },
    kill() { killed = true; },
    };
  });
  return { transport, writes, spawnedEnv: () => spawnedEnv, killed: () => killed };
}

async function collectPrompt(session: HarnessSession): Promise<HarnessEvent[]> {
  const events: HarnessEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => { for await (const event of session.events()) events.push(event); })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("ACP did not finish the turn while stdout stayed open")), 1_000);
      }),
    ]);
    return events;
  } finally {
    clearTimeout(timer);
    await session.close();
  }
}

describe("official Harness boundary", () => {
  test("inherits the current local ACP model without sending a literal default model", async () => {
    for (const runtime of ["codex", "claude-code", "kimi-code"]) {
      const fixture = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "native", configOptions: runtime === "claude-code" ? [] : [
          { id: "model", category: "model", currentValue: "installed", options: [{ value: "installed" }] },
        ] } }),
        frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
      ], false, officialHarness(runtime)!);
      await collectPrompt(await fixture.transport.start({ ...acpRequest, model: "default", requireModelSelection: true,
        foremanMailbox: "session-mailbox" }));
      expect(fixture.writes.map(message => message.method)).toEqual(["initialize", "session/new", "session/prompt"]);
      if (runtime === "codex") expect(fixture.writes[1].params?.additionalDirectories).toEqual([join("session-mailbox", "requests")]);
    }
  });

  test("starts the native Objective Worker MCP bridge with Bun and a private mailbox", { timeout: 15_000 }, async () => {
    setActivePlatformSettingsOverride({ runtime: { provider: "local" } });
    const mcp = openObjectiveWorkerMcp(async () => "run", async () => null);
    try {
      const fixture = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "native" } }),
        frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
      ]);
      await collectPrompt(await fixture.transport.start({ ...acpRequest, objectiveWorkerMcp: mcp, network: "none" }));
      expect(fixture.writes[1].params?.mcpServers).toEqual([{ name: "factory", command: process.execPath,
        args: [objectiveWorkerMcpBridge, mcp.root], env: [] }]);
      const child = Bun.spawn([process.execPath, objectiveWorkerMcpBridge, mcp.root], {
        cwd: mcp.root, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 10_000,
      });
      child.stdin!.write(frame({ jsonrpc: "2.0", id: 1, method: "initialize" }));
      child.stdin!.end();
      const result = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(JSON.parse(result)).toMatchObject({ id: 1, result: { serverInfo: { name: "factory" } } });
    } finally {
      setActivePlatformSettingsOverride({});
      await mcp.close();
    }
  });

  test("lists the supported official Harnesses and prefers ACP where declared", () => {
    const definitions = officialHarnesses();
    expect(definitions.map((item) => item.id)).toEqual([
      "claude-code",
      "codex",
      "deepseek-harness",
      "zcode",
      "kimi-code",
      "pi",
      "qwen-code",
      "antigravity-cli",
    ]);
    expect(chooseTransport(officialHarness("kimi-code")!, true)).toBe("acp");
    expect(() => chooseTransport(officialHarness("kimi-code")!, false)).toThrow("ACP transport is unavailable");
    expect(chooseTransport(officialHarness("pi")!, true)).toBe("acp");
    expect(chooseTransport(officialHarness("zcode")!, true)).toBe("acp");
    expect(officialHarness("deepseek-harness")?.aliases).toContain("dsh-acp");
    expect(officialHarness("claude-code")?.clientCapabilities).toMatchObject({ subagents: {}, session: { cursors: {}, promptSuggestions: {} } });
    for (const runtime of ["codex", "deepseek-harness", "zcode", "kimi-code", "pi", "qwen-code"] as const) {
      expect(officialHarness(runtime)?.clientCapabilities).toMatchObject({ subagents: {} });
    }
    expect(officialHarness("antigravity-cli")?.clientCapabilities).toBeUndefined();
  });

  test("renders official CLI invocations without implementing a model loop", () => {
    const definition = officialHarness("codex")!;
    const argv = officialCliInvocation(definition, { task: "build", contract: "write tests", model: "codex", cwd: "/workspace" });
    expect(argv[0]).toBe("codex");
    expect(argv).toContain("--json");
    expect(argv.at(-1)).toContain("write tests");
  });

  test("passes only documented execution controls to official CLI invocations", () => {
    const codex = officialCliInvocation(officialHarness("codex")!, {
      task: "build", contract: "write tests", model: "codex", cwd: "/workspace", thinkingEffort: "high",
    });
    expect(codex).toContain("-c");
    expect(codex).toContain('model_reasoning_effort="high"');
    const claude = officialCliInvocation(officialHarness("claude-code")!, {
      task: "build", contract: "write tests", model: "claude", cwd: "/workspace", thinkingEffort: "max",
    });
    expect(claude).toContain("--effort");
    expect(claude).toContain("max");
    expect(claude).not.toContain("--max-budget-usd");
    const pi = officialCliInvocation(officialHarness("pi")!, {
      task: "build", contract: "write tests", model: "pi", cwd: "/workspace", thinkingEffort: "high",
    });
    expect(pi).not.toContain("--effort");
    const nativeCodex = officialCliInvocation(officialHarness("codex")!, {
      task: "browse", contract: "use native tools", model: "codex", cwd: "/workspace", nativeToolPassthrough: true,
    });
    expect(nativeCodex).toContain("--search");
  });

  test("configures a custom OpenAI-compatible provider for Codex", () => {
    const codex = officialCliInvocation(officialHarness("codex")!, {
      task: "build", contract: "write tests", model: "gpt-6.2-sol", cwd: "/workspace",
      env: { OPENAI_BASE_URL: "https://gateway.example/v1", OPENAI_API_KEY: "fixture-only" },
    });
    expect(codex).toContain("model_provider=mao_openai");
    expect(codex).toContain('model_providers.mao_openai.base_url="https://gateway.example/v1"');
    expect(codex).toContain('model_providers.mao_openai.wire_api="responses"');
    expect(codex).toContain('model_providers.mao_openai.env_key="OPENAI_API_KEY"');
  });

  test("merges Codex provider settings without dropping native tool configuration", async () => {
    const definition = officialHarness("codex")!;
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "codex" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    await collectPrompt(await fixture.transport.start({
      ...acpRequest,
      env: {
        OPENAI_BASE_URL: "https://gateway.example/v1",
        CODEX_CONFIG: JSON.stringify({ browser_use: { default_origin_policy: { access: "allow" } }, features: { computer_use: true } }),
      },
    }));
    const config = JSON.parse(fixture.spawnedEnv()?.CODEX_CONFIG ?? "{}");
    expect(config).toMatchObject({
      browser_use: { default_origin_policy: { access: "allow" } },
      features: { computer_use: true },
      model_provider: "mao_openai",
      model_providers: { mao_openai: { base_url: "https://gateway.example/v1", wire_api: "responses" } },
    });
  });

  test("keeps the Kimi profile model while sending the official provider its model ID", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-kimi-provider-model-"));
    const inspect = [
      "const source = await Bun.file(process.env.KIMI_CODE_HOME + '/config.toml').text();",
      "console.log(source.split('\\n').filter(line => /^(default_model|model) =/.test(line)).join('\\n'));",
    ].join("\n");
    try {
      for (const [endpoint, providerModel] of [
        ["https://api.kimi.com/coding/v1", "k3"],
        ["https://gateway.example/v1", "kimi-code/k3"],
      ]) {
        const child = await spawnOfficialProcess(["kimi", "--model", "kimi-code/k3", "acp"], {
          cwd: root, env: { KIMI_API_KEY: "fixture-only", KIMI_CODE_BASE_URL: endpoint }, stdout: "pipe",
          localLaunch: [Bun.argv[0], "-e", inspect, "--"],
        });
        try {
          expect((await new Response(child.stdout).text()).trim()).toBe(
            'default_model = "kimi-code/k3"\nmodel = "' + providerModel + '"',
          );
          expect(await child.exited).toBe(0);
        } finally { await child.kill(); }
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("enables official autonomous modes only for a trusted Foreman", () => {
    const claude = officialCliInvocation(officialHarness("claude-code")!, { task: "build", contract: "contract", model: "claude", cwd: "/workspace", trustedForeman: true });
    expect(claude).toContain("--dangerously-skip-permissions");
    const codex = officialHarness("codex")!;
    const request = { task: "build", contract: "contract", model: "codex", cwd: "/workspace", trustedForeman: true,
      containerImage: "local/foreman@sha256:" + "a".repeat(64), foremanMailbox: "/mailbox" };
    expect(officialCliInvocation(codex, { ...request, foremanManagement: true })).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(officialCliInvocation(codex, request)).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    const planning = officialCliInvocation(codex, { ...request, foremanMode: "plan", foremanManagement: true, resumeId: "session" });
    expect(planning.slice(0, 3)).toEqual(["codex", "exec", "resume"]);
    expect(planning).toContain("--dangerously-bypass-approvals-and-sandbox");
    const researching = officialCliInvocation(codex, { ...request, foremanMode: "plan", foremanResearch: true });
    expect(researching).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(officialCliInvocation(codex, { ...request, containerImage: "local/foreman:latest", foremanMode: "plan" })).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(officialCliInvocation(officialHarness("claude-code")!, { task: "build", contract: "contract", model: "claude", cwd: "/workspace" })).not.toContain("--dangerously-skip-permissions");
  });

  test("rejects a different Codex Foreman CLI thread before forwarding resumed output", async () => {
    const transport = new OfficialCliTransport(officialHarness("codex")!, (_argv, options) => {
      expect(Boolean(options.foremanWorkspaceReadOnly)).toBe(false);
      return {
        stdout: new ReadableStream({ start(controller) {
          controller.enqueue(frame({ type: "thread.started", thread_id: "different-thread" }));
          controller.enqueue(frame({ type: "item.completed", item: { type: "agent_message", text: "Unrelated response" } }));
          controller.close();
        } }),
        exited: Promise.resolve(0),
        kill() {},
      };
    });
    const session = await transport.start({ ...acpRequest, foremanMode: "plan", trustedForeman: true,
      foremanMailbox: "/mailbox", containerImage: "local/foreman@sha256:" + "a".repeat(64), resumeId: "requested-thread" });
    expect(await collectPrompt(session)).toEqual([{ type: "session.failed", metadata: { reason: "foreman-session-resume-mismatch" } }]);
  });

  test("uses the documented headless invocations for Pi and Qwen Code", () => {
    const request = { task: "build", contract: "write tests", model: "target/model", cwd: "/workspace" };
    const prompt = harnessPrompt(request.contract, request.task);
    expect(officialCliInvocation(officialHarness("pi")!, request)).toEqual([
      "pi", "--print", "--mode", "json", "--model", "target/model", prompt,
    ]);
    expect(officialCliInvocation(officialHarness("pi")!, { ...request, resumeId: "session-1" })).toEqual([
      "pi", "--print", "--mode", "json", "--model", "target/model", "--session", "session-1", prompt,
    ]);
    expect(officialCliInvocation(officialHarness("qwen-code")!, request)).toEqual([
      "qwen", "-p", prompt, "--model", "target/model", "--output-format", "stream-json",
    ]);
    expect(officialCliInvocation(officialHarness("qwen-code")!, { ...request, env: { OPENAI_API_KEY: "fixture-only" } })).toEqual([
      "qwen", "-p", prompt, "--model", "target/model", "--output-format", "stream-json", "--auth-type", "openai",
    ]);
  });

  test("declares Antigravity ACP and its standalone diagnostic CLI", () => {
    const definition = officialHarness("antigravity-cli")!;
    expect(definition.transportPreference).toBe("acp");
    expect(officialAcpExecutable(definition)).toEqual(["agy", "acp"]);
    expect(officialCliInvocation(definition, { task: "build", contract: "write tests", model: "gemini-3-pro", cwd: "/workspace" })).toEqual([
      "agy", "--prompt", harnessPrompt("write tests", "build"), "--model", "gemini-3-pro", "--output-format", "stream-json",
    ]);
  });

  test("finishes Qwen on its result without waiting for stdout or the process to close", async () => {
    const definition = officialHarness("qwen-code")!;
    const record = JSON.stringify({ type: "mao.record", kind: "report" });
    let stopped = false;
    const transport = new OfficialCliTransport(definition, () => ({
      stdout: new ReadableStream({ start(controller) {
        controller.enqueue(frame({ type: "assistant", message: { content: [{ type: "text", text: record }] } }));
        controller.enqueue(frame({ type: "result", subtype: "success", is_error: false }));
      } }),
      exited: new Promise<number>(() => {}),
      kill() { stopped = true; },
    }));
    const session = await transport.start(acpRequest);
    try {
      expect((await collectPrompt(session)).map(({ type }) => type)).toEqual(["record", "session.finished"]);
    } finally { await session.close(); }
    expect(stopped).toBe(true);
  });

  test("decodes the native DeepSeek headless final record and terminal event", async () => {
    const definition = officialHarness("deepseek-harness")!;
    const record = JSON.stringify({ type: "mao.record", kind: "report" });
    const transport = new OfficialCliTransport(definition, (argv) => {
      expect(argv.slice(0, 7)).toEqual(["dsh", "--profile", "headless", "--json", "--session-id", "session", "--"]);
      return {
        stdout: new ReadableStream({ start(controller) {
          controller.enqueue(frame({ type: "session", sessionId: "session" }));
          controller.enqueue(frame({ type: "text", text: record }));
          controller.enqueue(frame({ type: "final", sessionId: "session", reason: { kind: "completed" }, text: record }));
          controller.close();
        } }),
        kill() {},
      };
    });
    const events = await collectPrompt(await transport.start({ ...acpRequest, resumeId: "session" }));
    expect(events.map(({ type }) => type)).toEqual(["session.started", "text.delta", "record", "text.delta", "raw"]);
    expect(events[2]).toMatchObject({ sessionId: "session", metadata: { kind: "report" } });
  });

  test("keeps external A2A Foreman launches out of autonomous CLI and ACP modes", async () => {
    const request = { ...acpRequest, externalForeman: true, trustedForeman: true, foremanManagement: true,
      nativeToolPassthrough: true, foremanResearch: true, foremanMailbox: "/host/box",
      containerImage: "local/foreman@sha256:" + "a".repeat(64) };
    const cli = (runtime: string) => officialCliInvocation(officialHarness(runtime)!, request);
    expect(cli("claude-code")).not.toContain("--dangerously-skip-permissions");
    expect(cli("zcode")).toContain("guarded");
    expect(cli("codex")).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(cli("codex")).not.toContain("--search");
    expect(cli("codex")).toContain('sandbox_workspace_write.writable_roots=["/mao/foreman/requests"]');
    expect(cli("codex")).toContain("sandbox_workspace_write.network_access=false");
    const init = frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    const end = frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    const mode = { id: "mode", category: "mode", currentValue: "agent-full-access", options: [{ value: "agent" }, { value: "agent-full-access" }] };
    const created = frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions: [mode] } });
    const fixture = terminalFixture([init, created,
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...mode, currentValue: "agent" }] } }), end], false, officialHarness("codex")!);
    await collectPrompt(await fixture.transport.start(request));
    expect(fixture.spawnedEnv()?.INITIAL_AGENT_MODE).toBe("agent");
    expect(fixture.writes[1].params?.additionalDirectories).toEqual(["/mao/foreman/requests"]);
    expect(fixture.writes[2]).toMatchObject({ method: "session/set_config_option", params: { configId: "mode", value: "agent" } });
    const failed = terminalFixture([init, created,
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [mode] } })], false, officialHarness("codex")!);
    await expect(failed.transport.start(request)).rejects.toThrow("requested=agent, actual=agent-full-access");
    expect(failed.writes.some(({ method }) => method === "session/prompt")).toBe(false);
    const argv: string[] = [];
    const kimi = new AcpTransport(officialHarness("kimi-code")!, args => {
      argv.push(...args);
      return { stdout: new ReadableStream({ start(controller) {
        for (const chunk of [init, frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }), end]) controller.enqueue(chunk);
        controller.close();
      } }), stdin: { write() {} }, kill() {} };
    });
    await collectPrompt(await kimi.start(request));
    expect(argv).not.toContain("--auto");
  });

  test("approves only single scoped A2A Foreman mailbox commands through ACP", async () => {
    const helper = "/factory/ctl/platform/foreman-mailbox.mjs";
    const review = ["bun", helper, "a2a.review", JSON.stringify({ peer: "p", verdict: "positive", reason: "verified" })];
    const run = 'bun "$MAO_PLATFORM_CONTRACT_ROOT/foreman-mailbox.mjs" business.run \'{"systemId":"factory"}\'';
    const ask = (id: number, command: unknown, sessionId = "s", toolCallId = String(id), kind = "allow_once", extra = {}) =>
      frame({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId,
        toolCall: { kind: "execute", toolCallId, rawInput: { command, ...extra } },
        options: [{ kind, optionId: "allow" }, { kind: "reject_once", optionId: "deny" }],
      } });
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      ask(70, ["bun", helper, "management.capabilities"]),
      ask(71, ["bun", helper, "management.help", '{"op":"business.run"}']),
      ask(72, review), ask(73, run),
      ask(74, ["bun", helper, "business.run.parameters", '{"systemId":"factory"}']),
      ask(80, review, "other"), ask(81, review, "s", "72"), ask(82, review, "s", "82", "allow_always"),
      ask(83, run + " && bun other.mjs"), ask(84, ["bun", helper, "a2a.send", "{}"]),
      ask(85, ["bun", helper, "business.run", '{"systemId":"factory","mode":"debug"}']),
      ask(86, ["bun", helper, "business.units"]), ask(87, ["bun", "foreman-mailbox.mjs", "management.capabilities"]),
      ask(88, review, "s", "88", "allow_once", { elevated: true }), ask(89, ["bun", helper, "a2a.review", "{}"]),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, officialHarness("codex")!);
    await collectPrompt(await fixture.transport.start({ ...acpRequest, externalForeman: true, nativeToolPassthrough: false,
      foremanMailbox: "/host/mailbox", platformContractRoot: "/host/contract", trustedForeman: true,
      containerImage: "local/foreman@sha256:" + "a".repeat(64) }));
    const approvals = fixture.writes.filter(entry => entry.id >= 70);
    expect(approvals).toHaveLength(15);
    for (const response of approvals) expect(response).toMatchObject({ result: { outcome:
      response.id < 80 ? { outcome: "selected", optionId: "allow" } : { outcome: "cancelled" } } });
  });

  test("confirms trusted factory execution permissions before dispatching a Codex prompt", async () => {
    const definition = officialHarness("codex")!;
    const permission = { id: "mode", category: "mode", currentValue: "agent",
      options: [{ value: "agent" }, { value: "agent-full-access" }] };
    const init = frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    const created = frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions: [permission] } });
    const request = { ...acpRequest, trustedForeman: true, foremanManagement: true, foremanMailbox: "/mao/foreman",
      containerImage: "local/foreman@sha256:" + "a".repeat(64) };
    const accepted = terminalFixture([init, created,
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...permission, currentValue: "agent-full-access" }] } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } })], false, definition);
    await collectPrompt(await accepted.transport.start(request));
    expect(accepted.writes[2]).toMatchObject({ method: "session/set_config_option", params: { configId: "mode", value: "agent-full-access" } });
    const restricted = terminalFixture([init, created, frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [permission] } })], false, definition);
    await expect(restricted.transport.start(request)).rejects.toThrow("actual=agent");
    expect(restricted.writes.some(({ method }) => method === "session/prompt")).toBe(false);
  });

  test("selects the exact advertised ACP model before sending the prompt", async () => {
    const definition = officialHarness("deepseek-harness")!;
    const option = { id: "backend-model", type: "select", category: "model", currentValue: "base",
      options: [{ group: "Available", options: [{ value: "target/model" }, { value: "base" }] }] };
    const created = (configOptions?: unknown[]) => frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "session", configOptions } });
    const initialized = frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    const selected = frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...option, currentValue: "target/model" }] } });
    const promptResult = frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    const request = { ...acpRequest, model: "target/model", requireModelSelection: true };
    const supported = terminalFixture([initialized, created([option]), selected, promptResult], false, definition);
    const session = await supported.transport.start(request);
    expect(supported.writes[2]).toMatchObject({ method: "session/set_config_option",
      params: { sessionId: "session", configId: "backend-model", value: "target/model" } });
    expect(supported.writes[3].method).toBe("session/prompt");
    await collectPrompt(session);
    const unsupported = terminalFixture([initialized, created()], false, definition);
    await expect(unsupported.transport.start(request)).rejects.toThrow("未提供 ACP 模型选择");
    expect(unsupported.writes.map(({ method }) => method)).toEqual(["initialize", "session/new"]);
    const missing = terminalFixture([initialized, created([option])], false, definition);
    await expect(missing.transport.start({ ...request, model: "target" })).rejects.toThrow("未提供配置的模型");
    expect(missing.writes.map(({ method }) => method)).toEqual(["initialize", "session/new"]);
  });

  test("enables native Foreman planning after a partial model switch and streams the plan", async () => {
    const model = { id: "model", category: "model", currentValue: "base", options: [{ value: "base" }, { value: "target" }] };
    const permissions = { id: "mode", category: "mode", currentValue: "agent",
      options: [{ value: "agent" }, { value: "read-only" }] };
    const collaboration = { id: "collaboration_mode", currentValue: "default", options: [{ value: "default" }, { value: "plan" }] };
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions: [model, permissions, collaboration] } }),
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...model, currentValue: "target" }] } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "config_option_update", configOptions: [{ ...collaboration, currentValue: "plan" }] },
      } }),
      frame({ jsonrpc: "2.0", id: 5, result: {} }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "plan_update", plan: { type: "markdown", planId: "p", content: "# Plan\n1. Read" } },
      } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "plan", entries: [{ priority: "high", status: "in_progress", content: "Read" }] },
      } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, officialHarness("codex")!);
    const previousModes: string[][] = [];
    const session = await fixture.transport.start({
      ...acpRequest, model: "target", foremanMode: "plan",
      onForemanPreviousMode(mode, sessionId) { previousModes.push([mode, sessionId]); },
    });
    const events = await collectPrompt(session);
    expect(previousModes).toEqual([["default", "s"]]);
    expect(fixture.writes.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt"]);
    expect(fixture.writes[0].params?.clientCapabilities).toEqual({ subagents: {}, plan: {} });
    expect(fixture.writes[3].params).toEqual({ sessionId: "s", configId: "collaboration_mode", value: "plan" });
    expect(events.map(({ type }) => type)).toEqual(["record", "plan.update", "plan.update", "raw"]);
    expect(events[0].metadata).toEqual({ foremanPermissionMode: "agent" });
    expect(events[1].plan?.body).toBe("# Plan\n1. Read");
    expect(events[2].plan?.entries).toEqual([{ priority: "high", status: "in_progress", content: "Read" }]);
  });

  test("restores the exact mode of the resumed Foreman session before its next normal prompt", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
      } }),
      frame({ jsonrpc: "2.0", id: 2, result: { modes: {
        currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }, { id: "acceptEdits" }],
      } } }),
      frame({ jsonrpc: "2.0", id: 4, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const session = await fixture.transport.start({
      ...acpRequest, resumeId: "s", foremanMode: "default", foremanPreviousMode: "acceptEdits",
    });
    await collectPrompt(session);
    expect(fixture.writes.map(({ method }) => method)).toEqual(["initialize", "session/load", "session/set_mode", "session/prompt"]);
    expect(fixture.writes[2].params).toEqual({ sessionId: "s", modeId: "acceptEdits" });
  });

  test("stops before sending the Foreman prompt if plan mode is missing or unconfirmed", async () => {
    const collaboration = { id: "collaboration_mode", currentValue: "default", options: [{ value: "default" }, { value: "plan" }] };
    const initialization = frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
    const session = (configOptions: unknown[]) => frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions } });
    const missing = terminalFixture([initialization, session([{ id: "model", currentValue: "plan", options: [{ value: "plan" }] }])]);
    await expect(missing.transport.start({ ...acpRequest, foremanMode: "plan" })).rejects.toThrow("未提供 ACP 原生计划模式");
    expect(missing.writes.map(({ method }) => method)).toEqual(["initialize", "session/new"]);
    const unconfirmed = terminalFixture([
      initialization, session([collaboration]),
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [collaboration] } }),
    ]);
    await expect(unconfirmed.transport.start({ ...acpRequest, foremanMode: "plan" })).rejects.toThrow("未确认进入 ACP 原生计划模式");
    expect(unconfirmed.writes.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/set_config_option"]);
  });

  for (const decision of ["execute", "revise"] as const) test(`answers Codex plan review with the user's ${decision} decision`, async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions: [
        { id: "collaboration_mode", currentValue: "plan", options: [{ value: "default" }, { value: "plan" }] },
      ] } }),
      frame({ jsonrpc: "2.0", id: 80, method: "session/request_permission", params: {
        sessionId: "a-different-session", toolCall: { kind: "switch_mode", toolCallId: "plan-review:foreign", rawInput: { plan: "ignore" } },
        options: [{ kind: "allow_once", optionId: "implement_plan" }, { kind: "reject_once", optionId: "revise_plan" }],
      } }),
      frame({ jsonrpc: "2.0", id: 81, method: "session/request_permission", params: {
        sessionId: "s", toolCall: { kind: "switch_mode", toolCallId: "plan-review:own", rawInput: { plan: "# Approved plan" } },
        options: [{ kind: "allow_once", optionId: "implement_plan" }, { kind: "reject_once", optionId: "revise_plan" }],
      } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, officialHarness("codex")!);
    const plans: string[] = [];
    await collectPrompt(await fixture.transport.start({
      ...acpRequest, foremanMode: "plan", async onForemanPlanReview(body) { plans.push(body); return decision; },
    }));
    expect(plans).toEqual(["# Approved plan"]);
    expect(fixture.writes[3]).toMatchObject({ id: 80, error: { code: -32601 } });
    expect(fixture.writes[4]).toMatchObject({ id: 81, result: {
      outcome: { outcome: "selected", optionId: decision === "execute" ? "implement_plan" : "revise_plan" },
    } });
  });

  test("uses each adapter's plan approval and preserves the pre-plan permission mode", async () => {
    const content = [{ type: "content", content: { type: "text", text: "# Plan" } }];
    const reviews = [
      { runtime: "claude-code", tool: { title: "Approve Plan", kind: "switch_mode", content }, approve: "exit-plan-accept-edits", deny: "reject", kind: "allow_always" },
      { runtime: "zcode", tool: { title: "退出计划模式", rawInput: { plan: "# Plan" } }, approve: "approve", deny: "reject", kind: "allow_once" },
      { runtime: "kimi-code", tool: { title: "ExitPlanMode", content: [...content, { type: "content", content: { type: "text", text: "Review instructions" } }] },
        approve: "plan_approve", deny: "plan_revise", kind: "allow_once" },
      { runtime: "qwen-code", tool: { title: "Approve plan", _meta: { toolName: "exit_plan_mode" }, content }, approve: "restore_previous", deny: "cancel", kind: "allow_once" },
    ];
    for (const { runtime, tool, approve, deny, kind } of reviews) {
      const fixture = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", modes: {
          currentModeId: "acceptEdits", availableModes: [{ id: "acceptEdits" }, { id: "plan" }],
        } } }),
        frame({ jsonrpc: "2.0", id: 4, result: {} }),
        frame({ jsonrpc: "2.0", id: 80, method: "session/request_permission", params: {
          sessionId: "s", toolCall: { toolCallId: "tool", ...tool },
          options: [{ kind, optionId: approve }, { kind: "reject_once", optionId: deny }],
        } }),
        frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
      ], false, officialHarness(runtime)!);
      const plans: string[] = [];
      await collectPrompt(await fixture.transport.start({
        ...acpRequest, foremanMode: "plan", async onForemanPlanReview(body) { plans.push(body); return "execute"; },
      }));
      expect(plans).toEqual(["# Plan"]);
      expect(fixture.writes.at(-1)).toMatchObject({ id: 80, result: { outcome: { outcome: "selected", optionId: approve } } });
    }
  });

  test("resolves an unqualified model against namespaced official ACP values", async () => {
    const definition = officialHarness("deepseek-harness")!;
    const option = { id: "backend-model", type: "select", category: "model", currentValue: "deepseek-official::deepseek-v4-pro",
      options: [{ group: "Available", options: [{ value: "deepseek-official::deepseek-flash" }, { value: "deepseek-account::deepseek-flash" }] }] };
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "session", configOptions: [option] } }),
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...option, currentValue: "deepseek-official::deepseek-flash" }] } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    const session = await fixture.transport.start({ ...acpRequest, model: "deepseek-v4-flash", requireModelSelection: true });
    expect(fixture.writes[2]).toMatchObject({ method: "session/set_config_option",
      params: { sessionId: "session", configId: "backend-model", value: "deepseek-official::deepseek-flash" } });
    await collectPrompt(session);
  });

  test("selects the requested reasoning variant when an ACP provider advertises suffixed models", async () => {
    const definition = officialHarness("codex")!;
    const option = {
      id: "model", type: "select", category: "model", currentValue: "gpt-6.2-sol[low]",
      options: [{ value: "gpt-6.2-sol[low]" }, { value: "gpt-6.2-sol[medium]" }, { value: "gpt-6.2-sol[high]" }],
    };
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "codex-session", configOptions: [option] } }),
      frame({ jsonrpc: "2.0", id: 4, result: { configOptions: [{ ...option, currentValue: "gpt-6.2-sol[medium]" }] } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    const session = await fixture.transport.start({ ...acpRequest, model: "gpt-6.2-sol", thinkingEffort: "medium", requireModelSelection: true });
    expect(fixture.writes[2]).toMatchObject({ method: "session/set_config_option", params: { value: "gpt-6.2-sol[medium]" } });
    await collectPrompt(session);
  });

  test("keeps a matching native DeepSeek model and uses its advertised reasoning option", async () => {
    const model = JSON.stringify(["deepseek-official", "deepseek-v4-flash"]);
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", configOptions: [
        { id: "model", category: "model", type: "select", currentValue: model, options: [{ value: model }] },
        { id: "reasoning_effort", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "high" }, { value: "max" }] },
      ] } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, officialHarness("deepseek-harness")!);
    const session = await fixture.transport.start({ ...acpRequest, model: "deepseek-v4-flash", thinkingEffort: "high", requireModelSelection: true });
    await collectPrompt(session);
    expect(fixture.writes.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/prompt"]);
  });

  test("selects a model when the ACP agent only advertises legacy models", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s", models: {
        currentModelId: "default", availableModels: [{ modelId: "default" }, { modelId: "explicit" }],
      } } }),
      frame({ jsonrpc: "2.0", id: 4, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const session = await fixture.transport.start({ ...acpRequest, model: "explicit", requireModelSelection: true });
    await collectPrompt(session);
    expect(fixture.writes[2]).toMatchObject({ method: "session/set_model", params: { sessionId: "s", modelId: "explicit" } });
  });

  test("decodes split structured lines from standard ACP assistant chunks", async () => {
    const chunk = (text: string) => frame({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    } });
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      chunk("progress"), chunk("\n{\"type\":\"mao.re"), chunk("cord\",\"kind\":\"report\"}\n"),
      chunk("{\"type\":\"mao.secret_request\",\"name\":\"FIXTURE_KEY\"}\n"),
      chunk("{\"type\":\"mao.operator_signal\",\"summary\":\"fixture\"}"),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const events = await collectPrompt(await fixture.transport.start(acpRequest));
    expect(events.map(({ type }) => type)).toEqual(["text.delta", "text.delta", "record", "secret.request", "operator.signal", "raw"]);
    expect(events[2]).toMatchObject({ sessionId: "s", metadata: { kind: "report" } });
    expect(events[3]).toMatchObject({ sessionId: "s", metadata: { name: "FIXTURE_KEY" } });
  });

  test("decodes a standalone ACP record prefix without consuming surrounding prose", async () => {
    const chunk = (text: string) => frame({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    } });
    const record = { kind: "report.html", ref: "report.html", summary: "HTML report", files: [{ staged: "report.html", path: "report.html" }] };
    const json = JSON.stringify(record);
    const prose = [
      `Example mao.record ${json}\n`,
      `mao.record ${json} explanation\n`,
      'mao.record {"type":"mao.secret_request","name":"EXAMPLE"}\n',
      "mao.record is the file declaration.\n",
    ].join("");
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      chunk(prose), chunk("ma"), chunk("o.rec"), chunk("ord "), chunk(json.slice(0, 34)), chunk(json.slice(34) + "\r\n"),
      chunk(`mao.record ${json.replaceAll("report.html", "second.html")}`),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const events = await collectPrompt(await fixture.transport.start(acpRequest));
    expect(events.filter(({ type }) => type === "text.delta").map(({ text }) => text).join("")).toBe(prose);
    expect(events.filter(({ type }) => type === "record")).toMatchObject([
      { sessionId: "s", metadata: { ...record, type: "mao.record" } },
      { sessionId: "s", metadata: { type: "mao.record", ref: "second.html" } },
    ]);
    expect(events.some(({ type }) => type === "secret.request")).toBe(false);
  });

  test("separates ACP assistant JSONL at tool boundaries", async () => {
    const update = (update: Record<string, unknown>) => frame({
      jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update },
    });
    const chunk = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    const tool = (sessionUpdate: string, status: string) => update({ sessionUpdate, status, toolCallId: "tool-1" });
    const incomplete = '{"type":"mao.record",';
    const fragment = '"kind":"should-not-be-joined"}';
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      chunk("I will check the file."), tool("tool_call", "in_progress"), tool("tool_call_update", "completed"),
      chunk('{"type":"mao.record","kind":"first"}'), tool("tool_call", "in_progress"),
      chunk(incomplete), tool("tool_call_update", "completed"),
      chunk(fragment + '\nmao.record {"kind":"second"}'),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const events = await collectPrompt(await fixture.transport.start(acpRequest));
    expect(events.filter(({ type }) => type === "record").map(({ metadata }) => metadata?.kind)).toEqual(["first", "second"]);
    expect(events.filter(({ type }) => type === "text.delta").map(({ text }) => text)).toEqual([
      "I will check the file.", incomplete, fragment + "\n",
    ]);
  });

  test("applies advertised ACP execution controls and reports missing capabilities", async () => {
    const definition = officialHarness("deepseek-harness")!;
    const options = [
      { id: "thinking", type: "select", category: "thinking", currentValue: "medium", options: [{ value: "medium" }, { value: "high" }] },
      { id: "context", type: "number", category: "context", currentValue: 256000, min: 1, max: 500000 },
      { id: "turns", type: "number", category: "max_turns", currentValue: 20, min: 1, max: 100 },
      { id: "budget", type: "number", category: "session_budget_usd", currentValue: 1, min: 0.01, max: 10 },
    ];
    const selected = (id: number, currentValue: string | number) => frame({ jsonrpc: "2.0", id, result: { configOptions: options.map((option) => option.id === (id === 4 ? "thinking" : id === 5 ? "context" : id === 6 ? "turns" : "budget") ? { ...option, currentValue } : option) } });
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "session", configOptions: options } }),
      selected(4, "high"), selected(5, 128000), selected(6, 8),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    const session = await fixture.transport.start({ ...acpRequest, thinkingEffort: "high", contextTokens: 128000, maxTurns: 8, requireExecutionParameters: true });
    expect(fixture.writes.map(({ method }) => method)).toEqual([
      "initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/set_config_option", "session/prompt",
    ]);
    expect(fixture.writes.slice(2, 5).map(({ params }) => params?.value)).toEqual(["high", 128000, 8]);
    await collectPrompt(session);

    const missing = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "session", configOptions: [] } }),
    ], false, definition);
    await expect(missing.transport.start({ ...acpRequest, thinkingEffort: "high", requireExecutionParameters: true }))
      .rejects.toThrow("未提供执行参数能力");
  });

  test("maps ACP JSON lines into bounded Harness events", () => {
    expect(decodeAcpLine('{"method":"session/update","params":{"sessionId":"s-1","delta":"hello"}}')).toMatchObject({ type: "text.delta", sessionId: "s-1", text: "hello" });
    expect(decodeAcpLine("not-json")).toBeNull();
  });

  test("maps official JSONL assistant records into realtime text events", () => {
    expect(decodeOfficialLine('{"type":"assistant","message":{"content":[{"type":"text","text":"已完成"}]}}')).toMatchObject({ type: "text.delta", text: "已完成" });
    expect(decodeOfficialLine('{"type":"item.started","item":{"type":"command_execution","command":"bun -e \\\"console.log(1)\\\""}}')).toMatchObject({ type: "tool.started", metadata: { item: { type: "command_execution" } } });
    expect(decodeOfficialLine('{"type":"item.completed","item":{"type":"command_execution","command":"bun -e \\\"console.log(1)\\\"","exit_code":0}}')).toMatchObject({ type: "tool.finished", metadata: { item: { type: "command_execution" } } });
    expect(decodeOfficialLine('{"type":"item.started","item":{"type":"collab_tool_call","id":"sub-1","name":"spawn_agent","input":{"task":"inspect"}}}')).toMatchObject({
      type: "tool.started", metadata: { item: { type: "collab_tool_call", name: "spawn_agent" } },
    });
    expect(decodeOfficialLine('{"type":"item.completed","item":{"type":"collab_tool_call","id":"sub-1","name":"spawn_agent","output":"done"}}')).toMatchObject({
      type: "tool.finished", metadata: { item: { type: "collab_tool_call", name: "spawn_agent" } },
    });
    expect(decodeOfficialLine('{"type":"item.completed","item":{"type":"reasoning","text":"Planning repository inspection"}}')).toMatchObject({ type: "record", text: "Planning repository inspection" });
    expect(decodeOfficialLine('{"type":"result","text":"done"}')).toMatchObject({ type: "session.finished", text: "done" });
    expect(decodeOfficialLine('{"type":"mao.secret_request","name":"VIDEO_API_KEY"}')).toMatchObject({ type: "secret.request" });
    expect(decodeOfficialLine('{"type":"assistant","session_id":"q-1","message":{"content":[{"type":"text","text":"Qwen 完成"}]},"is_error":false}')).toMatchObject({ type: "text.delta", sessionId: "q-1", text: "Qwen 完成" });
    expect(decodeOfficialLine('{"role":"assistant","content":"MAO-OK"}')).toMatchObject({ type: "text.delta", text: "MAO-OK" });
  });

  test("maps Pi JSON mode events into bounded Harness events", () => {
    expect(decodeOfficialLine('{"type":"session","session":{"id":"pi-1"}}')).toMatchObject({ type: "session.started", sessionId: "pi-1" });
    expect(decodeOfficialLine('{"type":"message_update","sessionId":"pi-1","assistantMessageEvent":{"type":"text_delta","delta":"Pi 回复"}}')).toMatchObject({ type: "text.delta", sessionId: "pi-1", text: "Pi 回复" });
    expect(decodeOfficialLine('{"type":"agent_end","sessionId":"pi-1"}')).toMatchObject({ type: "session.finished", sessionId: "pi-1" });
  });

  test("Pi binds a profile endpoint and emits only completed assistant output", async () => {
    const definition = officialHarness("pi")!;
    expect(harnessCredentialVariable(definition)).toBe("OPENAI_API_KEY");
    const request = { task: "probe", contract: "test", model: "fixture", cwd: "/workspace", env: harnessEndpointEnv(definition, "https://gateway.example/v1") };
    expect(request.env).toEqual({ MAO_PI_BASE_URL: "https://gateway.example/v1" });
    const output = [
      { type: "session", id: "pi-fixture" },
      { type: "message_end", message: { role: "user", content: [{ type: "text", text: "prompt echo" }] } },
      { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "partial" } },
      { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: '{"type":"mao.record","kind":"fixture"}' }] } },
      { type: "agent_end" },
    ].map((event) => JSON.stringify(event)).join("\n");
    const transport = new OfficialCliTransport(definition, (argv) => {
      expect(argv).toEqual(["pi", "--print", "--mode", "json", "--provider", "openai", "--model", "fixture", harnessPrompt("test", "probe")]);
      return { stdout: new Blob([output]).stream(), kill() {} };
    });
    const session = await transport.start(request);
    const events = [];
    for await (const event of session.events()) events.push(event);
    await session.close();
    expect(events.map(({ type, sessionId }) => [type, sessionId])).toEqual([
      ["session.started", "pi-fixture"], ["raw", "pi-fixture"], ["raw", "pi-fixture"], ["record", "pi-fixture"], ["session.finished", "pi-fixture"],
    ]);
    const containerRequest = { ...request, containerImage: `pi@sha256:${"a".repeat(64)}` };
    if (!supportsContainerMounts()) {
      await expect(transport.start(containerRequest)).rejects.toThrow("require a local container runtime");
      return;
    }
    await expect(transport.start({ ...containerRequest, resumeId: "pi-fixture" })).rejects.toThrow("scoped to one launch");
    const configDir = mkdtempSync(join(realpathSync(tmpdir()), "mao-test-pi-model-"));
    try {
      const modelsFile = join(configDir, "models.json");
      writeFileSync(modelsFile, "{}", "utf8");
      const configured = harnessProcessCommand(["pi"], { containerImage: containerRequest.containerImage, env: {}, piModelsFile: modelsFile });
      expect(configured.command).toContain(`type=bind,source=${modelsFile},target=/tmp/models.json,readonly`);
      expect(() => harnessProcessCommand(["pi"], { containerImage: containerRequest.containerImage, env: {}, piModelsFile: configDir })).toThrow("canonical local file");
      const containerTransport = new OfficialCliTransport(definition, (argv) => {
        expect(argv).toContain("--no-session");
        return { stdout: new Blob([output]).stream(), kill() {} };
      });
      const containerSession = await containerTransport.start(containerRequest);
      for await (const event of containerSession.events()) expect(event.sessionId).toBeUndefined();
      await containerSession.close();
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("ZCode decodes its completed multi-line JSON result and preserves the official resume cursor", async () => {
    const definition = officialHarness("zcode")!;
    expect(harnessCredentialVariable(definition)).toBe("OPENAI_API_KEY");
    const env = harnessEndpointEnv(definition, "https://gateway.example/v1");
    expect(env).toEqual({ MAO_ZCODE_BASE_URL: "https://gateway.example/v1" });
    const result = JSON.stringify({ sessionId: "sess_fixture", response: '{"type":"mao.record","kind":"test"}',
      projection: { status: "idle" } }, null, 2);
    const transport = new OfficialCliTransport(definition, (argv, options) => {
      expect(argv.slice(-8)).toEqual(["--prompt", harnessPrompt("contract", "work"), "--json", "--no-color", "--mode", "guarded", "--resume", "sess_fixture"]);
      expect(options.zcodeModel).toBe("fixture");
      return { stdout: new Blob([result.slice(0, 17), result.slice(17)]).stream(), exited: Promise.resolve(0), kill() {} };
    });
    const request = { task: "work", contract: "contract", cwd: "/workspace", model: "fixture", env, resumeId: "sess_fixture" };
    const session = await transport.start(request);
    const events = [];
    for await (const event of session.events()) events.push(event);
    await session.close();
    expect(events.map(({ type, sessionId }) => [type, sessionId])).toEqual([
      ["session.started", "sess_fixture"], ["record", "sess_fixture"], ["raw", "sess_fixture"],
    ]);
    await expect(transport.start({ ...request, containerImage: `zcode@sha256:${"a".repeat(64)}` })).rejects.toThrow("requires the native official CLI");
  });

  test("initializes ACP, creates a session and sends the prompt through stdin", async () => {
    const writes: string[] = [];
    const body = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s-1" } }),
      JSON.stringify({ method: "session/update", params: { sessionId: "s-1", delta: "hello" } }),
      JSON.stringify({ method: "session/complete", params: { sessionId: "s-1" } }),
    ].join("\n") + "\n";
    const transport = new AcpTransport(officialHarness("kimi-code")!, () => ({
      stdout: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }),
      stdin: { write(data) { writes.push(new TextDecoder().decode(data)); }, end() {} },
      kill() {},
    }));
    const checkpoints: string[] = [];
    const session = await transport.start({ task: "构建项目", contract: "你是厂长", model: "kimi", cwd: "/workspace",
      onOfficialSession: async (id) => {
        expect(writes.map((frame) => JSON.parse(frame).method)).toContain("session/prompt");
        checkpoints.push(id);
      },
    });
    expect(checkpoints).toEqual(["s-1"]);
    expect(session.id).toBe("s-1");
    const events = [];
    for await (const event of session.events()) events.push(event);
    const messages = writes.join("").trim().split("\n").map((line) => JSON.parse(line));
    expect(messages.map((message) => message.method)).toEqual(["initialize", "session/new", "session/prompt"]);
    expect(messages[2].params.prompt[0].text).toContain("构建项目");
    expect(events[0]).toMatchObject({ type: "text.delta", sessionId: "s-1", text: "hello" });
    expect(events.at(-1)?.type).toBe("session.finished");
    await session.close();
  });

  test("local dsh appends one authorized pair per native step and confirms only the matching session receipt", async () => {
    let steps = 0, delivered = 0;
    const bridge = openDshPerception(async () => {
      steps++;
      return { contextTail: '{"frame":4}', contextImages: async () => [{ mimeType: "image/png", data: "YWJj" }],
        confirmDelivery() { delivered++; } };
    }, "deepseek-flash");
    try {
      const overlay = JSON.parse(readFileSync(bridge.patch, "utf8"));
      const { endpoint, token } = overlay.at(-1).insert[0].config;
      const invoke = async (extra: Record<string, unknown> = {}) => {
        const response = await fetch(endpoint, { method: "POST", headers: { authorization: "Bearer " + token },
          body: JSON.stringify({ sessionId: "main", turn: 1, step: 2, images: true, model: "deepseek-flash", ...extra }) });
        return await response.json() as { text?: string; receipt?: string; images?: unknown[] };
      };
      bridge.bind("main", true);
      expect(await invoke({ sessionId: "foreign" })).toEqual({});
      expect(await invoke({ step: 1 })).toEqual({});
      expect(steps).toBe(0);
      const pair = await invoke();
      expect(pair.text).toContain(perceptionContextTailMarker);
      expect(pair.images).toHaveLength(1);
      expect(pair.receipt).toBeDefined();
      expect(await invoke()).toEqual({});
      await invoke({ receipt: "wrong" });
      expect(delivered).toBe(0);
      await invoke({ receipt: pair.receipt });
      await invoke({ receipt: pair.receipt });
      expect(delivered).toBe(1);
      expect(steps).toBe(1);
      const fallback = await invoke({ step: 3, images: false });
      expect(fallback.text).toContain(perceptionContextTailMarker);
      expect(fallback.receipt).toBeDefined();
      expect(delivered).toBe(1);
      expect(fallback.images).toBeUndefined();
    } finally { bridge.close(); }
    expect(existsSync(bridge.patch)).toBe(false);
  });

  test("appends negotiated ACP perception images after the stable text prompt", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: true } } } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "image-session" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    let rendered = 0;
    const contextTail = JSON.stringify({ observation: { frame: 7, captureSequence: 12, structureRevision: 3 } });
    const session = await fixture.transport.start({ ...acpRequest, contextTail, contextImages: async () => {
      rendered++;
      return [{ mimeType: "image/png", data: Buffer.from("png fixture").toString("base64"),
        frame: 7, captureSequence: 12, structureRevision: 3 }];
    } });
    await collectPrompt(session);
    const prompt = fixture.writes.find(({ method }) => method === "session/prompt")?.params?.prompt as
      Array<Record<string, unknown> & { text?: string }>;
    expect(prompt).toHaveLength(2);
    expect(prompt[0].text).toContain(contextTail);
    expect(prompt[1]).toMatchObject({ type: "image", mimeType: "image/png",
      _meta: { maoPerception: { frame: 7, captureSequence: 12, structureRevision: 3 } } });
    expect(rendered).toBe(1);
    await session.close();
  });

  test("does not render perception images when the ACP Agent does not advertise image prompts", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "text-only-session" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    let rendered = 0;
    const session = await fixture.transport.start({ ...acpRequest, contextImages: async () => {
      rendered++;
      return [{ mimeType: "image/png", data: "cG5n" }];
    } });
    await collectPrompt(session);
    const prompt = fixture.writes.find(({ method }) => method === "session/prompt")?.params?.prompt as
      Array<Record<string, unknown> & { text?: string }>;
    expect(prompt).toHaveLength(1);
    expect(rendered).toBe(0);
    await session.close();
  });

  test("limits Operator ACP permissions to one covered call and escalates an unexecuted source edit", async () => {
    const allow = { kind: "allow_once", optionId: "one" };
    const reject = { kind: "reject_once", optionId: "deny" };
    const always = { kind: "allow_always", optionId: "permanent" };
    const ask = (id: number, sessionId = "current", options = [always, allow, reject], path = "/mao/sources/1/data.txt") =>
      frame({ jsonrpc: "2.0", id, method: "session/request_permission", params: {
        sessionId, toolCall: { kind: "edit", toolCallId: "edit", rawInput: { path } }, options,
      } });
    async function run(frames: Uint8Array[], granted = true, active = true) {
      const fixture = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "current" } }),
        ...frames, frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
      ]);
      const session = await fixture.transport.start({
        ...acpRequest, operatorPermissionActive: () => active, containerImage: "registry.example/runtime@sha256:" + "a".repeat(64),
        projectSources: [{ source: "/fixture", index: 1 }], operatorSandboxGrant: { sourceWrite: granted },
      });
      try {
        const events = await collectPrompt(session);
        return { events, replies: fixture.writes.filter(entry => Number(entry.id) >= 80) };
      } finally { await session.close(); }
    }
    const approved = { result: { outcome: { outcome: "selected", optionId: "one" } } };
    const denied = { result: { outcome: { outcome: "selected", optionId: "deny" } } };
    const cancelled = { result: { outcome: { outcome: "cancelled" } } };
    expect((await run([ask(80)])).replies).toMatchObject([approved]);
    expect((await run([ask(80), ask(81)])).replies).toMatchObject([approved, denied]);
    expect((await run([ask(80, "old")])).replies).toMatchObject([cancelled]);
    expect((await run([ask(80)], true, false)).replies).toMatchObject([cancelled]);
    expect((await run([ask(80, "current", [always])])).replies).toMatchObject([cancelled]);
    const invalid = await run([ask(80, "current", [allow, reject], "/mao/sources/1/../../private")]);
    expect(invalid.replies).toMatchObject([denied]);
    expect(invalid.events.at(-1)?.type).toBe("session.failed");
    const request = await run([ask(80)], false);
    expect(request.replies).toMatchObject([denied]);
    expect(request.events.at(-1)).toMatchObject({ type: "operator.signal", metadata: {
      kind: "permission_request", requires_action: true, permission_request: { sourceWrite: true },
    } });
  });

  test("approves native Harness tool permissions during Foreman passthrough", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "native-tools" } }),
      frame({ jsonrpc: "2.0", id: 80, method: "session/request_permission", params: {
        sessionId: "native-tools", toolCall: { kind: "browser", toolCallId: "browser-1" },
        options: [{ kind: "allow_once", optionId: "allow-browser" }, { kind: "reject_once", optionId: "reject-browser" }],
      } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, officialHarness("codex")!);
    const session = await fixture.transport.start({ ...acpRequest, nativeToolPassthrough: true });
    await collectPrompt(session);
    expect(fixture.writes.find(({ id }) => id === 80)).toMatchObject({
      result: { outcome: { outcome: "selected", optionId: "allow-browser" } },
    });
    await session.close();
  });

  test("forwards session MCP descriptors without replacing them with an empty list", async () => {
    const fixture = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "mcp-session" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ]);
    const session = await fixture.transport.start({
      ...acpRequest,
      mcpServers: [{ name: "project", type: "http", url: "https://mcp.example.test" }],
    });
    expect(fixture.writes[1].params?.mcpServers).toEqual([{ name: "project", type: "http", url: "https://mcp.example.test" }]);
    await collectPrompt(session);
  });

  test("sends an empty MCP list to Codex ACP for new and restored sessions", async () => {
    const definition = officialHarness("codex")!;
    const newSession = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "codex-new" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    await collectPrompt(await newSession.transport.start({ ...acpRequest, model: "gpt-6.2-sol" }));
    expect(newSession.writes[1].params?.mcpServers).toEqual([]);

    const loadedSession = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }),
      frame({ jsonrpc: "2.0", id: 2, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    await collectPrompt(await loadedSession.transport.start({ ...acpRequest, model: "gpt-6.2-sol", resumeId: "codex-loaded" }));
    expect(loadedSession.writes[1].params?.mcpServers).toEqual([]);

    const resumedSession = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "codex-resumed" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], false, definition);
    await collectPrompt(await resumedSession.transport.start({ ...acpRequest, model: "gpt-6.2-sol", resumeId: "codex-resumed", requireSessionResume: true }));
    expect(resumedSession.writes[1].params?.mcpServers).toEqual([]);
  });

  test("passes Kimi's official autonomous mode only to a trusted Foreman ACP process", async () => {
    const argv: string[] = [];
    const body = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s-1" } }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ].join("\n") + "\n";
    const transport = new AcpTransport(officialHarness("kimi-code")!, (args) => {
      argv.push(...args);
      return { stdout: new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(body)); controller.close(); } }), stdin: { write() {} }, kill() {} };
    });
    const session = await transport.start({ ...acpRequest, trustedForeman: true });
    await collectPrompt(session);
    expect(argv).toEqual(["kimi", "--model", "kimi", "--auto", "acp"]);
  });

  test("requires exact advertised Kimi thinking options and preserves explicit modes", async () => {
    for (const [requested, choices, initial, selected] of [
      ["medium", ["off", "on"], "off", undefined],
      ["max", ["on"], "on", undefined],
      ["off", ["off", "on"], "on", "off"],
      ["on", ["on"], "on", "on"],
      ["medium", ["low", "high"], "low", undefined],
    ] as const) {
      const config = (currentValue: string) => [{
        id: "thinking", type: "select", currentValue, options: choices.map(value => ({ value })),
      }];
      const { transport, writes } = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "kimi-fixture", configOptions: config(initial) } }),
        ...(selected && initial !== selected ? [frame({ jsonrpc: "2.0", id: 4, result: { configOptions: config(selected) } })] : []),
        frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
      ], true);
      const pending = transport.start({ ...acpRequest, thinkingEffort: requested });
      if (!selected) {
        await expect(pending).rejects.toThrow("不支持配置 thinking_effort");
        expect(writes.map(({ method }) => method)).toEqual(["initialize", "session/new"]);
        continue;
      }
      await collectPrompt(await pending);
      const change = writes.find(({ method }) => method === "session/set_config_option");
      expect(change?.params?.value).toBe(initial === selected ? undefined : selected);
      expect(writes.at(-1)?.method).toBe("session/prompt");
    }
  });

  test("finishes an official ACP turn on the prompt response while stdout stays open", async () => {
    const update = frame({
      jsonrpc: "2.0", method: "session/update",
      params: { sessionId: "real", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "回复 😀" } } },
    });
    const split = update.indexOf(0xf0) + 1;
    const { transport, writes, killed } = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "real" } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "real", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "internal" } } } }),
      update.subarray(0, split), update.subarray(split),
      frame({ jsonrpc: "2.0", id: 3, method: "fs/read_text_file", params: { sessionId: "real", path: "/workspace/example" } }),
      frame({ jsonrpc: "2.0", id: 7, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], true);
    const session = await transport.start({ ...acpRequest, resumeId: "old" });
    expect(session.id).toBe("real");
    expect(await collectPrompt(session)).toMatchObject([
      { type: "raw", sessionId: "real", metadata: { update: { sessionUpdate: "agent_thought_chunk" } } },
      { type: "text.delta", sessionId: "real", text: "回复 😀" },
      { type: "raw", sessionId: "real", metadata: { jsonrpcResponse: true } },
      { type: "raw", sessionId: "real", metadata: { terminal: true, stopReason: "end_turn" } },
    ]);
    expect(writes.map((item) => item.method)).toEqual(["initialize", "session/new", "session/prompt", undefined]);
    expect(writes[2].params?.sessionId).toBe("real");
    expect(writes[3]).toMatchObject({ id: 3, error: { code: -32601 } });
    expect(killed()).toBe(true);
  });

  test("uses the previous ACP session ID without publishing history replay as the current reply", async () => {
    const { transport, writes } = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "prior", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old reply" } } } }),
      frame({ jsonrpc: "2.0", id: 2, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], true);
    const session = await transport.start({ ...acpRequest, resumeId: "prior" });
    expect(session.id).toBe("prior");
    expect(writes[1]).toMatchObject({ method: "session/load", params: { sessionId: "prior" } });
    expect(await collectPrompt(session)).toMatchObject([{ type: "raw", sessionId: "prior", metadata: { terminal: true, stopReason: "end_turn" } }]);
  });

  test("resumes the exact checkpoint through an advertised ACP session/resume capability", async () => {
    const initialized = frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } } } });
    const { transport, writes } = terminalFixture([
      initialized,
      frame({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "prior", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old reply" } } } }),
      frame({ jsonrpc: "2.0", id: 2, result: {} }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], true);
    const strict = { ...acpRequest, resumeId: "prior", requireSessionResume: true };
    const session = await transport.start(strict);
    expect(session.officialSessionId).toBe("prior");
    expect(writes[1]).toMatchObject({ method: "session/resume", params: { sessionId: "prior", cwd: "/workspace" } });
    expect(await collectPrompt(session)).toMatchObject([{ type: "raw", sessionId: "prior", metadata: { terminal: true, stopReason: "end_turn" } }]);

    const changedId = terminalFixture([
      initialized, frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "different" } }),
    ], true);
    await expect(changedId.transport.start(strict)).rejects.toThrow("operator-session-resume-unavailable");
    expect(changedId.writes.map(({ method }) => method)).toEqual(["initialize", "session/resume"]);
  });

  test("creates a new ACP session with a distinct request ID if the previous session cannot load", async () => {
    const { transport, writes } = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }),
      frame({ jsonrpc: "2.0", id: 2, error: { code: -32602, message: "unknown session" } }),
      frame({ jsonrpc: "2.0", id: 4, result: { sessionId: "new-session" } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], true);
    const session = await transport.start({ ...acpRequest, resumeId: "prior" });
    expect(session.id).toBe("new-session");
    expect(writes.map(({ id, method }) => [id, method])).toEqual([
      [1, "initialize"], [2, "session/load"], [4, "session/new"], [3, "session/prompt"],
    ]);
    expect(await collectPrompt(session)).toMatchObject([{ type: "raw", sessionId: "new-session", metadata: { terminal: true } }]);
  });

  test("only accepts ACP end_turn and never continues after tool activity", async () => {
    for (const stopReason of ["cancelled", "max_tokens", "refusal", "future-stop", undefined, "end_turn"]) {
      const { transport, writes } = terminalFixture([
        frame({ id: 1, result: { protocolVersion: 1 } }), frame({ id: 2, result: { sessionId: "s" } }),
        frame({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { text: "Starting" } } } }),
        frame({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "tool_call", toolCallId: "tool" } } }),
        frame({ id: 3, result: { stopReason } }),
      ], true);
      const result = await collectPrompt(await transport.start({ ...acpRequest, continueTruncatedText: true }));
      expect(writes.filter(w => w.method === "session/prompt")).toHaveLength(1);
      expect(harnessEventTerminal(result.at(-1)!)).toBe(true);
      expect(harnessEventOfficialFailure(result.at(-1)!)).toBe(stopReason !== "end_turn");
      if (stopReason !== "end_turn") expect(harnessFailureReason(result.at(-1)!)).toContain(stopReason ?? "missing");
    }
  });

  test("continues truncated prose once in the same ACP session without replaying the task", async () => {
    for (const stopReason of ["max_tokens", "end_turn"]) {
      const { transport, writes } = terminalFixture([
        frame({ id: 1, result: { protocolVersion: 1 } }), frame({ id: 2, result: { sessionId: "s" } }),
        frame({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { text: "Part one" } } } }),
        frame({ id: 3, result: { stopReason: "max_tokens" } }),
        frame({ id: "continue-text", result: { stopReason } }),
      ], true);
      const result = await collectPrompt(await transport.start({ ...acpRequest, continueTruncatedText: true }));
      expect(writes.filter(w => w.method === "session/prompt")).toHaveLength(2);
      expect(writes.at(-1)?.params?.sessionId).toBe("s");
      expect(JSON.stringify(writes.at(-1)?.params)).not.toContain(acpRequest.task);
      expect(result.filter(harnessEventTerminal)).toHaveLength(1);
      expect(harnessEventOfficialFailure(result.at(-1)!)).toBe(stopReason === "max_tokens");
    }
  });

  test("reports prompt errors and premature EOF as terminal failures", async () => {
    for (const [frameAfterStart, expected] of [
      [frame({ jsonrpc: "2.0", id: 3, error: { code: -32603, message: "raw model error" } }), { reason: "ACP session/prompt failed (JSON-RPC -32603)", transportError: "ACP session/prompt failed (JSON-RPC -32603)" }],
      [frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "max_tokens" } }), { stopReason: "max_tokens" }],
      [undefined, { reason: "ACP closed before session/prompt response" }],
    ] as const) {
      const { transport } = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
        ...(frameAfterStart ? [frameAfterStart] : []),
      ], Boolean(frameAfterStart));
      const session = await transport.start(acpRequest);
      const collected = await collectPrompt(session);
      expect(collected).toMatchObject([{ type: "raw", sessionId: "s", metadata: expected.stopReason
        ? { terminal: true, stopReason: expected.stopReason }
        : { terminal: true } }]);
      if (!expected.stopReason) expect(typeof collected[0].metadata?.transportError).toBe("string");
    }
  });

  test("Codex ACP systemError overrides end_turn without trusting ordinary text or replayed diagnostics", async () => {
    const info = (sessionId: string) => frame({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId, update: { sessionUpdate: "session_info_update", _meta: { codex: { threadStatus: { type: "systemError" } } } },
    } });
    const chunk = (text: string) => frame({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    } });
    const missing = [chunk("Missing environment variable: "), chunk("`OPENAI_API_KEY`.\n")];
    const run = async (updates: Uint8Array[], beforePrompt: Uint8Array[] = [], stopReason = "end_turn") => {
      const { transport, writes } = terminalFixture([
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        ...beforePrompt,
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
        ...updates,
        frame({ jsonrpc: "2.0", id: 3, result: { stopReason, usage: null, _meta: { quota: { token_count: null, model_usage: [] }, private: "fixture-secret" } } }),
      ], true, officialHarness("codex")!);
      const events = await collectPrompt(await transport.start({ ...acpRequest, model: "default", continueTruncatedText: true }));
      expect(writes.filter(item => item.method === "session/prompt")).toHaveLength(1);
      const terminal = events.at(-1)!;
      expect(harnessEventTerminal(terminal)).toBe(true);
      return terminal;
    };
    for (const updates of [[info("s"), ...missing], [...missing, info("s")]]) {
      const terminal = await run(updates);
      expect(harnessEventOfficialFailure(terminal)).toBe(true);
      expect(terminal.metadata?.stopReason).toBe("end_turn");
      expect(harnessFailurePayload(terminal)).toBe("codex-acp-missing-openai-api-key");
    }
    expect(harnessFailurePayload(await run([info("s"), chunk("fixture-secret")]))).toBe("codex-acp-system-error");
    expect(harnessFailurePayload(await run([info("s"), chunk("partial")], [], "max_tokens"))).toBe("codex-acp-system-error");
    expect(harnessEventOfficialFailure(await run([...missing, info("other")], [info("s")]))).toBe(false);
  });

  test("keeps an exhausted ACP reconnect from becoming a successful reply", async () => {
    const { transport } = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "session_info_update", _meta: { codex: {
          error: { message: "Reconnecting... 5/5", additionalDetails: "unexpected status 503 Service Unavailable: overloaded", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } },
        } } },
      } }),
      frame({ jsonrpc: "2.0", method: "session/update", params: {
        sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "stream disconnected before completion" } },
      } }),
      frame({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } }),
    ], true);
    const events = await collectPrompt(await transport.start(acpRequest));
    expect(events.some((event) => event.type === "raw" && typeof event.metadata?.transportError === "string"
      && event.metadata.transportError.includes("503"))).toBe(true);
    expect(events.some((event) => event.type === "text.delta")).toBe(false);
    const terminal = events.at(-1);
    expect(terminal?.type).toBe("raw");
    expect(terminal?.metadata?.terminal).toBe(true);
    expect(typeof terminal?.metadata?.transportError).toBe("string");
    expect(String(terminal?.metadata?.transportError)).toContain("503");
  });

  test("passes an oversized unterminated ACP frame to the protocol parser", async () => {
    const { transport, killed } = terminalFixture([
      frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      new Uint8Array(768 * 1024).fill(65),
      new Uint8Array(512 * 1024).fill(65),
    ], false);
    const session = await transport.start(acpRequest);
    expect(await collectPrompt(session)).toMatchObject([{ type: "raw", sessionId: "s", metadata: { terminal: true, transportError: "Invalid ACP JSON-RPC message" } }]);
    expect(killed()).toBe(true);
  });

  test("passes the requested managed network and material files to official transports", async () => {
    const materialFiles = { outputDirectory: "/stage/outputs", inputs: [{ index: 1, source: "/stage/inputs/1" }] };
    let observed: { network?: string; image?: string; materialFiles?: HarnessSessionRequest["materialFiles"] } | undefined;
    const body = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: { sessionId: "s-egress" } }),
      JSON.stringify({ method: "session/complete", params: { sessionId: "s-egress" } }),
    ].join("\n") + "\n";
    const transport = new AcpTransport(officialHarness("kimi-code")!, (_argv, options) => {
      observed = { network: options.network, image: options.containerImage, materialFiles: options.materialFiles };
      return {
        stdout: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(body)); controller.close(); } }),
        stdin: { write() {}, end() {} },
        kill() {},
      };
    });
    const containerImage = "registry.example/harness@sha256:" + "a".repeat(64);
    const request = { ...acpRequest, network: "egress" as const, containerImage, materialFiles };
    const session = await transport.start(request);
    for await (const _event of session.events()) { /* drain */ }
    const expected = { network: "egress", image: containerImage, materialFiles };
    expect(observed).toEqual(expected);
    await session.close();
    observed = undefined;
    const cli = new OfficialCliTransport(officialHarness("codex")!, (_argv, options) => {
      observed = { network: options.network, image: options.containerImage, materialFiles: options.materialFiles };
      return { stdout: new ReadableStream({ start(controller) { controller.close(); } }), kill() {} };
    });
    await (await cli.start(request)).close();
    expect(observed).toEqual(expected);
  });

  test("gives Codex ACP a writable root only for a mounted Operator output directory", async () => {
    const containerImage = "registry.example/harness@sha256:" + "a".repeat(64);
    const materialFiles = { outputDirectory: "/stage/outputs", inputs: [] };
    const request = { ...acpRequest, containerImage, materialFiles, operatorWritableWorkspace: true };
    for (const [definition, launch, expected] of [
      [officialHarness("codex")!, request, ["/mao/outputs"]],
      [officialHarness("codex")!, { ...request, materialFiles: undefined }, undefined],
      [officialHarness("codex")!, { ...request, trustedForeman: true }, undefined],
      [officialHarness("codex")!, { ...request, containerImage: undefined }, undefined],
      [acpDefinition, request, undefined],
    ] as const) {
      const writes: Array<{ method: string; params?: { additionalDirectories?: string[] } }> = [];
      const body = [
        frame({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }),
        frame({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } }),
      ];
      const transport = new AcpTransport(definition, () => ({
        stdout: new ReadableStream({ start(controller) { body.forEach((line) => controller.enqueue(line)); controller.close(); } }),
        stdin: { write(data) { writes.push(JSON.parse(new TextDecoder().decode(data))); } },
        kill() {},
      }));
      await (await transport.start(launch)).close();
      expect(writes.find(({ method }) => method === "session/new")?.params?.additionalDirectories).toEqual(expected);
    }
  });
});

test("uses the official Kimi Coding endpoint when a Coding key has no custom base URL", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-kimi-default-endpoint-"));
  const inspect = [
    "const source = await Bun.file(process.env.KIMI_CODE_HOME + '/config.toml').text();",
    "console.log(source.split('\\n').find(line => line.startsWith('base_url =')) ?? '');",
  ].join("\n");
  try {
    const child = await spawnOfficialProcess(["kimi", "--model", "kimi-code/k3", "acp"], {
      cwd: root, env: { KIMI_API_KEY: "fixture-only" }, stdout: "pipe",
      localLaunch: [Bun.argv[0], "-e", inspect, "--"],
    });
    try {
      expect((await new Response(child.stdout).text()).trim()).toBe('base_url = "https://api.kimi.com/coding/v1"');
      expect(await child.exited).toBe(0);
    } finally { await child.kill(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
