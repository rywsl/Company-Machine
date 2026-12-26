import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./cli";

async function capture(run: () => Promise<number>): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => lines.push(values.join(" "));
  try {
    return { code: await run(), lines };
  } finally {
    console.log = original;
  }
}

describe("Bun MRL CLI", () => {
  test("evaluates expressions with JSON output", async () => {
    const result = await capture(() => main(["eval", "name", "--env", '{"name":"MAO"}', "--json"]));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.lines.join("\n"))).toMatchObject({ ok: true, value: "MAO" });
  });

  test("renders templates and reports usage errors", async () => {
    const rendered = await capture(() => main(["template", "hello {{ name }}", "--env", '{"name":"MAO"}']));
    expect(rendered.code).toBe(0);
    expect(rendered.lines).toEqual(["hello MAO"]);
    const unknown = await capture(() => main(["missing"]));
    expect(unknown.code).toBe(2);
  });

  test("runs the closed-loop proof command", async () => {
    const root = await mkdtemp(join(tmpdir(), "mao-mrl-proof-"));
    const file = join(root, "policy.mrl");
    await writeFile(file, `module policy.
      @input rel state(name: string, mode: string).
      rel responsibility(role: string, actor: string, context: string, dispatch: string).
      rel candidate(action: string, stage: string, seconds: int).
      responsibility("operator", "op-1", "ctx-1", "script") :- state("job-1", "open").
      candidate("verify", "checking", 30) :- state("job-1", "open").`);
    try {
      const result = await capture(() => main(["prove", file, "--facts", '{"state":[["job-1","open"]]}', "--json"]));
      expect(result.code).toBe(0);
      expect(JSON.parse(result.lines.join("\n"))).toMatchObject({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("runs strict semantic coverage from the closed-loop proof command", async () => {
    const root = await mkdtemp(join(tmpdir(), "mao-mrl-proof-coverage-"));
    const file = join(root, "policy.mrl");
    await writeFile(file, `module policy.
      @input rel state(name: string).
      rel responsibility(role: string, actor: string, case_id: string, dispatch: string).
      rel candidate(action: string, case_id: string, seconds: int).
      responsibility("operator", "op-1", N, "script") :- state(N).
      candidate("verify", N, 30) :- state(N).`);
    try {
      const result = await capture(() => main([
        "prove", file, "--facts", '{"state":[["job-1"]]}',
        "--responsibility-coverage-key", "2", "--decision-coverage-key", "1",
        "--require-coverage-keys", "--json",
      ]));
      expect(result.code).toBe(0);
      expect(JSON.parse(result.lines.join("\n"))).toMatchObject({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
