import { createPublicKey, verify } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalBytes, digestBytes, digestFileSync, randomUuid } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";

export const crossDeskProtocol = "mao.crossdesk.local/1";
export type HostRelease = {
  component: "host"; platform: string; arch: string; version: string; source: string;
  protocol: string; digest: string; size: number;
};
type Settings = { key: string; manifest: string; cache: string };
const invalid = () => new FactoryError("CROSSDESK_RELEASE_INVALID", "无法验证桌面组件，请检查发行配置");

function approved(manifest: HostRelease, signature: string, key: string) {
  const publicKey = createPublicKey(key);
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
  constructor(private settings: () => Settings) {}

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
    const { key, manifest: address, cache } = this.settings();
    const raw = await download(address, 32 * 1024, signal);
    const { manifest, signature, url } = JSON.parse(new TextDecoder().decode(raw)) as {manifest:HostRelease;signature:string;url:string};
    approved(manifest, signature, key);
    signal.throwIfAborted();
    const directory = join(cache, manifest.digest.slice(7));
    const path = join(directory, process.platform === "win32" ? "mao-crossdesk-host.exe" : "mao-crossdesk-host");
    const valid = () => {
      if (!existsSync(path)) return false;
      const info = lstatSync(path);
      return info.isFile() && info.nlink === 1 && info.size === manifest.size && digestFileSync(path) === manifest.digest;
    };
    if (valid()) return path;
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

export function hostRelease(root: string, env: NodeJS.ProcessEnv) {
  return new CrossDeskRelease(() => {
    if (!env.MAO_CROSSDESK_PUBLIC_KEY || !env.MAO_CROSSDESK_MANIFEST) throw invalid();
    return { key:readFileSync(env.MAO_CROSSDESK_PUBLIC_KEY,"utf8"), manifest:env.MAO_CROSSDESK_MANIFEST,
      cache:join(root,"crossdesk","releases") };
  });
}
