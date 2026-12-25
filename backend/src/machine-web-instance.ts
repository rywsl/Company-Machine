import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { machineBaseImage } from "../runtime/machine-service-ports";
import type { ContainerProvider, Sandbox } from "../runtime/podman";
import { extractAuthoredProjectSource, readAuthoredProjectSourceArchive } from "./authored-project-source";
import { FactoryError } from "./legacy/errors";
import { digestBytes, SystemClock, type Clock } from "./legacy/foundation";
import { machineBasePath, type MachinePublishCandidate } from "./machine-development-types";
import type { MachinePostgres } from "./machine-postgres";
import type { BlobProvider } from "./providers";
import { allocateWebInstance, requireWebCleanup } from "./machine-web-ownership";
import { localMachineDatabase } from "./machine-local";
import { startLocalWebMachine } from "./machine-web-local";
import { webLifecycle } from "./machine-web-policy";

export type WebInstance = { instanceId?:string; provider?:string; upstreamPort: number; imageDigest: string; authorizeUpstream?: (headers: Headers) => boolean; alive(): Promise<boolean>; close(): Promise<void> };
export type StartWebInstance = (candidate: MachinePublishCandidate,current?:()=>Promise<boolean>) => Promise<WebInstance>;

async function healthy(url: string, authorize?: WebInstance["authorizeUpstream"], timeoutMs=1500): Promise<boolean> {
  try {
    const headers = new Headers();
    if (authorize && !authorize(headers)) return false;
    const response = await fetch(url,{headers,redirect:"manual",signal:AbortSignal.timeout(timeoutMs),proxy:""} as RequestInit);
    await response.body?.cancel();
    return response.ok;
  } catch { return false; }
}

export function startMachineWebInstance(options: {
  provider: () => ContainerProvider; blob: BlobProvider; postgres: MachinePostgres; root: string; probeClock?:Clock;
}): StartWebInstance {
  const clock=options.probeClock??new SystemClock();
  const elapsedMs=()=>clock.monotonic()*1000;
  return async (candidate,current=async()=>true) => {
    const provider = options.provider();
    const { sourceRef, runtime, machineId, businessSystemId, scope } = candidate;
    const {policy}=webLifecycle(runtime,candidate.lifecycle,true);
    const local = provider.name === "local";
    if (!local && !provider.supportsTcpForward?.()) throw new FactoryError("MACHINE_RUNTIME_UNAVAILABLE", "当前容器运行时无法提供隔离的应用端口");
    const bytes = await options.blob.get(sourceRef.slice(6));
    if ("cas://" + digestBytes(bytes) !== sourceRef) throw new FactoryError("MACHINE_SOURCE_INVALID", "Machine 源码快照摘要不一致");
    const files = await readAuthoredProjectSourceArchive(bytes);
    await requireWebCleanup(options.root,()=>provider,machineId);
    const {workspace,name,launch,retirement} = allocateWebInstance(options.root,provider,machineId);
    const source = join(workspace, "source");
    let database: Awaited<ReturnType<MachinePostgres["connect"]>> | undefined;
    let sandbox: Pick<Sandbox, "close" | "alive" | "upstreamPort"> | undefined;
    let opening = false, stopping = false;
    const close = retirement(async () => {
      stopping = true;
      try {
        if (sandbox) await sandbox.close();
        else if (opening) {
          // An engine can start a container before losing the launch reply.
          if (!provider.removeWebInstance) throw new FactoryError("INSTANCE_UNCONFIRMED","无法确认容器启动结果");
          await provider.removeWebInstance(name);
        }
      } finally { await database?.close(); }
    });
    const waitForHealth = async (instance: NonNullable<typeof sandbox>, imageDigest: string, authorizeUpstream?: WebInstance["authorizeUpstream"]) => {
      const upstreamPort = instance.upstreamPort;
      if (!upstreamPort) throw new FactoryError("MACHINE_RUNTIME_UNAVAILABLE", "运行时没有提供本地应用端口");
      const origin = "http://127.0.0.1:" + upstreamPort;
      const health = origin + runtime.healthPath;
      const alive = async () => !stopping && (!local || await instance.alive?.() === true)
        && await healthy(health, authorizeUpstream) && !stopping;
      let stage="attached";
      const valid=async()=>!stopping && await current() && !stopping;
      const probe=async(name:string,[path]:string[],timeoutMs:number)=>{
        stage=name;
        const until=elapsedMs()+timeoutMs;
        for (let attempt=0;attempt<50 && await valid();attempt++) {
          const remaining=until-elapsedMs();
          if (remaining<=0) return false;
          if (await healthy(origin+path,authorizeUpstream,Math.min(1500,Math.ceil(remaining)))) {
            return elapsedMs()<=until && await valid();
          }
          if (attempt%5===0 && instance.alive && !await instance.alive()) return false;
          await clock.sleep(Math.max(0,Math.min(200,until-elapsedMs()))/1000);
        }
        return false;
      };
      const decision=await policy.run(probe,valid);
      if (decision.action==="probe" && await probe("probe",[runtime.healthPath],decision.seconds*1000)
        && (!instance.alive || await instance.alive()) && await valid() && policy.outcome("probe","ok").action==="admit") {
        return { instanceId:name,provider:provider.name,upstreamPort,imageDigest,close,alive,authorizeUpstream };
      }
      throw new FactoryError("MACHINE_HEALTH_FAILED", "候选 Machine 未通过健康检查",{stage,policy:candidate.lifecycle?.revision});
    };
    try {
      await mkdir(source);
      await extractAuthoredProjectSource(files, source);
      if (!await current()) throw new FactoryError("MACHINE_DEVELOPMENT_CONFLICT","启动授权已变更");
      if (local) {
        if (scope.postgres) database = await options.postgres.connect({ businessSystemId, machineId }, scope.postgres);
        const worker = await startLocalWebMachine(candidate, workspace, source, files, launch, database && localMachineDatabase(database));
        sandbox = worker;
        return await waitForHealth(worker, worker.imageDigest, worker.authorizeUpstream);
      }
      const tag = "localhost/mao-managed/web-" + sourceRef.slice(13, 53);
      let image: string = runtime.image ?? machineBaseImage;
      if (runtime.containerfile) {
        const saved = candidate.expectedImageDigest && tag + "@" + candidate.expectedImageDigest;
        if (saved && await provider.resolveImage(saved).catch(() => undefined)) image = saved;
        else {
          if (!provider.buildImage) throw new FactoryError("MACHINE_BUILD_UNAVAILABLE", "容器运行时不支持构建 Machine 镜像");
          image = await provider.buildImage(source, tag, { SOURCE_DATE_EPOCH: "0" }, join(source, runtime.containerfile));
        }
      } else await provider.ensureImage?.(image);
      const imageDigest = image.split("@").at(-1)!;
      if (!/^sha256:[a-f0-9]{64}$/.test(imageDigest) || candidate.expectedImageDigest && imageDigest !== candidate.expectedImageDigest) {
        throw new FactoryError("MACHINE_IMAGE_MISMATCH", "本地镜像与归档的发布摘要不一致");
      }
      if (scope.postgres) database = await options.postgres.connect({ businessSystemId, machineId }, scope.postgres,
        runtime.internalPort === 15432 ? 15433 : 15432);
      const hasImageEntry = Boolean(runtime.containerfile || runtime.image);
      if (!await current()) throw new FactoryError("MACHINE_DEVELOPMENT_CONFLICT","启动授权已变更");
      opening = true;
      sandbox = await provider.open({ name, image, network:"none",
        servicePort:runtime.internalPort, useImageCommand:hasImageEntry, cpus:1, memoryMb:384, pids:96,
        mounts:hasImageEntry ? [] : [{source, target:"/app", readonly:true}], workdir:hasImageEntry ? undefined : "/app",
        env:{ PORT:String(runtime.internalPort), MACHINE_BASE_PATH:machineBasePath(scope), ...database?.env },
        tcpForward:database?.tcpForward,
        command:runtime.command ?? (hasImageEntry ? undefined : ["bun", "--no-env-file", "run", runtime.entrypoint ?? "main.ts"]),
      });
      return await waitForHealth(sandbox, imageDigest);
    } catch (error) {
      await close();
      throw error;
    }
  };
}
