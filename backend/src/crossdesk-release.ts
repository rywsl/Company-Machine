import { createPublicKey, verify } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalBytes, digestBytes, digestFileSync, randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import { ManagedDatabase } from "./sqlite";

export const crossDeskProtocol = "mao.crossdesk.local/1";
export type HostRelease = {
  component: "host"; platform: string; arch: string; version: string; source: string;
  protocol: string; digest: string; size: number;
  channel?:{sequence:number;expiresAt:string;fallbackDigest?:string};
};
type Settings = { key: string; manifest: string; cache: string; requireChannel?:boolean };
type Signed = {manifest:HostRelease;signature:string};
type Health = (path:string,signal:AbortSignal)=>Promise<void>;
export async function preflightHost(path:string,signal:AbortSignal) {
  signal.throwIfAborted();
  const env:Record<string,string>={};
  for (const k of ["SystemRoot","WINDIR"]) if(process.env[k])env[k]=process.env[k]!;
  const child=Bun.spawn([path,"--self-test"],{stdin:"ignore",stdout:"pipe",stderr:"ignore",env,timeout:5000,
    ...(process.platform==="win32" && {windowsHide:true})});
  const cancel=()=>{if(child.exitCode===null)child.kill(9);};
  signal.addEventListener("abort",cancel,{once:true});
  try {
    const read=child.stdout.getReader();
    let output="";
    for(;;) {
      const part=await read.read();
      if(part.done)break;
      output+=new TextDecoder().decode(part.value);
      if(output.length>1024)throw invalid();
    }
    signal.throwIfAborted();
    if(await child.exited!==0)throw invalid();
    const reply=JSON.parse(output);
    if(reply?.component!=="host" || reply.protocol!==crossDeskProtocol || reply.probe!==1 || reply.input!==false)throw invalid();
  } finally {
    signal.removeEventListener("abort",cancel);
    cancel();
    await child.exited;
  }
}
const invalid = () => new FactoryError("CROSSDESK_RELEASE_INVALID", "无法验证桌面组件，请检查发行配置");

function approved(manifest: HostRelease, signature: string, key: string) {
  const publicKey = createPublicKey(key);
  if (typeof signature!=="string" || signature!==Buffer.from(signature,"base64").toString("base64") ||
      Object.keys(manifest).some(field=>!["component","platform","arch","version","source","protocol","digest","size","channel"].includes(field))) throw invalid();
  if (publicKey.asymmetricKeyType !== "ed25519" || !verify(null, canonicalBytes(manifest), publicKey, Buffer.from(signature,"base64"))
      || manifest.component !== "host" || manifest.platform !== process.platform || manifest.arch !== process.arch
      || manifest.protocol !== crossDeskProtocol || !/^[0-9a-f]{40}$/.test(manifest.source)
      || !/^[a-zA-Z0-9._-]{1,64}$/.test(manifest.version) || !/^sha256:[0-9a-f]{64}$/.test(manifest.digest)
      || !Number.isSafeInteger(manifest.size) || manifest.size <= 0 || manifest.size > 128 * 1024 * 1024) throw invalid();
}

async function download(value: string, limit: number, signal: AbortSignal) {
  const url = new URL(value);
  if (url.username || url.password || url.hash || (url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))) throw invalid();
  const response = await fetch(url, { redirect:"error", signal:AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw invalid();
  }
  const reader = response.body.getReader();
  let length = 0;
  const parts: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > limit) throw invalid();
      parts.push(chunk.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return Buffer.concat(parts) as Uint8Array;
}

/** No network, identity, cache or host work happens until enable() is called. */
export class CrossDeskRelease {
  private loading?: { cancel: AbortController; result: Promise<string> };
  constructor(private settings: () => Settings,private readonly probe:Health=preflightHost,
    private readonly clock:Clock=new SystemClock()) {}

  enable(): Promise<string> {
    if (this.loading) return this.loading.result;
    const cancel = new AbortController();
    const result = this.install(cancel.signal).catch(() => { throw invalid(); }).finally(() => {
      if (this.loading?.cancel === cancel) this.loading = undefined;
    });
    this.loading = { cancel, result };
    return result;
  }

  disable() {
    this.loading?.cancel.abort();
    this.loading = undefined;
  }

  private async install(signal: AbortSignal) {
    const { key, manifest: address, cache,requireChannel } = this.settings();
    const raw = await download(address, 32 * 1024, signal);
    const { manifest, signature, url } = JSON.parse(new TextDecoder().decode(raw)) as {manifest:HostRelease;signature:string;url:string};
    approved(manifest, signature, key);
    signal.throwIfAborted();
    const channel=manifest.channel;
    const selected=join(cache,"channel.sqlite");
    if(!channel){
      if(requireChannel || existsSync(selected))throw invalid();
      return this.stage(manifest,cache,url,signal);
    }
    if(Object.keys(channel).some(field=>!["sequence","expiresAt","fallbackDigest"].includes(field)) ||
      !Number.isSafeInteger(channel.sequence) || channel.sequence<1 || typeof channel.expiresAt!=="string" ||
      !Number.isFinite(Date.parse(channel.expiresAt)) || Date.parse(channel.expiresAt)<=this.clock.now().getTime() ||
      (channel.fallbackDigest!==undefined && !/^sha256:[0-9a-f]{64}$/.test(channel.fallbackDigest))) throw invalid();
    mkdirSync(cache,{recursive:true,mode:0o700});
    if(!lstatSync(cache).isDirectory())throw invalid();
    const stat=lstatSync(selected,{throwIfNoEntry:false});
    if(stat && (!stat.isFile() || stat.nlink!==1))throw invalid();
    const db=new ManagedDatabase(selected,{create:true});
    try {
      db.exec("CREATE TABLE IF NOT EXISTS host_channel (slot INTEGER PRIMARY KEY, document TEXT NOT NULL)");
      const load=()=>{
        const row=db.query<{document:string}>("SELECT document FROM host_channel WHERE slot=1").get();
        if(!row)return;
        if(Buffer.byteLength(row.document)>65536)throw invalid();
        const prior=JSON.parse(row.document) as {latest:Signed;active?:Signed};
        approved(prior.latest.manifest,prior.latest.signature,key);
        const last=prior.latest.manifest.channel?.sequence;
        if(!last || last>channel.sequence || last===channel.sequence && signature!==prior.latest.signature)throw invalid();
        if(prior.active)approved(prior.active.manifest,prior.active.signature,key);
        return prior.active;
      };
      const save=(active?:Signed)=>{
        signal.throwIfAborted();
        if(Date.parse(channel.expiresAt)<=this.clock.now().getTime())throw invalid();
        db.transaction(()=>{
          const latest=load();
          if(latest?.manifest.digest===manifest.digest && active?.manifest.digest!==manifest.digest) {
            if (active) throw invalid();
            active=latest;
          }
          const document=JSON.stringify({latest:{manifest,signature},active});
          if(Buffer.byteLength(document)>65536)throw invalid();
          db.query("DELETE FROM host_channel WHERE slot=1").run();
          db.query("INSERT INTO host_channel(slot,document) VALUES(1,?)").run(document);
        }).immediate();
      };
      const prior=load();
      const allowed=prior && prior.manifest.digest===channel.fallbackDigest ? prior:undefined;
      save(allowed);
      const verifyCached=async (item:HostRelease,link?:string)=>{
        const path=await this.stage(item,cache,link,signal);
        await this.probe(path,signal);
        if(!this.valid(path,item))throw invalid();
        return path;
      };
      try {
        const path=await verifyCached(manifest,url);
        save({manifest,signature});
        return path;
      } catch(error) {
        signal.throwIfAborted();
        if(!allowed || allowed.manifest.digest===manifest.digest)throw error;
        const path=await verifyCached(allowed.manifest);
        save(allowed);
        return path;
      }
    } finally { db.close(); }
  }

  private valid(path:string,manifest:HostRelease) {
    if (!existsSync(path)) return false;
    const info = lstatSync(path);
    return info.isFile() && info.nlink === 1 && info.size === manifest.size && digestFileSync(path) === manifest.digest;
  }

  private async stage(manifest:HostRelease,cache:string,url:string|undefined,signal:AbortSignal) {
    const directory = join(cache, manifest.digest.slice(7));
    const path = join(directory, process.platform === "win32" ? "mao-crossdesk-host.exe" : "mao-crossdesk-host");
    if (existsSync(directory) && !lstatSync(directory).isDirectory())throw invalid();
    const valid = () => this.valid(path,manifest);
    if (valid()) return path;
    if (!url) throw invalid();
    const bytes = await download(url, manifest.size, signal);
    signal.throwIfAborted();
    if (bytes.length !== manifest.size || digestBytes(bytes) !== manifest.digest) throw invalid();
    mkdirSync(directory, {recursive:true, mode:0o700});
    if (!lstatSync(directory).isDirectory()) throw invalid();
    const staged = join(directory, "." + randomUuid());
    try {
      writeFileSync(staged, bytes, {flag:"wx",mode:0o700});
      chmodSync(staged,0o700);
      if (digestFileSync(staged) !== manifest.digest) throw invalid();
      signal.throwIfAborted();
      try { renameSync(staged,path); }
      catch (error) { if (!valid()) throw error; }
      if (!valid()) throw invalid();
      return path;
    } finally { rmSync(staged,{force:true}); }
  }
}

export function hostRelease(root: string, env: NodeJS.ProcessEnv, configured?: { publicKey: string; manifest: string; requireChannel?: boolean }) {
  return new CrossDeskRelease(() => {
    const keyPath = configured?.publicKey ?? env.MAO_CROSSDESK_PUBLIC_KEY;
    const manifest = configured?.manifest ?? env.MAO_CROSSDESK_MANIFEST;
    if (!keyPath || !manifest) throw invalid();
    return { key: configured ? keyPath : readFileSync(keyPath,"utf8"), manifest,
      cache:join(root,"crossdesk","releases"),requireChannel:configured?.requireChannel ?? true };
  });
}
