import assert from "node:assert/strict";
import { AcpTransport } from "../../src/acp";
import {
  harnessCatalog, harnessEventOfficialFailure, harnessEventTerminal, harnessEventTransportFailure, officialHarness,
  type HarnessEvent, type HarnessSessionRequest, type OfficialHarnessName,
} from "../../src/harness";
import { HarnessTurn } from "../../src/harness-turn";
import { verifyHarness } from "../../src/harness-verification";
import { defaultPlatformSettings } from "../../src/platform-settings";
import { replay } from "./replay";

type Role = "foreman" | "operator";
type Replay = ReturnType<typeof replay>;
type Handler = Parameters<typeof replay>[1];
const image = "matrix.invalid/harness@sha256:" + "a".repeat(64);
const baseUrl = "https://provider.invalid/v1";
const basicMethods = ["initialize", "session/new", "session/prompt"];

// Independent expectations for the pinned image. Never look up a host executable.
const adapters: Record<OfficialHarnessName, { command: string[]; credential: string; endpoint: string }> = {
  "claude-code": { command: ["claude-agent-acp"], credential: "ANTHROPIC_API_KEY", endpoint: "ANTHROPIC_BASE_URL" },
  codex: { command: ["codex-acp"], credential: "OPENAI_API_KEY", endpoint: "OPENAI_BASE_URL" },
  "deepseek-harness": { command: ["dsh-acp"], credential: "DEEPSEEK_API_KEY", endpoint: "DEEPSEEK_BASE_URL" },
  "kimi-code": { command: ["kimi"], credential: "KIMI_API_KEY", endpoint: "KIMI_CODE_BASE_URL" },
  zcode: { command: ["zcode-acp-server"], credential: "OPENAI_API_KEY", endpoint: "MAO_ZCODE_BASE_URL" },
  pi: { command: ["openma-pi-acp"], credential: "OPENAI_API_KEY", endpoint: "MAO_PI_BASE_URL" },
  "qwen-code": { command: ["qwen", "--acp"], credential: "OPENAI_API_KEY", endpoint: "OPENAI_BASE_URL" },
  "antigravity-cli": { command: ["agy", "acp"], credential: "GEMINI_API_KEY", endpoint: "GOOGLE_GEMINI_BASE_URL" },
};

function checkLaunch(sim: Replay, runtime: OfficialHarnessName, role: Role, methods: string[], interrupted = false, container = true) {
  sim.check(interrupted);
  assert.equal(sim.launches.length, 1);
  const { argv, options, killed } = sim.launches[0];
  assert.equal(killed, true);
  assert.equal(options.runtimeId, runtime);
  assert.equal(options.trustedForeman, role === "foreman" && container);
  assert.equal(options.containerImage, container ? image : undefined);
  assert.equal(options.zcodeModel, runtime === "zcode" ? "fixture" : undefined);
  const command = [...adapters[runtime].command];
  if (runtime === "kimi-code") command.push("--model", "fixture", ...(role === "foreman" ? ["--auto"] : []), "acp");
  assert.deepEqual(argv, command);
  assert.deepEqual(sim.calls.map(call => call.method ?? "response"), methods);
}

function select(id: string, currentValue: string, choices: string[]) {
  return { id, category: id, currentValue, type: "select", options: choices.map(value => ({ value })) };
}

async function credentials(runtime: OfficialHarnessName, role: Role) {
  // Pi's private provider file cannot be bind-mounted by the macOS client.
  const container = runtime !== "pi" || process.platform === "win32" || process.platform === "linux";
  const fakeKey = "matrix-only-" + runtime + "-" + role;
  const secretRef = "vault://fixture/" + role;
  for (const response of ["text", "record", "error"]) {
    const sim = replay(runtime, async (rpc, ctx) => {
      if (rpc.method === "session/new") {
        ctx.reply({ sessionId: ctx.sessionId, configOptions: [
          select("model", "fixture", ["fixture"]), select("mode", "agent", ["agent", "plan"]),
        ] });
        return true;
      }
      if (rpc.method === "session/prompt") {
        if (response === "error") {
          ctx.send({ id: rpc.id, error: { code: -32603, message: "Credential rejected: " + fakeKey } });
          return true;
        }
        if (response === "record") ctx.send({ method: "mao.record", params: { sessionId: ctx.sessionId, kind: "report" } });
        ctx.text("MAO-OK");
        ctx.finish();
        return true;
      }
    });
    const result = await verifyHarness({
      id: role + ":" + runtime, runtime, role, model: "fixture", mode: "session",
      image: container ? image : undefined, executionMode: container ? "trusted_container" : "native_host",
      baseUrl, secretRef, updatedAt: "2026-01-01T00:00:00Z",
    }, {
      acpSpawn: sim.acpSpawn, spawn: () => { throw new Error("Unexpected CLI launch"); },
      ensureRuntime: async () => {}, signal: new AbortController().signal,
      readSecret: async ref => { assert.equal(ref, secretRef); return fakeKey; },
    });
    checkLaunch(sim, runtime, role, basicMethods, false, container);
    const { argv, options: { env } } = sim.launches[0];
    assert.equal(env[adapters[runtime].credential], fakeKey);
    assert.equal(env[adapters[runtime].endpoint], baseUrl);
    assert.equal(JSON.stringify([argv, sim.calls, result]).includes(fakeKey), false);
    if (runtime === "codex") {
      const provider = JSON.parse(env.CODEX_CONFIG).model_providers.mao_openai;
      assert.equal(provider.base_url, baseUrl);
      assert.equal(provider.env_key, "OPENAI_API_KEY");
    }
    assert.equal(result.state, response === "text" ? "verified" : "failed");
    assert.equal(result.responseKind, response === "error" ? "empty" : response);
    if (response === "error") assert.equal(result.reasonCode, "SESSION_FAILED");
    else if (response === "record") assert.equal(result.reasonCode, "TEXT_ONLY_REQUIRED");
    else assert.equal(result.responseText, "MAO-OK");
  }
}

export async function runCommon(runtime: OfficialHarnessName, role: Role, scenario: string): Promise<void> {
  const definition = officialHarness(runtime)!;
  const request: HarnessSessionRequest = {
    task: "matrix-task", contract: role + "-contract", model: "fixture", cwd: process.env.FACTORY_ROOT!,
    containerImage: image, network: "none", trustedForeman: role === "foreman",
    ...(role === "foreman" ? { nativeToolPassthrough: true } : { operatorPermissionActive: () => true }),
  };
  const check = (sim: Replay, methods = basicMethods) =>
    checkLaunch(sim, runtime, role, methods, scenario === "disconnect" || scenario === "cancel");
  async function run(handler: Handler, patch: Partial<HarnessSessionRequest> = {}, methods = basicMethods) {
    const sim = replay(runtime, handler);
    const session = await new AcpTransport(definition, sim.acpSpawn).start({ ...request, ...patch });
    const events: HarnessEvent[] = [];
    try {
      for await (const event of session.events()) events.push(event);
    } finally { await session.close(); }
    check(sim, methods);
    assert.equal(events.filter(harnessEventTerminal).length, 1);
    const terminal = events.at(-1)!;
    assert.ok(harnessEventTerminal(terminal));
    assert.ok(events.every(event => event.sessionId === session.id));
    return { sim, events, terminal };
  }
  async function reject(handler: Handler, patch: Partial<HarnessSessionRequest>, reason: RegExp, methods = basicMethods.slice(0, 2)) {
    const sim = replay(runtime, handler);
    await assert.rejects(new AcpTransport(definition, sim.acpSpawn).start({ ...request, ...patch }), reason);
    check(sim, methods);
  }

  switch (scenario) {
    case "initialize": {
      const settings = defaultPlatformSettings({});
      const entry = harnessCatalog([], settings).find(item => item.id === runtime)!;
      assert.equal(entry.enabled, runtime === "codex");
      assert.ok(entry.roles.includes(role));
      assert.deepEqual(entry.capabilities, { stream: true, resume: runtime !== "qwen-code" });
      assert.equal(definition.transportPreference, "acp");
      const { sim, terminal } = await run(async (rpc, ctx) => {
        if (rpc.method === "session/prompt") { ctx.finish(); return true; }
      });
      const [init, create, prompt] = sim.calls;
      assert.equal(init.params.protocolVersion, 1);
      assert.deepEqual(init.params.clientCapabilities, runtime === "antigravity-cli" ? {}
        : runtime === "claude-code" ? { subagents: {}, session: { cursors: {}, promptSuggestions: {} } } : { subagents: {} });
      assert.deepEqual(create.params, { cwd: "/tmp", ...(runtime === "codex" ? { mcpServers: [] } : {}) });
      assert.equal(prompt.params.sessionId, sim.launches[0].sessionId);
      assert.ok(prompt.params.prompt[0].text.endsWith(request.contract + "\n\n" + request.task));
      assert.equal(terminal.metadata?.stopReason, "end_turn");
      await reject(async (rpc, ctx) => {
        if (rpc.method === "initialize") { ctx.reply({ protocolVersion: 0 }); return true; }
      }, {}, /protocol version 1/, ["initialize"]);
      return;
    }
    case "credentials": return credentials(runtime, role);
    case "model":
    case "thinking": {
      const thinking = scenario === "thinking";
      const id = thinking ? "reasoning_effort" : "model";
      const selected = thinking ? "high" : "fixture";
      const patch = thinking ? { thinkingEffort: selected, requireExecutionParameters: true } : { requireModelSelection: true };
      const options = (current: string) => [select(id, current, ["default", selected])];
      const handler = (confirm: boolean): Handler => async (rpc, ctx) => {
        if (rpc.method === "session/new") {
          ctx.reply({ sessionId: ctx.sessionId, configOptions: options("default") });
          return true;
        }
        if (rpc.method === "session/set_config_option") {
          ctx.reply({ configOptions: options(confirm ? selected : "default") });
          return true;
        }
        if (rpc.method === "session/prompt") { ctx.finish(); return true; }
      };
      const methods = ["initialize", "session/new", "session/set_config_option", "session/prompt"];
      const { sim, terminal } = await run(handler(true), patch, methods);
      assert.deepEqual(sim.calls[2].params, { sessionId: sim.launches[0].sessionId, configId: id, value: selected });
      assert.equal(terminal.metadata?.stopReason, "end_turn");
      await reject(handler(false), patch, thinking ? /未确认配置 thinking_effort/ : /未确认配置的模型/, methods.slice(0, -1));
      const missing: Handler = async (rpc, ctx) => {
        if (rpc.method === "session/new") { ctx.reply({ sessionId: ctx.sessionId }); return true; }
        if (rpc.method === "session/prompt") { ctx.finish(); return true; }
      };
      // Kimi selects the model on argv even when the agent has no ACP model option.
      if (!thinking && runtime === "kimi-code") await run(missing, patch);
      else await reject(missing, patch, thinking ? /未提供执行参数能力: thinking_effort/ : /未提供 ACP 模型选择/);
      return;
    }
    case "stream":
    case "cancel": {
      let finish!: () => void;
      const sim = replay(runtime, async (rpc, ctx) => {
        if (rpc.method !== "session/prompt") return;
        ctx.send({ method: "session/update", params: { sessionId: "other", update: { text: "foreign" } } });
        ctx.text("首段");
        finish = () => {
          ctx.text("完成\nmao.rec");
          ctx.text('ord {"kind":"report"}\n');
          ctx.finish();
        };
        return true;
      });
      const turn = new HarnessTurn();
      try {
        const session = await turn.start(new AcpTransport(definition, turn.ownProcess(sim.acpSpawn)), request);
        const stream = turn.events(session)[Symbol.asyncIterator]();
        const first = await stream.next();
        assert.equal(first.value?.type, "text.delta");
        assert.equal(first.value?.text, "首段");
        if (scenario === "cancel") {
          const pending = stream.next();
          const interrupted = assert.rejects(pending, /SESSION_CANCELLED/);
          await turn.close();
          await interrupted;
        } else {
          finish();
          const rest: HarnessEvent[] = [];
          for (let next = await stream.next(); !next.done; next = await stream.next()) rest.push(next.value);
          assert.deepEqual(rest.map(event => event.type), ["text.delta", "record", "raw"]);
          assert.equal(rest[0].text, "完成\n");
          assert.equal(rest[1].metadata?.kind, "report");
          assert.equal(rest[2].metadata?.stopReason, "end_turn");
        }
      } finally { await turn.close(); }
      check(sim);
      return;
    }
    case "tools": {
      const toolCall = { kind: "read", toolCallId: "read-one", rawInput: { path: "/workspace/input.txt" } };
      const { sim, events, terminal } = await run(async (rpc, ctx) => {
        if (rpc.method === "session/prompt") {
          ctx.send({ method: "session/request_permission", id: "grant", params: {
            sessionId: ctx.sessionId, toolCall, options: [
              { kind: "allow_always", optionId: "all" }, { kind: "allow_once", optionId: "once" },
            ],
          } });
          return true;
        }
        if (rpc.id === "grant" && !rpc.method) {
          assert.deepEqual(rpc.result, { outcome: { outcome: "selected", optionId: "once" } });
          for (const [sessionUpdate, status] of [["tool_call", "in_progress"], ["tool_call_update", "completed"]]) {
            ctx.send({ method: "session/update", params: { sessionId: ctx.sessionId, update: { ...toolCall, sessionUpdate, status } } });
          }
          ctx.text("read complete");
          ctx.finish("max_tokens");
          return true;
        }
      }, { continueTruncatedText: true }, [...basicMethods, "response"]);
      assert.equal(sim.calls[3].id, "grant");
      assert.deepEqual(events.map(event => event.type), ["tool.started", "tool.finished", "text.delta", "raw"]);
      assert.ok(harnessEventOfficialFailure(terminal));
      assert.equal(terminal.metadata?.outcome, "truncated");
      return;
    }
    case "resume": {
      const patch = { resumeId: "checkpoint", requireSessionResume: true };
      assert.equal(definition.supportsResume, runtime !== "qwen-code");
      await reject(async (rpc, ctx) => {
        if (rpc.method === "initialize") { ctx.reply({ protocolVersion: 1 }); return true; }
      }, patch, /operator-session-resume-unavailable/, ["initialize"]);
      if (!definition.supportsResume) return;
      const { sim, events, terminal } = await run(async (rpc, ctx) => {
        if (rpc.method === "initialize") {
          ctx.reply({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } });
          return true;
        }
        if (rpc.method === "session/resume") {
          ctx.text("old");
          ctx.reply({ sessionId: patch.resumeId });
          return true;
        }
        if (rpc.method === "session/prompt") {
          ctx.text("current");
          ctx.finish();
          return true;
        }
      }, patch, ["initialize", "session/resume", "session/prompt"]);
      assert.equal(sim.calls[1].params.sessionId, patch.resumeId);
      assert.equal(sim.calls[2].params.sessionId, patch.resumeId);
      assert.equal(terminal.metadata?.stopReason, "end_turn");
      assert.deepEqual(events.filter(event => event.type === "text.delta").map(event => event.text), ["current"]);
      return;
    }
    case "disconnect": {
      const { events, terminal } = await run(async (rpc, ctx) => {
        if (rpc.method === "session/prompt") {
          ctx.text('{"type":"mao.record","kind":"unconfirmed"}');
          ctx.end();
          return true;
        }
      }, { continueTruncatedText: true });
      assert.deepEqual(events.map(event => event.type), ["text.delta", "raw"]);
      assert.ok(harnessEventTransportFailure(terminal));
      assert.equal(terminal.metadata?.reason, "ACP closed before session/prompt response");
      return;
    }
    case "terminal": {
      for (const [reason, outcome] of [
        ["end_turn", undefined], ["cancelled", "interrupted"], ["refusal", "refused"], ["max_tokens", "truncated"],
        ["unexpected", "invalid"], [undefined, "invalid"],
      ] as const) {
        const { terminal } = await run(async (rpc, ctx) => {
          if (rpc.method === "session/prompt") {
            ctx.text("result");
            if (reason) ctx.finish(reason);
            else ctx.reply({});
            return true;
          }
        });
        assert.equal(harnessEventTransportFailure(terminal), false);
        assert.equal(harnessEventOfficialFailure(terminal), reason !== "end_turn");
        assert.equal(terminal.metadata?.outcome, outcome);
        assert.equal(terminal.metadata?.stopReason, reason);
      }
      for (const retryReason of ["end_turn", "max_tokens"]) {
        let count = 0;
        const { sim, terminal } = await run(async (rpc, ctx) => {
          if (rpc.method !== "session/prompt") return;
          ctx.text(++count === 1 ? "first" : "second");
          ctx.finish(count === 1 ? "max_tokens" : retryReason);
          return true;
        }, { continueTruncatedText: true }, [...basicMethods, "session/prompt"]);
        assert.equal(sim.calls[3].params.sessionId, sim.calls[2].params.sessionId);
        assert.equal(JSON.stringify(sim.calls[3].params).includes(request.task), false);
        assert.equal(terminal.metadata?.stopReason, retryReason);
        assert.equal(harnessEventOfficialFailure(terminal), retryReason === "max_tokens");
      }
      return;
    }
    default: assert.fail("Unknown Harness scenario " + scenario);
  }
}
