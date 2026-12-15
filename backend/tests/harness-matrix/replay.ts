import assert from "node:assert/strict";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { AcpSpawn } from "../../src/acp";
import type { OfficialHarnessName } from "../../src/harness";

export interface Rpc {
  id: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: any;
}

export interface Launch {
  argv: string[];
  options: Parameters<AcpSpawn>[1];
  index: number;
  sessionId: string;
  killed: boolean;
}

export interface ReplayContext extends Launch {
  send(frame: object): void;
  reply(result: object): void;
  text(text: string): void;
  finish(reason?: string): void;
  end(): void;
}

type Handled = boolean | void;
type Handler = (rpc: Rpc, context: ReplayContext) => Handled | Promise<Handled>;
const encode = new TextEncoder();
const decode = new TextDecoder();

/** Static, duplex ACP fixture. A client request, never a timer, advances the transcript. */
export function replay(runtime: OfficialHarnessName, handle: Handler) {
  const launches: Launch[] = [];
  const calls: Rpc[] = [];
  const failures: unknown[] = [];
  const verifyClosed: Array<(interrupted: boolean) => void> = [];
  const acpSpawn: AcpSpawn = (argv, options) => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let ended = false;
    let initialized = false;
    let opened = false;
    let writing = 0;
    let prompt: Rpc["id"] | undefined;
    const pending = new Set<Rpc["id"]>();
    const requests = new Map<Rpc["id"], string>();
    const launch: Launch = { argv, options, index: launches.length, sessionId: "session-" + (launches.length + 1), killed: false };
    launches.push(launch);
    verifyClosed.push(interrupted => {
      assert(launch.killed, "unclosed ACP process");
      assert.equal(writing, 0, "ACP handler is still running");
      assert.equal(pending.size, 0, "unanswered agent request");
      assert.deepEqual([...requests.values()], interrupted ? ["session/prompt"] : [], "unexpected unfinished ACP requests");
    });
    const end = () => {
      if (ended) return;
      ended = true;
      out.close();
    };
    const send = (frame: object) => {
      const msg = frame as Rpc;
      if (msg.method && msg.id !== undefined) {
        assert(!pending.has(msg.id), "duplicate agent request");
        pending.add(msg.id);
      } else if (!msg.method && msg.id !== undefined) {
        const method = requests.get(msg.id);
        assert(method, "unsolicited agent response");
        requests.delete(msg.id);
        if (msg.id === prompt) prompt = undefined;
        if (!msg.error && ["session/new", "session/resume", "session/load"].includes(method)) opened = true;
      }
      out.enqueue(encode.encode(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n"));
    };
    const text = (value: string) => send({ method: "session/update", params: {
      sessionId: launch.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: value } },
    } });
    const finish = (stopReason = "end_turn") => {
      assert(prompt !== undefined, "no ACP prompt to finish");
      send({ id: prompt, result: { stopReason } });
    };
    async function write(data: Uint8Array) {
      writing++;
      try {
        assert(!ended, "write to closed ACP process");
        const msg: Rpc & { jsonrpc: string } = JSON.parse(decode.decode(data));
        calls.push(msg);
        assert.equal(options.runtimeId, runtime);
        assert.equal(msg.jsonrpc, "2.0");
        const { method, id, params } = msg;
        assert(typeof id === "number" || typeof id === "string", "missing RPC id");
        if (method) {
          assert(!requests.has(id), "duplicate client request");
          requests.set(id, method);
        }
        const reply = (result: object) => send({ id, result });
        if (!method) {
          assert(pending.delete(id), "unsolicited response to agent");
        } else if (method === "initialize") {
          assert(!initialized, "duplicate initialize");
          assert.equal(params.protocolVersion, 1);
          initialized = true;
        } else {
          assert(initialized, "initialize must precede session setup");
          if (method === "session/new" || method === "session/load" || method === "session/resume") {
            assert(!opened, "second session on a single ACP launch");
            assert.equal(params.cwd, options.containerImage ? "/tmp" : options.cwd);
            if (method !== "session/new") {
              assert(params.sessionId);
              launch.sessionId = params.sessionId;
            }
          } else {
            assert(opened, "session must precede " + method);
            assert.equal(params.sessionId, launch.sessionId);
            if (method === "session/prompt") {
              assert.equal(prompt, undefined, "overlapping prompts");
              assert(params.prompt?.some((part: { type: string; text: string }) => part.type === "text" && part.text.trim()));
              prompt = id;
            }
          }
        }
        if (await handle(msg, { ...launch, send, reply, text, finish, end })) return;
        switch (method) {
          case "initialize": return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
          case "session/new":
          case "session/load":
          case "session/resume":
            return reply({ sessionId: launch.sessionId, configOptions: [
              { id: "model", category: "model", currentValue: "fixture", options: [{ value: "fixture" }] },
            ] });
          default: assert.fail("unexpected ACP message " + (method ?? id));
        }
      } catch (error) {
        // Coordinators turn transport exceptions into business failures. Never let a
        // broken transcript accidentally satisfy a negative business test.
        failures.push(error);
        ended = true;
        out.error(error);
        throw error;
      } finally {
        writing--;
      }
    }
    return {
      stdout: new ReadableStream<Uint8Array>({ start(controller) { out = controller; } }),
      stdin: { write }, kill() { launch.killed = true; end(); },
    };
  };
  return { acpSpawn, launches, calls, check(interrupted = false) {
    if (failures.length) throw failures[0];
    assert(launches.length > 0, "ACP fixture was never opened");
    for (const check of verifyClosed) check(interrupted);
  } };
}

/** Exercise the platform mailbox and its real claim checks without executing a CLI. */
export async function mailbox(root: string, op: string, args: Record<string, unknown> = {},
  id = "r-" + crypto.randomUUID().replaceAll("-", "")): Promise<any> {
  assert(/^r-[0-9a-f]{32}$/.test(id));
  const request = join(root, "requests", id + ".json");
  const response = join(root, "responses", id + ".json");
  await Bun.write(request + ".part", JSON.stringify({ id, op, args }));
  renameSync(request + ".part", request);
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    if (existsSync(response)) {
      const receipt = await Bun.file(response).json() as { id: string; ok: boolean; result: unknown; error?: { code: string } };
      assert.equal(receipt.id, id);
      if (!receipt.ok) throw new Error(op + " " + receipt.error?.code);
      return receipt.result;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("no mailbox receipt for " + op);
}
