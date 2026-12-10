import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { openForemanMailbox } from "../src/foreman-mailbox";
import { writePlatformContract } from "../src/platform-contract";

test("stages the Foreman skill index, fragments and mailbox helper only for Foreman", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-skill-"));
  try {
    const foreman = writePlatformContract(join(root, "foreman"), "foreman");
    expect(existsSync(join(foreman, "contract", "foreman", "index.md"))).toBe(true);
    expect(readFileSync(join(foreman, "contract", "foreman", "mailbox.md"), "utf8")).toContain('"id":"r-<32 lowercase hex>"');
    expect(readFileSync(join(foreman, "contract", "foreman", "research.md"), "utf8")).toContain("is optional");
    expect(readFileSync(join(foreman, "contract", "foreman", "research.md"), "utf8")).toContain("Do not send a Markdown link");
    expect(readFileSync(join(foreman, "foreman-mailbox.mjs"), "utf8")).toContain("JSON.stringify({ id, op, args })");

    const operator = writePlatformContract(join(root, "operator"), "operator");
    expect(existsSync(join(operator, "contract", "foreman"))).toBe(false);
    expect(existsSync(join(operator, "foreman-mailbox.mjs"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the Foreman mailbox helper uses the exact id/op protocol and reads its receipt", async () => {
  const mailbox = openForemanMailbox({
    inboxId: "helper-test", systems: new Set(), projectSystem: () => undefined,
    diagnostics: () => ({ permissionMode: "default", failures: [] }),
  }, async () => { throw new Error("helper test must not call business HTTP"); });
  try {
    const helper = join(import.meta.dir, "../src/foreman-mailbox-client.mjs");
    const child = Bun.spawn([process.execPath, helper, "foreman.diagnostics.get", "{}"], {
      env: { ...process.env, MAO_FOREMAN_MAILBOX: mailbox.root }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    expect(exit).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, result: { permissionMode: "default" } });
  } finally {
    await mailbox.stop();
    mailbox.remove();
  }
});
