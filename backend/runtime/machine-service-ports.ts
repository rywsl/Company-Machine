import { createHash } from "node:crypto";
import { randomUuid } from "../src/legacy/foundation";
import type { CommandRunner } from "./podman";
import type { ContainerEgress } from "./egress-relay";

export const machineBaseImage = "docker.io/oven/bun@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8";
type LocalServicePort = { guestPort: number; host: string; hostPort: number };
export type MachineDatabasePort = LocalServicePort;
const allocated = new WeakSet<LocalServicePort>();
function allocatedLocalServicePort(guestPort: number, hostPort: number): LocalServicePort {
  const target = Object.freeze({ guestPort, host: "127.0.0.1", hostPort });
  allocated.add(target);
  return target;
}
export const allocatedDatabasePort = allocatedLocalServicePort;
const validPort = (value: number) => Number.isInteger(value) && value > 0 && value <= 65535;
export function isAllocatedMachineDatabasePort(port: MachineDatabasePort): boolean {
  return allocated.has(port) && port.host === "127.0.0.1" && validPort(port.hostPort) && validPort(port.guestPort);
}
export type MachineServicePorts = ContainerEgress & { upstreamPort?: number };

function serviceNames(name: string) {
  const key = createHash("sha256").update(name).digest("hex").slice(0,28);
  return {inner:"mao-app-in-" + key, outer:"mao-app-out-" + key, volume:"mao-app-sockets-" + key};
}

export async function removeMachineServicePorts(name: string, command: (...args: string[]) => string[], run: CommandRunner) {
  const { inner, outer, volume } = serviceNames(name);
  for (const args of [["rm","-f",outer],["rm","-f",inner],["volume","rm",volume]]) {
    const result = await run(command(...args),{timeoutMs:30_000});
    if (result.exitCode !== 0 && !/no such (?:container|volume)|not found|does not exist/i.test(new TextDecoder().decode(result.stderr))) {
      throw new Error("容器引擎未能回收 Machine 连接");
    }
  }
}

// Only the two platform processes mount /channels. The workload shares the
// inner process's loopback namespace, with no interface to the engine network.
const bridge = `
import { createServer, createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import { writeFileSync } from "node:fs";
const [side, web, db, target, ownerUrl, proof] = process.argv.slice(-6);
if (side === "inner" && Object.keys(networkInterfaces()).some(name => name !== "lo")) process.exit(1);
function serve(incoming, destination, published = false) {
  const server = createServer(client => {
    const peer = createConnection(destination);
    client.on("error", () => peer.destroy());
    peer.on("error", () => client.destroy());
    client.on("close", () => peer.destroy());
    peer.on("close", () => client.destroy());
    client.pipe(peer).pipe(client);
  });
  server.maxConnections = 128;
  server.listen(incoming, () => {
    if (published) writeFileSync("/channels/port", String(server.address().port));
  });
}
const local = port => ({host:"127.0.0.1", port:Number(port)});
if (side === "inner") {
  if (+web) serve({path:"/channels/http"}, local(web));
  if (+db) serve(local(db), {path:"/channels/pg"});
} else {
  // The engine may survive the control plane. Do not keep listening after
  // its owner has gone, or forward into a subsequently reused loopback port.
  async function ownerAlive() {
    return await fetch(ownerUrl, {signal:AbortSignal.timeout(1500), redirect:"error",proxy:""})
      .then(response => response.text()).then(value => value === proof).catch(() => false);
  }
  if (!await ownerAlive()) process.exit(1);
  setInterval(async () => { if (!await ownerAlive()) process.exit(1); }, 1500);
  if (+db) serve({path:"/channels/pg"}, local(target));
  if (+web) serve(local(0), {path:"/channels/http"}, true);
}
`;

export async function openMachineServicePorts(options: {
  name: string; image: string; web?: number; database?: MachineDatabasePort;
  command: (...args: string[]) => string[]; run: CommandRunner;
}): Promise<MachineServicePorts> {
  const { command, run, web, database } = options;
  if (web !== undefined && !validPort(web) || database && (!isAllocatedMachineDatabasePort(database)
    || web === database.guestPort)) throw new Error("Machine 服务端口无效");
  const {inner,outer,volume} = serviceNames(options.name);
  const engine = async (...args: string[]) => {
    const result = await run(command(...args), { timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error("容器引擎未能准备 Machine 私有连接");
    return new TextDecoder().decode(result.stdout).trim();
  };
  const cleanup = () => removeMachineServicePorts(options.name,command,run);
  const mount = "type=volume,source=" + volume + ",target=/channels";
  const base = ["--pull=never", "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--mount", mount,
    "--pids-limit", "32", "--memory", "96m"];
  const nonce = randomUuid();
  const leasePath = "/" + randomUuid();
  const probe = Bun.serve({port:0, hostname:"127.0.0.1", fetch:request => new URL(request.url).pathname === leasePath
    ? new Response(nonce) : new Response(null,{status:404})});
  const owner = new URL(leasePath,probe.url).href;
  const close = async () => { void probe.stop(true); await cleanup(); };
  try {
    await cleanup();
    await engine("volume", "create", volume);
    await engine("run", "--rm", ...base, "--network", "none", "--user", "0:0", "--entrypoint", "chmod", options.image, "0777", "/channels");
    const launch = (name: string, side: string, network: string) => engine("run", "--detach", "--name", name, ...base, "--network", network,
      "--user", "10001:10001", "--entrypoint", "bun", options.image, "-e", bridge, "--", side, String(web ?? 0),
      String(database?.guestPort ?? 0), String(database?.hostPort ?? 0), owner, nonce);
    const namespace = await launch(inner, "inner", "none");
    if (!/^[a-f0-9]{64}$/.test(namespace)) throw new Error("Machine 隔离网络无效");
    await launch(outer, "outer", "host");
    const proof = await engine("exec", outer, "bun", "-e",
      'const r=await fetch(process.argv.at(-1),{signal:AbortSignal.timeout(3000)});process.stdout.write(await r.text())',
      "--", owner);
    if (proof !== nonce) throw new Error("Machine 服务需要能访问控制面的本地容器引擎");
    const upstreamPort = web ? Number(await engine("exec", outer, "cat", "/channels/port")) : undefined;
    if (web && (!upstreamPort || !validPort(upstreamPort))) throw new Error("Machine 未绑定本地服务端口");
    return { network: "container:" + namespace, upstreamPort, env: environment => environment, close };
  } catch (error) {
    await close();
    throw error;
  }
}

export function openContainerLoopbackPort(options: {
  name: string; image: string; port: number;
  command: (...args: string[]) => string[]; run: CommandRunner;
}): Promise<MachineServicePorts> {
  return openMachineServicePorts({ ...options, database: allocatedLocalServicePort(options.port, options.port) });
}
