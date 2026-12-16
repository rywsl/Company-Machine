import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FactoryError } from "./legacy/errors";
import { canonicalBytes, digestBytes } from "./legacy/foundation";
import { machineBasePath, type MachinePublishCandidate } from "./machine-development-types";
import { prepareLocalMachine } from "./machine-local";
import { vaultRandomBytes } from "./vault";

// The child owns the socket. Let the OS allocate its port atomically and
// report it only after listen succeeds. The parent owns the stdin pipe.
const preload = `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "node:http";
const proof = process.env.MAO_INSTANCE_PROOF;
delete process.env.MAO_INSTANCE_PROOF;
if (!proof) throw new Error("Missing Web Machine proof");
const protect = handler => function(request, ...args) {
  if (request.headers.get("x-mao-instance") !== proof) return new Response(null, { status: 403 });
  request.headers.delete("x-mao-instance");
  return typeof handler === "function" ? handler.call(this, request, ...args) : handler.clone();
};
const protectRoutes = routes => Object.fromEntries(Object.entries(routes).map(([path, handler]) => {
  if (handler === false) return [path, false];
  if (typeof handler === "function" || handler instanceof Response) return [path, protect(handler)];
  const methods = Object.entries(handler);
  if (!methods.length || methods.some(([, fn]) => typeof fn !== "function" && !(fn instanceof Response))) {
    throw new Error("Unsupported Machine Web route");
  }
  return [path, Object.fromEntries(methods.map(([method, fn]) => [method, protect(fn)]))];
}));
// Bun's node:http uses the native request callback instead of options.fetch.
const emit = Server.prototype.emit;
Server.prototype.emit = function(event, ...args) {
  if (["request", "checkContinue", "checkExpectation", "upgrade", "connect"].includes(event)) {
    const [request, response] = args;
    if (request.headers["x-mao-instance"] !== proof) {
      if (event === "upgrade" || event === "connect") response.destroy();
      else { response.writeHead(403); response.end(); }
      return true;
    }
    delete request.headers["x-mao-instance"];
    const raw = request.rawHeaders;
    for (let i = raw.length - 2; i >= 0; i -= 2) {
      if (raw[i].toLowerCase() === "x-mao-instance") raw.splice(i, 2);
    }
  }
  return emit.call(this, event, ...args);
};
const report = port => {
  process.env.PORT = String(port);
  writeFileSync(join(import.meta.dir, "port"), String(port), { flag: "wx", mode: 0o600 });
};
const serve = Bun.serve;
Bun.serve = options => {
  if (options.unix) throw new Error("Machine Web requires an HTTP listener");
  const {fetch, routes, static: assets, ...rest} = options;
  const server = serve({ ...rest, hostname: "127.0.0.1", port: 0, development: false,
    ...(fetch && {fetch: protect(fetch)}),
    ...(routes && {routes: protectRoutes(routes)}),
    ...(assets && {static: protectRoutes(assets)}),
  });
  report(server.port);
  return server;
};
void Bun.stdin.text().then(() => process.exit(0), () => process.exit(1));
`;

function localCommand({ runtime }: MachinePublishCandidate, files: ReadonlyMap<string, Uint8Array>) {
  const command = runtime.command;
  const args = command ? command.slice(1) : [runtime.entrypoint ?? "main.ts"];
  if (args[0] === "--no-env-file") args.shift();
  if (args[0] === "run") args.shift();
  const entry = args.shift()?.replace(/^(?:\.\/|\/app\/)/, "");
  if (runtime.image || runtime.runtime === "container" || runtime.runtime === "python"
    || runtime.containerfile && !runtime.entrypoint && !command
    || command && !["bun", "node"].includes(command[0])
    || !entry || entry.startsWith("-") || !/\.[cm]?[jt]sx?$/.test(entry) || !files.has(entry)) {
    throw new FactoryError("MACHINE_LOCAL_ENTRY_REQUIRED", "本机 Web Machine 需要源码中的 Bun 或兼容 JavaScript 入口，请在 machine.web.json 中指定入口或选择容器运行环境");
  }
  return ["./" + entry, ...args];
}

export async function startLocalWebMachine(candidate: MachinePublishCandidate, directory: string, source: string,
  files: ReadonlyMap<string, Uint8Array>, database?: Record<string, string>) {
  const command = localCommand(candidate, files);
  const imageDigest = digestBytes(canonicalBytes(["mao.local-bun/1", candidate.sourceRef, candidate.runtime]));
  if (candidate.expectedImageDigest && candidate.expectedImageDigest !== imageDigest) {
    throw new FactoryError("MACHINE_IMAGE_MISMATCH", "本机源码和启动配置与发布记录不符");
  }
  const env = await prepareLocalMachine(directory, source);
  const proof = vaultRandomBytes(32).toString("base64url");
  const startup = join(directory, "local-start.mjs");
  const portFile = join(directory, "port");
  await writeFile(startup, preload, { encoding: "utf8", mode: 0o600 });
  const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "--preload=" + startup, ...command], {
    cwd: source, stdin: "pipe", stdout: "ignore", stderr: "ignore",
    env: { ...env, ...database, HOST: "127.0.0.1", HOSTNAME: "127.0.0.1", PORT: "0", MACHINE_BASE_PATH: machineBasePath(candidate.scope), MAO_INSTANCE_PROOF: proof },
  });
  let active = true;
  void child.exited.then(() => { active = false; });
  const alive = () => active && child.exitCode === null;
  const authorizeUpstream = (headers: Headers) => {
    if (!alive()) return false;
    headers.set("x-mao-instance", proof);
    return true;
  };
  const close = async () => {
    if (alive()) {
      active = false;
      try { child.stdin?.end(); } finally { child.kill(9); }
    }
    await child.exited;
  };
  try {
    for (let attempt = 0; attempt < 100 && alive(); attempt++) {
      const port = Number(await Bun.file(portFile).text().catch(() => ""));
      if (Number.isInteger(port) && port > 0 && port <= 65535) return { imageDigest, upstreamPort: port, alive, close, authorizeUpstream };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new FactoryError("MACHINE_HEALTH_FAILED", "本机 Machine 未能建立环回 HTTP 监听");
  } catch (error) {
    await close();
    throw error;
  }
}
