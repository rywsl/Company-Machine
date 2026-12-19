import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// One fresh factory per sample. Keep the harness process out of the RSS measurement.
const root = resolve(process.argv[2] ?? ".");
const count = Number(process.argv[3] ?? 5);
assert(Number.isInteger(count) && count > 0 && count <= 100);
const tmp = mkdtempSync(join(tmpdir(), "mao-startup-"));
const samples: Array<{ readyMs: number; rssMiB: number }> = [];
const script = `
  const { prepareFactory } = await import("./tools/start.ts");
  await prepareFactory();
  const { startServer } = await import("./backend/src/index.ts");
  const app = startServer({ port: 0, hostname: "127.0.0.1" });
  try {
    const response = await fetch(new URL("/readyz",app.server.url));
    if (!response.ok || !(await response.json()).ok) throw Error("control plane not ready");
    const readyMs = performance.now();
    await Bun.sleep(1500);
    console.log(JSON.stringify({ readyMs, rssMiB: process.memoryUsage.rss() / 1048576 }));
  } finally { await app.shutdown(); }
`;
try {
  for (let i=0; i<=count; i++) {
    const home = join(tmp, String(i));
    const run = Bun.spawnSync([process.execPath, "--no-env-file", "--no-install", "-e", script], {
      cwd: root, timeout: 60_000, stdout: "pipe", stderr: "pipe",
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|pathext|lang|tmp|temp)$/i.test(key))),
        HOME:home, USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home, FACTORY_ROOT:home, PATH:"", BUN_CONFIG_REGISTRY:"http://127.0.0.1:1" },
    });
    if (run.exitCode !== 0) throw Error(run.stderr.toString());
    const sample = JSON.parse(run.stdout.toString().trim().split("\n").at(-1)!);
    if (i) samples.push(sample);
  }
  const median = (field: keyof typeof samples[number]) => samples.map(item => item[field]).sort((a,b) => a-b)[Math.floor(count/2)];
  console.log(JSON.stringify({bun:Bun.version, platform:process.platform, samples, median:{readyMs:median("readyMs"), rssMiB:median("rssMiB")}}));
} finally { rmSync(tmp,{recursive:true,force:true,maxRetries:3}); }
