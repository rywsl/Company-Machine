import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ContainerProvider } from "../runtime/podman";
import { randomUuid } from "./legacy/foundation";

const directoryFor = (root: string) => resolve(root,"machine-web-instances");
const nameFor = (directory: string) => "mao-web-" + createHash("sha256").update(directory).digest("hex").slice(0,44);
const localWorkspace = (directory: string) => join(tmpdir(),nameFor(directory));

export function allocateWebInstance(root: string, provider: ContainerProvider) {
  const parent = directoryFor(root);
  mkdirSync(parent,{recursive:true,mode:0o700});
  const directory = join(parent,process.pid + "-" + randomUuid());
  mkdirSync(directory,{mode:0o700});
  writeFileSync(join(directory,"owner.json"),JSON.stringify({host:hostname(),provider:provider.name}),{flag:"wx",mode:0o600,encoding:"utf8"});
  // Keep the ownership marker under the factory. Run local code in a private
  // temporary tree so package discovery cannot walk up to the factory root.
  const workspace = provider.name === "local" ? localWorkspace(directory) : directory;
  if (workspace !== directory) mkdirSync(workspace,{mode:0o700});
  return {directory,workspace,name:nameFor(directory)};
}

/** A crash during a candidate health check leaves no release record. Reap
 * only this factory's recorded candidates whose owning local process exited. */
export async function reapWebInstances(root: string, provider: () => ContainerProvider) {
  const parent = directoryFor(root);
  if (!existsSync(parent)) return;
  for (const entry of readdirSync(parent,{withFileTypes:true})) {
    const match = /^(\d+)-[0-9a-f-]{36}$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    try { process.kill(Number(match[1]),0); continue; }
    catch (error) { if ((error as {code?:string}).code !== "ESRCH") continue; }
    const directory = resolve(parent,entry.name);
    if (dirname(directory) !== parent) continue;
    const record = join(directory,"owner.json");
    if (!existsSync(record)) continue;
    let owner: {host?:unknown;provider?:unknown} | null;
    try { owner = JSON.parse(readFileSync(record,"utf8")); }
    catch { continue; }
    const engine = provider();
    if (!owner || owner.host !== hostname()) continue;
    if (owner.provider === "local") {
      await rm(localWorkspace(directory),{recursive:true,force:true,maxRetries:4});
    } else {
      if (owner.provider !== engine.name || !engine.removeWebInstance) continue;
      await engine.removeWebInstance(nameFor(directory));
    }
    await rm(directory,{recursive:true,force:true,maxRetries:4});
  }
}
