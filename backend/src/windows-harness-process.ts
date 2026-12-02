import { resolve } from "node:path";
import { runCommand } from "../runtime/podman";

const killProcessTree = Buffer.from(`
$ErrorActionPreference = 'Stop'
$target = [System.Diagnostics.Process]::GetProcessById([int]$env:MAO_HARNESS_STOP_PID)
try {
  [void]$target.SafeHandle
  if ($target.HasExited) { exit 1 }
  $created = ([System.DateTimeOffset]$target.StartTime).ToUnixTimeMilliseconds()
  if ($created -lt [long]$env:MAO_HARNESS_LAUNCH_BEGIN -or $created -gt [long]$env:MAO_HARNESS_LAUNCH_END) { exit 1 }
  $target.Kill($true)
  if (!$target.WaitForExit(3000)) { exit 1 }
} finally { $target.Dispose() }
`, "utf16le").toString("base64");

export async function stopWindowsProcessTree(pid: number, launch: { beganAt: number; endedAt: number }, isRunning: () => boolean): Promise<boolean> {
  if (!isRunning() || !Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) return false;
  const taskkill = resolve(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  const result = await runCommand([taskkill, "/pid", String(pid), "/t", "/f"], { timeoutMs: 3_000 }).catch(() => undefined);
  if (result?.exitCode === 0) return true;
  if (!isRunning()) return false;
  const pwsh = Bun.which("pwsh");
  if (!pwsh) return false;
  const fallback = await runCommand([pwsh, "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", killProcessTree], {
    timeoutMs: 5_000,
    env: {
      MAO_HARNESS_STOP_PID: String(pid),
      MAO_HARNESS_LAUNCH_BEGIN: String(launch.beganAt),
      MAO_HARNESS_LAUNCH_END: String(launch.endedAt),
    },
  }).catch(() => undefined);
  return fallback?.exitCode === 0;
}
