import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isAllocatedMachineDatabasePort, type MachineDatabasePort } from "../runtime/machine-service-ports";
import { ownedLocalExit, runOwnedLocal } from "../runtime/local-supervision";
import { FactoryError } from "./legacy/errors";

/** Only the per-grant relay is reachable through the issued connection string.
 * A local worker uses its actual loopback port instead of a guest-side tunnel. */
export function localMachineDatabase(connection: { env: { DATABASE_URL: string }; tcpForward: MachineDatabasePort }) {
  const url = URL.canParse(connection.env.DATABASE_URL) ? new URL(connection.env.DATABASE_URL) : undefined;
  const { host, hostPort, guestPort } = connection.tcpForward;
  if (!isAllocatedMachineDatabasePort(connection.tcpForward) || !url || !["postgres:", "postgresql:"].includes(url.protocol)
    || url.hostname !== host || Number(url.port) !== guestPort) {
    throw new FactoryError("MACHINE_RUNTIME_UNAVAILABLE", "Machine 数据库中继配置无效");
  }
  url.port = String(hostPort);
  return { DATABASE_URL: url.toString() };
}

/** The preparation hook may lend a shared snapshot. Commands and installation
 * must never write to that snapshot, even for direct native terminal calls. */
export async function copyMachineSource(directory: string, original: string) {
  const target = join(directory, "source");
  async function copy(from: string, to: string) {
    if (!(await lstat(from)).isDirectory()) throw new FactoryError("AUTHORED_MACHINE_SOURCE", "Machine 源码目录无效");
    await mkdir(to, { mode: 0o700 });
    for (const name of await readdir(from)) {
      if (/^(?:\.git|node_modules|\.npmrc|\.netrc)$/i.test(name)
        || /^\.env(?:\..*)?$/i.test(name) && !/\.(example|sample|template)$/i.test(name)) continue;
      const file = join(from, name);
      const info = await lstat(file);
      if (info.isDirectory()) await copy(file,join(to,name));
      else if (info.isFile() && info.nlink === 1) await copyFile(file,join(to,name));
      else throw new FactoryError("AUTHORED_MACHINE_SOURCE", "Machine 源码只能包含普通文件和目录");
    }
  }
  await copy(original,target);
  return target;
}

function checkLocalPackage(source:string, value:unknown) {
  if (typeof value !== "string" || !/^(?:file:|link:|[./\\]|[A-Za-z]:)/i.test(value)) return;
  const path = value.replace(/^(?:file|link):/i,"").replaceAll("\\","/");
  const location = relative(source,resolve(source,path));
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path) || isAbsolute(location) || location === ".." || location.startsWith(".."+sep)) {
    throw new FactoryError("MACHINE_DEPENDENCIES_FAILED", "Machine 本地依赖应位于快照内");
  }
}

const installer = (root:string) => ({directory:join(root,"install-supervisor"),generation:resolve(root)});

export function confirmInstallerExit(root:string) {
  const launch = installer(root);
  if (existsSync(launch.directory)) ownedLocalExit(launch);
}

/** Never install into the control plane or run package lifecycle scripts
 * with the user's credentials. */
export async function prepareLocalMachine(directory: string, source: string, signal?:AbortSignal) {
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
    const dependencies = ["dependencies", "optionalDependencies", "peerDependencies"].flatMap(key => Object.values(data[key] ?? {}));
    for (const value of dependencies) checkLocalPackage(source,value);
    if (dependencies.length) {
      const frozen = ["bun.lock", "bun.lockb"].some(file => existsSync(join(source, file)));
      const {exitCode} = await runOwnedLocal({...installer(directory),cwd:source,env,
        command:[process.execPath,"--no-env-file","install","--production","--ignore-scripts",
          ...(frozen ? ["--frozen-lockfile"] : [])]},120_000,signal);
      if (exitCode !== 0) throw new FactoryError("MACHINE_DEPENDENCIES_FAILED", "Machine 依赖安装失败，请检查清单、锁文件和网络连接");
    }
  }
  return env;
}
