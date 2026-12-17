import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localHarnessStatus, releaseDirectory, ensureHarnessAdapter } from "../src/harness-adapters";
import { officialHarness } from "../src/harness";
import { setActivePlatformSettingsOverride } from "../src/platform-settings";

test("checks full local releases and CLI-only bridges without executing or downloading them", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-inspect-"));
  const digestFor = (id: string) => createHash("sha256")
    .update(readFileSync(join(releaseDirectory, id, "bun.lock")))
    .update(readFileSync(join(releaseDirectory, "native-release.ts")))
    .update(readFileSync(join(releaseDirectory, "antigravity-cli/binaries.json"))).digest("hex");
  try {
    for (const runtime of ["qwen-code", "codex"] as const) {
      const id = "missing-" + crypto.randomUUID();
      const def = { ...officialHarness(runtime)!, executable: id, acpExecutable: id + "-acp" };
      const bridge = runtime === "codex";
      if (bridge) setActivePlatformSettingsOverride({ acp: { overrides: { codex: { executable: process.execPath } } } });
      const status = () => localHarnessStatus(def, root);
      const missing = bridge ? "missing_adapter" : "missing";
      expect(status().state).toBe(missing);
      expect(existsSync(join(root, "harness", "releases", runtime))).toBe(false);
      const digest = digestFor(runtime);
      const dir = join(root, "harness", "releases", runtime, process.platform + "-" + process.arch, digest + (bridge ? "-adapter" : ""));
      const module = join(dir, "node_modules", "fixture");
      mkdirSync(module, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { fixture: "1.0.0" } }));
      writeFileSync(join(module, "package.json"), JSON.stringify({ bin: { [def.acpExecutable]: "entry.js" } }));
      writeFileSync(join(dir, "ready"), digest);
      expect(status().state).toBe(missing);
      writeFileSync(join(module, "entry.js"), 'throw new Error("should never be executed")');
      expect(status()).toEqual({ runtime, state: "ready", source: bridge ? "mixed" : "managed" });
      expect(await ensureHarnessAdapter(def, root)).toBe(dir);
      writeFileSync(join(dir, "ready"), "incomplete");
      expect(status().state).toBe(missing);
    }
  } finally {
    setActivePlatformSettingsOverride({});
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
