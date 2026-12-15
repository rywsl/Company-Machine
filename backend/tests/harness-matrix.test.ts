import { expect, test } from "bun:test";
import { cellName, cells, expected, runtimes, scenarios } from "./harness-matrix/catalog";
import { runIsolated, type Outcome } from "./harness-matrix/run";
import { replay } from "./harness-matrix/replay";

test("covers every official Harness and role with unique offline ACP scenarios", () => {
  expect(runtimes).toHaveLength(8);
  for (const group of Object.values(scenarios)) expect(group).toHaveLength(10);
  expect(expected).toHaveLength(320);
  expect(new Set(expected).size).toBe(expected.length);
});

test("rejects incomplete or inconsistent static ACP dialogues", async () => {
  for (const fault of ["unanswered", "duplicate", "reopen", "order"]) {
    const sim = replay("codex", (rpc, ctx) => {
      if (rpc.method !== "session/prompt") return;
      const request = { method: "session/request_permission", id: 7, params: { sessionId: ctx.sessionId } };
      ctx.send(request);
      if (fault === "duplicate") ctx.send(request);
      ctx.finish();
      return true;
    });
    const child = await sim.acpSpawn(["codex-acp"], {
      runtimeId: "codex", cwd: "/matrix", env: {}, stdin: "pipe", stdout: "pipe",
    });
    const send = async (id: number, method: string, params: object) =>
      child.stdin!.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
    try {
      if (fault === "order") {
        await expect(send(2, "session/new", { cwd: "/matrix" })).rejects.toThrow("initialize must precede");
      } else {
        await send(1, "initialize", { protocolVersion: 1 });
        await send(2, "session/new", { cwd: "/matrix" });
        if (fault === "reopen") {
          await expect(send(3, "session/new", { cwd: "/matrix" })).rejects.toThrow("second session");
        } else {
          const prompt = send(3, "session/prompt", { sessionId: "session-1", prompt: [{ type: "text", text: "test" }] });
          if (fault === "duplicate") await expect(prompt).rejects.toThrow("duplicate agent request");
          else {
            await prompt;
            expect(() => sim.check()).toThrow("unclosed ACP process");
          }
        }
      }
    } finally { await child.kill(); }
    if (fault === "unanswered") expect(() => sim.check()).toThrow("unanswered agent request");
    else expect(() => sim.check()).toThrow();
  }
});

// Two independent adapters at a time. Each named case still has its own result
// in JUnit, including scenarios which use the same production run.
for (let offset = 0; offset < runtimes.length; offset += 2) {
  const group = runtimes.slice(offset, offset + 2);
  let batch: Promise<PromiseSettledResult<Outcome[]>[]> | undefined;
  for (const [slot, runtime] of group.entries()) {
    for (const [index, cell] of cells.entries()) {
      const name = cellName(runtime, cell);
      test(name, { timeout: 135_000 }, async () => {
        batch ??= Promise.allSettled(group.map(id => runIsolated(id)));
        const result = (await batch)[slot];
        if (result.status === "rejected") throw result.reason;
        const outcome = result.value[index];
        expect(outcome.name).toBe(name);
        if (outcome.error) throw new Error(outcome.error);
      });
    }
  }
}
