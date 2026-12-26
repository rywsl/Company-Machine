import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { elanVersion, leanRuntimeAsset, leanRuntimePlan, leanRuntimeStatus } from "../src/lean-runtime";

test("Lean runtime is disabled until explicitly enabled and exposes a fixed platform plan", async () => {
  const root = await mkdtemp(join(tmpdir(), "mao-lean-runtime-"));
  try {
    expect(await leanRuntimeStatus(root)).toMatchObject({ state: "disabled", root });
    const plan = leanRuntimePlan(root, "win32", "x64");
    expect(plan).toMatchObject({ root, platform: "win32", arch: "x64", elanVersion, leanVersion: "4.19.0" });
    expect(plan?.archiveSha256).toBe("sha256:299606d5465efeb44be5601366c4867e668ca0bad96cf3d4e25654f8e271853c");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Lean runtime assets have known SHA-256 digests and supported archive formats", () => {
  for (const [platform, arch] of [["win32", "x64"], ["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"]] as const) {
    const asset = leanRuntimeAsset(platform, arch);
    expect(asset?.url).toContain(`v${elanVersion}`);
    expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(["zip", "tar.gz"]).toContain(asset?.archive);
  }
});

test("Lean runtime status blocks an unverified local executable", async () => {
  const root = await mkdtemp(join(tmpdir(), "mao-lean-runtime-"));
  try {
    await Bun.write(join(root, process.platform === "win32" ? "elan.exe" : "elan"), "fixture");
    expect((await leanRuntimeStatus(root)).state).toBe("blocked");
  } finally { await rm(root, { recursive: true, force: true }); }
});
