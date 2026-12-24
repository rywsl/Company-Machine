import { expect, test } from "bun:test";
import { AcpTransport } from "../src/acp";
import { harnessEndpointEnv, harnessPrompt, officialHarness, officialHarnesses, perceptionContextTailMarker, type HarnessSessionRequest } from "../src/harness";
import { replay } from "./harness-matrix/replay";

const endpoint = "https://upstream.invalid/v1";
const request: HarnessSessionRequest = {
  contract: "test", task: "synthetic", cwd: "/tmp", containerImage: "fixture", model: "provider/next-v42",
  requireModelSelection: true, egressBaseUrl: endpoint,
};

async function finish(session: Awaited<ReturnType<AcpTransport["start"]>>) {
  try {
    const events = [];
    for await (const event of session.events()) events.push(event);
    expect(events.at(-1)?.metadata?.stopReason).toBe("end_turn");
  } finally { await session.close(); }
}

test("seeds the requested upstream model before ACP startup for every official Harness", async () => {
  for (const def of officialHarnesses()) {
    const model = def.id === "codex" ? "gpt-6.3-astra" : request.model;
    const sim = replay(def.id, (rpc, ctx) => {
      if (rpc.method === "session/new") {
        ctx.reply({ sessionId: ctx.sessionId, configOptions: [
          { id: "model", category: "model", type: "select", currentValue: model, options: [{ value: "old" }] },
        ] });
        return true;
      }
      if (rpc.method === "session/prompt") { ctx.finish(); return true; }
    });
    const env = harnessEndpointEnv(def, endpoint);
    const codex = def.id === "codex";
    if (codex) env.CODEX_CONFIG = '{"features":{"example":true},"model":"old"}';
    await finish(await new AcpTransport(def, sim.acpSpawn).start({ ...request, env, model,
      ...(codex ? { thinkingEffort: "high", requireExecutionParameters: true } : {}),
    }));
    sim.check();
    const { argv, options } = sim.launches[0];
    expect(sim.calls.map(c => c.method)).toEqual(["initialize", "session/new", "session/prompt"]);
    switch (def.id) {
      case "codex":
        expect(JSON.parse(options.env.CODEX_CONFIG)).toMatchObject({
          model, model_reasoning_effort: "high", features: { example: true },
          model_providers: { mao_openai: { base_url: endpoint, wire_api: "responses" } },
        });
        expect(JSON.parse(env.CODEX_CONFIG).model).toBe("old");
        break;
      case "claude-code": expect(options.env).toMatchObject({ ANTHROPIC_MODEL: model, ANTHROPIC_CUSTOM_MODEL_OPTION: model }); break;
      case "pi": expect(options.env.PI_ACP_MODEL).toBe(model); break;
      case "qwen-code": expect(options.env.OPENAI_MODEL).toBe(model); break;
      case "deepseek-harness": expect(options.env.DSH_MODEL).toBe(model); break;
      case "antigravity-cli": expect(options.env.MAO_ANTIGRAVITY_MODEL).toBe(model); break;
      case "kimi-code": expect(argv.slice(-3)).toEqual(["--model", model, "acp"]); break;
      case "zcode": expect(options.zcodeModel).toBe(model); break;
    }
  }
});

test("ACP appends optional perception context after an unchanged stable prompt prefix", async () => {
  const sim = replay("pi", (rpc, ctx) => {
    if (rpc.method === "session/new") {
      ctx.reply({ sessionId: ctx.sessionId, configOptions: [] });
      return true;
    }
    if (rpc.method === "session/prompt") { ctx.finish(); return true; }
  });
  const transport = new AcpTransport(officialHarness("pi")!, sim.acpSpawn);
  const contextTail = JSON.stringify({ events: [{ eventId: "wake-event", sequence: 7, type: "FAILED" }] });
  await finish(await transport.start({ ...request, requireModelSelection: false, contextTail }));
  sim.check();
  const prompt = sim.calls.find(call => call.method === "session/prompt")?.params as { prompt?: { type: string; text: string }[] } | undefined;
  const text = prompt?.prompt?.[0]?.text;
  expect(text).toBeDefined();
  const marker = `[${perceptionContextTailMarker}]`;
  const stable = text!.slice(0, text!.indexOf(marker));
  expect(stable).toBe(`${harnessPrompt(request.contract, request.task, request.promptLocale)}\n\n`);
  expect(text!.endsWith(`${contextTail}\n[/${perceptionContextTailMarker}]`)).toBe(true);
});

test("negotiates an unlisted exact upstream ID on new and restored modern and legacy ACP sessions", async () => {
  for (const legacy of [false, true]) for (const resumeId of [undefined, "prior"]) {
    const sim = replay("pi", (rpc, ctx) => {
      const option = { id: "model", type: "select", currentValue: "provider/next", options: [{ value: "provider/next" }] };
      if (rpc.method === "session/new" || rpc.method === "session/load") {
        ctx.reply({ sessionId: ctx.sessionId, ...(legacy ? { models: {
          currentModelId: "old", availableModels: [{ modelId: "old" }],
        } } : { configOptions: [option] }) });
        return true;
      }
      if (rpc.method === "session/set_model") {
        ctx.reply({ models: { currentModelId: request.model } });
        return true;
      }
      if (rpc.method === "session/set_config_option") {
        ctx.send({ method: "session/update", params: { sessionId: ctx.sessionId, update: {
          sessionUpdate: "config_option_update", configOptions: [{ ...option, currentValue: request.model }],
        } } });
        ctx.reply({});
        return true;
      }
      if (rpc.method === "session/prompt") { ctx.finish(); return true; }
    });
    const configurations: string[] = [];
    await finish(await new AcpTransport(officialHarness("pi")!, sim.acpSpawn).start({
      ...request, resumeId, onAcpConfiguration: info => { configurations.push(String(info.model)); },
    }));
    expect(configurations).toEqual([request.model]);
    sim.check();
    expect(sim.calls.map(c => c.method)).toEqual(["initialize", resumeId ? "session/load" : "session/new",
      legacy ? "session/set_model" : "session/set_config_option", "session/prompt"]);
    expect(sim.calls[2].params[legacy ? "modelId" : "value"]).toBe(request.model);
  }
});

test("stops before prompting when ACP rejects or substitutes an upstream model", async () => {
  for (const failure of ["rejected", "substituted", "legacy", "ambiguous", "unconfirmed"]) {
    const sim = replay("qwen-code", (rpc, ctx) => {
      const option = { id: "model", category: "model", currentValue: "old",
        options: failure === "ambiguous" ? [{ value: "one::" + request.model }, { value: "two::" + request.model }] : [] };
      if (rpc.method === "session/new") {
        ctx.reply({ sessionId: ctx.sessionId, ...(failure === "legacy" ? { models: { currentModelId: "old", availableModels: [] } } : { configOptions: [option] }) });
        return true;
      }
      if (rpc.method === "session/set_config_option" || rpc.method === "session/set_model") {
        if (failure === "rejected") ctx.send({ id: rpc.id, error: { code: -32602, message: "unsupported model" } });
        else if (failure === "unconfirmed") ctx.reply({});
        else if (failure === "legacy") ctx.reply({ models: { currentModelId: "old" } });
        else ctx.reply({ configOptions: [option] });
        return true;
      }
    });
    await expect(new AcpTransport(officialHarness("qwen-code")!, sim.acpSpawn).start(request)).rejects
      .toThrow(failure === "rejected" ? "-32602" : failure === "ambiguous" ? "未提供配置的模型" : "未确认配置的模型");
    sim.check();
    expect(sim.calls.map(c => c.method)).not.toContain("session/prompt");
    expect(sim.launches.length).toBe(1);
  }
});
