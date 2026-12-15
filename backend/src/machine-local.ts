import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { MachineDatabasePort } from "../runtime/machine-service-ports";
import { FactoryError } from "./legacy/errors";

/** Only the per-grant relay is reachable through the issued connection string.
 * A local worker uses its actual loopback port instead of a guest-side tunnel. */
export function localMachineDatabase(connection: { env: { DATABASE_URL: string }; tcpForward: MachineDatabasePort }) {
  const url = new URL(connection.env.DATABASE_URL);
  const { host, hostPort, guestPort } = connection.tcpForward;
  if (host !== "127.0.0.1" || url.hostname !== host || Number(url.port) !== guestPort || !Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535) {
    throw new FactoryError("MACHINE_RUNTIME_UNAVAILABLE", "Machine 数据库中继配置无效");
  }
  url.port = String(hostPort);
  return { DATABASE_URL: url.toString() };
}

/** Materialized sources are disposable. Never install into the control plane
 * or run package lifecycle scripts with the user's credentials. */
export async function prepareLocalMachine(directory: string, source: string) {
  const home = join(directory, "home");
  await mkdir(home, { mode: 0o700 });
  const env: Record<string, string> = {
    HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, BUN_INSTALL_CACHE_DIR: join(home, "cache"),
  };
  for (const key of ["PATH", "SystemRoot", "WINDIR", "LANG", "LC_ALL"]) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  const manifest = join(source, "package.json");
  if (existsSync(manifest)) {
    const data = await Bun.file(manifest).json() as Record<string, unknown>;
    if (["dependencies", "optionalDependencies", "peerDependencies"].some(key => Object.keys(data[key] ?? {}).length)) {
      const frozen = ["bun.lock", "bun.lockb"].some(file => existsSync(join(source, file)));
      const child = Bun.spawn([process.execPath, "--no-env-file", "install", "--production", "--ignore-scripts",
        ...(frozen ? ["--frozen-lockfile"] : [])], { cwd: source, env, stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 120_000 });
      if (await child.exited !== 0) throw new FactoryError("MACHINE_DEPENDENCIES_FAILED", "Machine 依赖安装失败，请检查清单、锁文件和网络连接");
    }
  }
  return env;
}
