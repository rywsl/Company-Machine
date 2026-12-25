import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ContainerProvider } from "../runtime/podman";
import { ownedLocalExit } from "../runtime/local-supervision";
import { FactoryError } from "./legacy/errors";
import { confirmInstallerExit } from "./machine-local";
import { randomUuid } from "./legacy/foundation";

const directoryFor = (root: string) => resolve(root,"machine-web-instances");
const nameFor = (directory: string) => "mao-web-" + createHash("sha256").update(directory).digest("hex").slice(0,44);
const localWorkspace = (directory: string) => join(tmpdir(),nameFor(directory));
const launchFor = (directory: string) => ({directory:join(directory,"supervisor"),generation:nameFor(directory)});
type Owner = { host: string; provider: string; machineId?: string; generation?: string };
const pending = new Map<string, { machineId:string; close:()=>Promise<void> }>();
const reaping = new Map<string,Promise<void>>();
const unconfirmed = () => new FactoryError("INSTANCE_UNCONFIRMED","上一个 Web Machine 实例尚未确认停止，已暂停启动");

export function allocateWebInstance(root: string, provider: ContainerProvider, machineId: string) {
  const parent = directoryFor(root);
  mkdirSync(parent,{recursive:true,mode:0o700});
  const directory = join(parent,process.pid + "-" + randomUuid());
  mkdirSync(directory,{mode:0o700});
  const name = nameFor(directory);
  writeFileSync(join(directory,"owner.json"),JSON.stringify({host:hostname(),provider:provider.name,machineId,generation:name}),
    {flag:"wx",mode:0o600,encoding:"utf8"});
  // Keep the ownership marker under the factory. Run local code in a private
  // temporary tree so package discovery cannot walk up to the factory root.
  const workspace = provider.name === "local" ? localWorkspace(directory) : directory;
  if (workspace !== directory) mkdirSync(workspace,{mode:0o700});
  // A rejected close remains retryable with the original handle, even when
  // a candidate never became routable or the active provider has changed.
  function retirement(stop:()=>Promise<void>) {
    let closing: Promise<void> | undefined;
    const close = ():Promise<void> => closing ??= (async () => {
      await stop();
      await removeFiles(directory,provider.name);
      pending.delete(directory);
    })().catch(() => {
      closing = undefined;
      pending.set(directory,{machineId,close});
      throw unconfirmed();
    });
    return close;
  }
  return {directory,workspace,name,launch:launchFor(directory),retirement};
}

async function removeFiles(directory:string, provider:string) {
  if (provider === "local") {
    const launch = launchFor(directory);
    if (existsSync(launch.directory)) ownedLocalExit(launch);
    confirmInstallerExit(localWorkspace(directory));
    await rm(localWorkspace(directory),{recursive:true,force:true,maxRetries:4});
  }
  await rm(directory,{recursive:true,force:true,maxRetries:4});
}

/** A crash during a candidate health check leaves no release record. Reap
 * only this factory's recorded candidates whose owning local process exited. */
export async function reapWebInstances(root: string, provider: () => ContainerProvider, machineId?:string) {
  const parent = directoryFor(root);
  const unresolved = new Map<string,string[]>();
  const retain = (id:string,directory:string) => {
    const generations = unresolved.get(id) ?? [];
    generations.push(nameFor(directory));
    unresolved.set(id,generations);
  };
  for (const [directory, entry] of pending) {
    if (dirname(directory)!==parent || machineId && entry.machineId!==machineId) continue;
    try { await entry.close(); } catch { retain(entry.machineId,directory); }
  }
  if (!existsSync(parent)) return unresolved;
  for (const entry of readdirSync(parent,{withFileTypes:true})) {
    const match = /^(\d+)-[0-9a-f-]{36}$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    try { process.kill(Number(match[1]),0); continue; }
    catch (error) { if ((error as {code?:string}).code !== "ESRCH") continue; }
    const directory = resolve(parent,entry.name);
    if (dirname(directory) !== parent) continue;
    const record = join(directory,"owner.json");
    let owner: Owner | null;
    try {
      const info=lstatSync(record);
      if (!info.isFile() || info.size>4096 || info.nlink!==1) continue;
      owner = JSON.parse(readFileSync(record,"utf8"));
    }
    catch { continue; }
    if (!owner || owner.host !== hostname()) continue;
    if (machineId && machineId!==owner.machineId) continue;
    const {generation,provider:kind} = owner;
    const cleanup = reaping.get(directory) ?? (async () => {
      if (generation!==undefined && generation!==nameFor(directory)) throw unconfirmed();
      if (kind !== "local") {
        const engine = provider();
        if (kind !== engine.name || !engine.removeWebInstance) throw unconfirmed();
        await engine.removeWebInstance(nameFor(directory));
      }
      await removeFiles(directory,kind);
    })().finally(()=>reaping.delete(directory));
    reaping.set(directory,cleanup);
    try { await cleanup; }
    catch { if (owner.machineId) retain(owner.machineId,directory); }
  }
  return unresolved;
}

export async function requireWebCleanup(root:string, provider:()=>ContainerProvider, machineId:string) {
  if ((await reapWebInstances(root,provider,machineId)).has(machineId)) throw unconfirmed();
}
