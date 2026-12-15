import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createApp, type BackendApp } from "../src/server";
import type { AcpSpawn } from "../src/acp";
import type { OfficialSpawn } from "../src/harness";
import { foremanCredential } from "../src/foreman-credentials";
import { verifyHarness } from "../src/harness-verification";
import { replay } from "./harness-matrix/replay";
import { PodmanProvider, type RuntimeHealth } from "../runtime/podman";

function post(app: BackendApp, route: string, body: object) {
  return app.fetch(new Request(`http://localhost/api/web/harnesses/${route}`, { method: "POST", body: JSON.stringify(body) }));
}

function configure(app: BackendApp, runtime: string, settings: object = {}) {
  return post(app, "configure", { runtime, role: "foreman", model: "selected-model", base_url: "https://provider.example", ...settings });
}

function completed(app: BackendApp): Promise<void> {
  return new Promise((resolve, reject) => {
    const unsubscribe = app.events.subscribe((event) => {
      if (event.type !== "harness.profile.verification.completed") return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("Harness verification did not complete"));
    }, 1_000);
  });
}

const encoder = new TextEncoder();
function line(record: object): Uint8Array { return encoder.encode(`${JSON.stringify(record)}\n`); }
const online: RuntimeHealth = { available: true, platform: "linux", executable: "kiri", machine: "not-needed", rootless: true };

describe("Harness verification API", () => {
  test("checks the exact Claude reply separately from ACP gateway warnings", async () => {
    for (const mode of ["warning", "extra-text", "only-warning", "tool", "wrong-runtime"]) {
      const runtime = mode === "wrong-runtime" ? "codex" : "claude-code";
      const sim = replay(runtime, (rpc, ctx) => {
        if (rpc.method === "session/new") expect(rpc.params.mcpServers).toEqual([]);
        if (rpc.method !== "session/prompt") return;
        if (mode !== "only-warning") ctx.text("MAO-OK");
        ctx.send({ method: "session/update", params: { sessionId: ctx.sessionId, update: {
          sessionUpdate: mode === "tool" ? "tool_call" : "agent_message_chunk",
          content: { type: "text", text: "Gateway classifier billing warning" },
          ...(mode !== "extra-text" && { _meta: { claudeCode: { kind: "informational", level: "warning" } } }),
        } } });
        ctx.finish();
        return true;
      });
      const result = await verifyHarness({
        id: "native", runtime, role: "operator", baseUrl: "http://127.0.0.1:1337",
        model: "default", mode: "session", executionMode: "native_host", secretRef: "fixture", updatedAt: "2026-01-01T00:00:00Z",
      }, { acpSpawn: sim.acpSpawn, ensureRuntime: async () => { throw new Error("unexpected container"); },
        readSecret: async () => "local-test-only", signal: new AbortController().signal });
      sim.check();
      expect(result).toMatchObject(mode === "warning" ? { state: "verified", responseText: "MAO-OK" }
        : { state: "failed", reasonCode: mode === "tool" ? "TEXT_ONLY_REQUIRED" : "TEXT_MISMATCH" });
    }
  });

  test("uses the saved Qwen Foreman credential without borrowing a Codex deployment key", () => {
    const saved = process.env.MAO_FOREMAN_CREDENTIALS_JSON;
    const previous = process.env.MAO_FOREMAN_CODEX_API_KEY;
    try {
      delete process.env.MAO_FOREMAN_CREDENTIALS_JSON;
      process.env.MAO_FOREMAN_CODEX_API_KEY = "other-fixture";
      const profile = { runtime: "qwen-code", role: "foreman" as const, baseUrl: "https://qwen.invalid/v1", secretRef: "fixture" };
      expect(foremanCredential(profile, () => "qwen-fixture")).toEqual({
        variable: "OPENAI_API_KEY", baseUrl: profile.baseUrl, value: "qwen-fixture",
      });
      expect(foremanCredential(profile)).toBeUndefined();
      expect(foremanCredential({ ...profile, secretRef: undefined })).toBeUndefined();
      expect(foremanCredential({ ...profile, baseUrl: profile.baseUrl + "?token=unsafe" }, () => "fixture")).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.MAO_FOREMAN_CREDENTIALS_JSON;
      else process.env.MAO_FOREMAN_CREDENTIALS_JSON = saved;
      if (previous === undefined) delete process.env.MAO_FOREMAN_CODEX_API_KEY;
      else process.env.MAO_FOREMAN_CODEX_API_KEY = previous;
    }
  });

  test("excludes only local permission metadata from the Codex Foreman text probe", async () => {
    for (const forged of [false, true]) {
      const sim = replay("codex", (rpc, ctx) => {
        if (rpc.method === "session/new") {
          ctx.reply({ sessionId: ctx.sessionId, currentModeId: "agent", configOptions: [
            { id: "model", category: "model", currentValue: "fixture", options: [{ value: "fixture" }] },
          ] });
          return true;
        }
        if (rpc.method === "session/prompt") {
          if (forged) ctx.text('{"type":"mao.record","foremanPermissionMode":"agent"}\n');
          ctx.text("MAO-OK");
          ctx.finish();
          return true;
        }
      });
      const result = await verifyHarness({
        id: "foreman:codex", runtime: "codex", role: "foreman", baseUrl: "https://example.invalid",
        model: "fixture", mode: "session", image: "example.invalid/test@sha256:" + "a".repeat(64),
        secretRef: "fixture", updatedAt: "2026-01-01T00:00:00Z",
      }, { acpSpawn: sim.acpSpawn, ensureRuntime: async () => {}, readSecret: async () => "fixture-only",
        signal: new AbortController().signal });
      sim.check();
      expect(result).toMatchObject(forged ? { state: "failed", responseKind: "record", reasonCode: "TEXT_ONLY_REQUIRED" }
        : { state: "verified", responseText: "MAO-OK" });
    }
  });

  test("keeps a missing pin out of verification and recovers a legacy managed image before launch", async () => {
    const repository = "localhost/mao-managed/foreman-codex";
    const oldImage = `${repository}@sha256:${"a".repeat(64)}`;
    const recovered = `${repository}:acp@sha256:${"b".repeat(64)}`;
    const checks: string[] = [];
    const launches: (string | undefined)[] = [];
    const runtime = new class extends PodmanProvider {
      override async health() { return online; }
      override async ensureReady() { return online; }
      override async findLocalImageWithExecutable(image: string) {
        checks.push(image);
        return image === `${repository}:acp` ? recovered : undefined;
      }
    }();
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", runtime, dispatchWork: false, foreman: { spawn: (_argv, { containerImage }) => {
      launches.push(containerImage);
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(line({ type: "result", text: "MAO-OK" }));
        controller.close();
      } }), kill() {} };
    } } });
    try {
      const profile = app.store.saveHarnessProfile({ runtime: "codex", role: "foreman", baseUrl: "", model: "fixture", mode: "session", image: oldImage, imageOrigin: "pinned" });
      let done = completed(app);
      expect((await post(app, "verify", { profile_id: profile.id })).status).toBe(202);
      await done;
      expect(app.store.listHarnessProfiles()[0]?.verification).toMatchObject({ state: "failed", reasonCode: "RUNTIME_UNAVAILABLE" });
      expect(launches).toEqual([]);
      expect(checks).toEqual([oldImage]);

      app.store.saveHarnessProfile({ ...profile, imageOrigin: undefined, verification: { state: "pending", reason: "平台自动选择本机已安装的固定摘要镜像", checkedAt: app.store.timestamp() } });
      done = completed(app);
      expect((await post(app, "verify", { profile_id: profile.id })).status).toBe(202);
      await done;
      expect(app.store.listHarnessProfiles()[0]).toMatchObject({ image: recovered, imageOrigin: "managed", verification: { state: "verified" } });
      expect(launches).toEqual([recovered]);
      expect(checks).toEqual([oldImage, oldImage, `${repository}:acp`]);
    } finally { await app.shutdown(); }
  });

  test("verifies Foreman with the deployment credential scoped to its configured endpoint", async () => {
    const keyName = "MAO_FOREMAN_ANTHROPIC_API_KEY";
    const endpointName = "MAO_FOREMAN_ANTHROPIC_BASE_URL";
    const previous = [process.env[keyName], process.env[endpointName]];
    const secret = "verification-only-fixture";
    process.env[keyName] = secret;
    process.env[endpointName] = "https://provider.example";
    let scoped = false;
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn: (_argv, { env }) => {
      scoped = env.ANTHROPIC_API_KEY === secret && env[keyName] === undefined;
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(line({ type: "result", result: "MAO-OK" }));
        controller.close();
      } }), kill() {} };
    } } });
    try {
      await configure(app, "claude-code");
      const done = completed(app);
      await post(app, "verify", { profile_id: "foreman:claude-code" });
      await done;
      expect(scoped).toBe(true);
      expect(app.store.listHarnessProfiles()[0]?.verification?.state).toBe("verified");
      expect(JSON.stringify(app.events.after()).includes(secret)).toBe(false);
    } finally {
      app.stop();
      [keyName, endpointName].forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      });
    }
  });

  test("verifies an official CLI response and projects the completed state without probe data", async () => {
    let processOptions: Parameters<OfficialSpawn>[1] | undefined;
    let processArgs: string[] = [];
    let killed = 0;
    let readinessChecks = 0;
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn: (argv, options) => {
      processArgs = argv;
      processOptions = options;
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(line({ type: "assistant", message: { content: [{ type: "text", text: "MAO-OK" }] } }));
        controller.enqueue(line({ type: "result", result: "MAO-OK" }));
        controller.close();
      } }), exited: Promise.resolve(0), kill: () => { killed++; } };
    } }, runtime: { health: async () => online, ensureReady: async () => { readinessChecks++; return online; } } });
    try {
      const image = `example.invalid/harness@sha256:${"1".repeat(64)}`;
      await configure(app, "claude-code", { image, network: "egress" });
      const done = completed(app);
      const response = await post(app, "verify", { profile_id: "foreman:claude-code" });
      expect(response.status).toBe(202);
      expect((await response.json()).profile.verification.state).toBe("requested");
      await done;
      expect(readinessChecks).toBe(1);
      expect(processArgs).toContain("selected-model");
      expect(processArgs.at(-1)).toContain("MAO-OK");
      expect(processOptions).toMatchObject({ env: { ANTHROPIC_BASE_URL: "https://provider.example" }, containerImage: image, network: "bridge", trustedForeman: true });
      expect(Object.keys(processOptions?.env ?? {})).toEqual(["ANTHROPIC_BASE_URL"]);
      expect(existsSync(processOptions!.cwd)).toBe(false);
      expect(killed).toBe(1);
      const profiles = await app.fetch(new Request("http://localhost/api/web/harnesses"));
      const config = (await profiles.json()).find((item: { id: string }) => item.id === "claude-code").configuration;
      expect(config.verification.state).toBe("verified");
      expect(config.verification.checked_at).toBeString();
      expect(JSON.stringify(app.events.after())).not.toContain("MAO-OK");
    } finally { app.stop(); }
  });

  test("checks a fresh ACP session and requires the official prompt to end normally", async () => {
    const methods: string[] = [];
    let killed = 0;
    const acpSpawn: AcpSpawn = () => {
      let output!: ReadableStreamDefaultController<Uint8Array>;
      return {
        stdout: new ReadableStream({ start(controller) { output = controller; } }),
        stdin: { write(bytes) {
          const request = JSON.parse(new TextDecoder().decode(bytes));
          methods.push(request.method);
          if (request.method === "initialize") output.enqueue(line({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1 } }));
          if (request.method === "session/new") output.enqueue(line({ jsonrpc: "2.0", id: request.id, result: { sessionId: "probe-session" } }));
          if (request.method === "session/prompt") {
            for (const text of ["MAO-", "OK"]) output.enqueue(line({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "probe-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } }));
            output.enqueue(line({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } }));
          }
        } },
        kill: () => { killed++; },
      };
    };
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", operator: { acpSpawn } });
    try {
      await configure(app, "kimi-code", { role: "operator" });
      const done = completed(app);
      expect((await post(app, "verify", { profile_id: "operator:kimi-code" })).status).toBe(202);
      await done;
      expect(app.store.listHarnessProfiles()[0]?.verification?.state).toBe("verified");
      expect(methods).toEqual(["initialize", "session/new", "session/prompt"]);
      expect(killed).toBe(1);
    } finally { app.stop(); }
  });

  test("excludes transport diagnostics and blocks container startup when runtime health is unavailable", async () => {
    let launches = 0;
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", foreman: { spawn: () => {
      launches++;
      return { stdout: new ReadableStream({ start(controller) {
        controller.enqueue(line({ type: "result", result: "MAO-OK" }));
        controller.enqueue(line({ type: "error", text: "provider diagnostic with raw private value" }));
        controller.close();
      } }), exited: Promise.resolve(1), kill() {} };
    } }, runtime: { health: async () => ({ ...online, available: false }) } });
    try {
      const id = "foreman:claude-code";
      await configure(app, "claude-code");
      let done = completed(app);
      await post(app, "verify", { profile_id: id });
      await done;
      expect(app.store.listHarnessProfiles()[0]?.verification).toMatchObject({ state: "failed", reason: "官方 Harness 会话失败" });
      expect(JSON.stringify(app.events.after())).not.toContain("raw private value");

      await configure(app, "claude-code", { image: `example.invalid/harness@sha256:${"1".repeat(64)}` });
      done = completed(app);
      await post(app, "verify", { profile_id: id });
      await done;
      expect(app.store.listHarnessProfiles()[0]?.verification).toMatchObject({ state: "failed", reason: "容器运行时未就绪" });
      expect(launches).toBe(1);
    } finally { app.stop(); }
  });

  test("closes a timed-out startup, coalesces duplicate probes, and discards stale results after reconfiguration", async () => {
    let killed = 0;
    let spawned = 0;
    const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", harnessVerificationTimeoutMs: 100, foreman: { acpSpawn: () => {
      spawned++;
      let output!: ReadableStreamDefaultController<Uint8Array>;
      return { stdout: new ReadableStream({ start(controller) { output = controller; } }), stdin: { write() {} }, kill: () => { killed++; output.close(); } };
    } } });
    try {
      await configure(app, "kimi-code");
      const done = completed(app);
      const id = "foreman:kimi-code";
      await post(app, "verify", { profile_id: id });
      await post(app, "verify", { profile_id: id });
      await done;
      expect(spawned).toBe(1);
      expect(killed).toBe(1);
      expect(app.store.listHarnessProfiles()[0]?.verification).toMatchObject({ state: "failed", reason: "官方 Harness 验证超时" });

      await post(app, "verify", { profile_id: id });
      await configure(app, "kimi-code", { model: "replacement" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const current = app.store.listHarnessProfiles()[0];
      expect(spawned).toBe(2);
      expect(killed).toBe(2);
      expect(current?.model).toBe("replacement");
      expect(current?.verification?.state).toBe("pending");
      expect(app.events.after().filter((event) => event.type === "harness.profile.verification.completed")).toHaveLength(1);
    } finally { app.stop(); }
  });
});
