import { createHash } from "node:crypto";
import { copyFile, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { writeArchiveStream } from "./business-archive-files";
import { ManagedDatabase } from "./sqlite";
import { consumeFileChunks } from "./file-chunks";
import type { SecretProvider } from "./providers";
import { runProjectSecretValidator } from "./secret-validator";
import { ArchiveCredentialKeyConflict } from "./archive-json-strings";

type ArchiveType = "zip" | "tar";
type Upload = { type: ArchiveType; size: number; token: string; sha256?: string };
type ArchiveCredential = { id: string; name: string; projectName?: string };
type PendingCredential = ArchiveCredential & { sourceId: string; vaultRef: string; ready: boolean };
type CredentialStage = {
  type: ArchiveType;
  expiresAt: number;
  credentials: PendingCredential[];
  installAttempted?: boolean;
  retryCredentialId?: string;
  keyConflict?: ArchiveCredentialKeyConflict["scope"];
  completed?: { status: number; body: unknown; credentialIds: string[] };
};
type CredentialInstall = (path: string, type: ArchiveType, installationId: string, credentials: ReadonlyMap<string, { value: string; vaultRef: string; verificationDigest?: string }>) => Promise<Response>;
type IsArchiveInstalled = (installationId: string) => Promise<boolean>;
const chunkLimit = 8 * 1024 * 1024;
const retentionMs = 24 * 60 * 60 * 1000;
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const lastTrim = new Map<string, number>();
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const failed = (status: number, code: string, message: string) => json({ code, message }, status);
const transferRoot = (root: string) => resolve(root, "archive-transfers");
const credentialRoot = (root: string) => join(transferRoot(root), "pending-credentials");
const archiveNames = { zip: "mao-business-bundle.mao.zip", tar: "business.mao.tar" };
const media = { zip: "application/zip", tar: "application/x-tar" };
const productionClock = new SystemClock();
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const downloadCookie = (id: string) => "mao-archive-" + id;

async function archiveSize(path: string): Promise<number> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error("archive payload is not a file");
  return info.size;
}

function removeStage(parent: string, id: string): Promise<void> {
  if (!idPattern.test(id)) throw new Error("invalid archive transfer identifier");
  return rm(join(parent, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

async function trim(parent: string, clock: Clock, uploads = false): Promise<void> {
  const now = clock.now().getTime();
  if (now - (lastTrim.get(parent) ?? 0) < 60_000) return;
  lastTrim.set(parent, now);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  for (const item of await readdir(parent, { withFileTypes: true })) {
    if (!item.isDirectory() || !idPattern.test(item.name)) continue;
    const path = join(parent, item.name);
    const touched = await stat(join(path, "payload")).catch(() => stat(path)).catch(() => undefined);
    if (!touched || now - touched.mtimeMs <= retentionMs) continue;
    if (uploads) {
      const release = claimUpload(path);
      if (!release) continue;
      try {
        const current = await stat(join(path, "payload")).catch(() => stat(path)).catch(() => undefined);
        if (!current || now - current.mtimeMs <= retentionMs) continue;
        await writeFile(join(path, "expired"), "", { encoding: "utf8", mode: 0o600 });
      } finally {
        release();
      }
    }
    await removeStage(parent, item.name).catch(() => undefined);
  }
}

export async function archiveDownloadResponse(request: Request, root: string, id: string, clock: Clock = productionClock): Promise<Response> {
  const name = downloadCookie(id) + "=";
  const token = request.headers.get("cookie")?.split(";").map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(name))?.slice(name.length);
  return serveArchiveDownload(request, root, id, token, clock);
}

async function serveArchiveDownload(request: Request, root: string, id: string, token: string | undefined, clock: Clock): Promise<Response> {
  if (!idPattern.test(id)) return failed(404, "ARCHIVE_DOWNLOAD_NOT_FOUND", "归档下载不存在或已过期");
  const directory = join(transferRoot(root), "downloads", id);
  try {
    const { type, tokenDigest, expiresAt } = await Bun.file(join(directory, "download.json")).json() as { type: ArchiveType; tokenDigest: string; expiresAt: number };
    if (!token || tokenHash(token) !== tokenDigest || clock.now().getTime() >= expiresAt) throw new Error("archive download authorization failed");
    if (type !== "zip" && type !== "tar") throw new Error("unknown archive type");
    const path = join(directory, "payload");
    const info = await stat(path);
    if (!info.isFile()) throw new Error("archive download payload is missing");
    const headers = new Headers({
      "content-type": media[type],
      "content-disposition": 'attachment; filename="' + archiveNames[type] + '"',
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    });
    const range = request.headers.get("range");
    let start = 0;
    let end = info.size;
    if (range !== null) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(Number(match[2]) + 1, info.size) : info.size;
      }
      if (!match || !Number.isSafeInteger(start) || start >= end) {
        headers.set("content-range", "bytes */" + String(info.size));
        return new Response(null, { status: 416, headers });
      }
      headers.set("content-range", "bytes " + start + "-" + (end - 1) + "/" + info.size);
    }
    headers.set("content-length", String(end - start));
    const file = Bun.file(path);
    return new Response(request.method === "HEAD" ? null : file.slice(start, end), { status: range ? 206 : 200, headers });
  } catch {
    return failed(404, "ARCHIVE_DOWNLOAD_NOT_FOUND", "归档下载不存在或已过期");
  }
}

export async function publishArchiveDownload(request: Request, root: string, type: ArchiveType, source: string, clock: Clock = productionClock): Promise<Response> {
  const parent = join(transferRoot(root), "downloads");
  await trim(parent, clock);
  const id = randomUuid();
  const directory = join(parent, id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    const destination = join(directory, "payload");
    try { await rename(source, destination); }
    catch (error) {
      if ((error as { code?: string }).code !== "EXDEV") throw error;
      await copyFile(source, destination);
    }
    const token = randomUuid();
    const expiresAt = clock.now().getTime() + retentionMs;
    await writeFile(join(directory, "download.json"), JSON.stringify({ type, expiresAt, tokenDigest: tokenHash(token) }), { flag: "wx", encoding: "utf8", mode: 0o600 });
    if (request.headers.get("accept")?.includes("application/json")) {
      const download = "/api/archive-downloads/" + id;
      const response = json({ download, size: await archiveSize(destination) }, 201);
      response.headers.set("set-cookie", downloadCookie(id) + "=" + token + "; Path=" + download
        + "; HttpOnly; SameSite=Strict; Max-Age=" + retentionMs / 1000 + (new URL(request.url).protocol === "https:" ? "; Secure" : ""));
      return response;
    }
    return serveArchiveDownload(request, root, id, token, clock);
  } catch (error) {
    await removeStage(parent, id).catch(() => undefined);
    throw error;
  }
}

async function commitChunk(destination: string, chunk: string, offset: number, publishOffset: (position: number) => Promise<void>): Promise<void> {
  const file = await open(destination, "r+");
  let position = offset;
  try {
    await consumeFileChunks(chunk, async (bytes) => {
      let consumed = 0;
      while (consumed < bytes.length) {
        const result = await file.write(bytes, consumed, bytes.length - consumed, position);
        if (!result.bytesWritten) throw new Error("archive write made no progress");
        consumed += result.bytesWritten;
        position += result.bytesWritten;
      }
    });
    await file.truncate(position);
    await file.sync();
    await publishOffset(position);
  } catch (error) {
    await file.truncate(offset).catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
}

function claimUpload(directory: string): (() => void) | undefined {
  // A separate SQLite file serializes one upload across control plane processes.
  // Closing the handle releases the write lock, including when a process exits.
  const lock = new ManagedDatabase(join(directory, "transfer.db"), { create: true });
  try {
    lock.exec("PRAGMA busy_timeout = 0");
    lock.exec("BEGIN IMMEDIATE");
    return () => lock.close();
  } catch (error) {
    lock.close();
    if ((error as { code?: string }).code === "SQLITE_BUSY") return undefined;
    throw error;
  }
}

function pendingCredentials(id: string, stage: CredentialStage): Response {
  if (stage.completed) return json(stage.completed.body, stage.completed.status);
  const remaining = stage.credentials.filter(item => !item.ready);
  const retry = remaining.length ? [] : stage.credentials.filter(item => item.id === stage.retryCredentialId);
  return json({
    pendingCredentials: true,
    installationId: id,
    ...(stage.keyConflict && {
      code: "ARCHIVE_CREDENTIAL_KEY_CONFLICT",
      message: stage.keyConflict === "attachment"
        ? "这项密钥会导致 JSON 附件中的字段重名，请更换后重试。"
        : "这项密钥会导致业务包正文中的字段重名，请更换后重试。",
    }),
    credentials: [...remaining, ...retry].map(({ id, name, projectName }) => ({ id, name, projectName })),
  }, 202);
}

function expiredCredentials(): Response {
  return failed(410, "ARCHIVE_CREDENTIALS_EXPIRED", "凭据填写已过期，请重新导入业务包");
}

async function readCredentialStage(directory: string): Promise<CredentialStage | undefined> {
  return Bun.file(join(directory, "stage.json")).json().catch(() => undefined) as Promise<CredentialStage | undefined>;
}

async function writeCredentialStage(directory: string, stage: CredentialStage): Promise<void> {
  const part = join(directory, "stage.part");
  await writeFile(part, JSON.stringify(stage), { encoding: "utf8", mode: 0o600 });
  await rename(part, join(directory, "stage.json"));
}

async function trimCredentials(root: string, vault: SecretProvider, clock: Clock, isInstalled?: IsArchiveInstalled): Promise<void> {
  const parent = credentialRoot(root);
  const now = clock.now().getTime();
  if (now - (lastTrim.get(parent) ?? 0) < 60_000) return;
  lastTrim.set(parent, now);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
    const directory = join(parent, entry.name);
    const stage = await readCredentialStage(directory);
    const expiresAt = stage?.expiresAt ?? ((await stat(directory).catch(() => undefined))?.mtimeMs ?? now) + retentionMs;
    if (now < expiresAt || (stage?.installAttempted && !isInstalled)) continue;
    const release = claimUpload(directory);
    if (!release) continue;
    let expired = false;
    try {
      const current = await readCredentialStage(directory);
      if (current && now < current.expiresAt) continue;
      if (current && !current.completed && (!current.installAttempted || isInstalled && !await isInstalled(entry.name))) {
        for (const item of current.credentials) await vault.delete(item.vaultRef);
      } else if (current?.installAttempted && !current.completed && !isInstalled) continue;
      await writeFile(join(directory, "expired"), "", { encoding: "utf8", mode: 0o600 });
      expired = true;
    } catch {
      // Retry cleanup after a transient Vault or state database error.
    } finally {
      release();
    }
    if (expired) await removeStage(parent, entry.name).catch(() => undefined);
  }
}

export async function stageArchiveCredentials(root: string, file: string, type: ArchiveType, installationId: string, credentials: ArchiveCredential[], secret: SecretProvider, clock: Clock = productionClock): Promise<Response> {
  if (!idPattern.test(installationId) || !credentials.length || new Set(credentials.map(item => item.id)).size !== credentials.length) {
    throw new Error("archive credential request is invalid");
  }
  await trimCredentials(root, secret, clock);
  const parent = credentialRoot(root);
  const directory = join(parent, installationId);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
  const release = claimUpload(directory);
  if (!release) return failed(409, "ARCHIVE_CREDENTIALS_BUSY", "归档凭据正在处理，请稍后重试");
  try {
    const previous = await readCredentialStage(directory);
    const now = clock.now().getTime();
    if (previous) return now < previous.expiresAt ? pendingCredentials(installationId, previous) : expiredCredentials();
    const destination = join(directory, "payload");
    await copyFile(file, destination);
    const stage: CredentialStage = {
      type,
      expiresAt: now + retentionMs,
      credentials: credentials.map(item => ({
        id: randomUuid(), name: item.name, projectName: item.projectName, sourceId: item.id,
        vaultRef: "vault://secret/" + randomUuid(), ready: false,
      })),
    };
    await writeCredentialStage(directory, stage);
    return pendingCredentials(installationId, stage);
  } finally {
    release();
  }
}

async function credentialSubmission(request: Request): Promise<{ id: string; value: string } | undefined> {
  if (!request.body) return;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) { await reader.cancel(); return; }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id?: unknown; value?: unknown } | null;
    if (typeof body?.id === "string" && idPattern.test(body.id) && typeof body.value === "string") return { id: body.id, value: body.value };
  } catch { return; }
  finally { reader.releaseLock(); }
}

export async function handleArchiveCredentials(
  request: Request, root: string, installationId: string, vault: SecretProvider, install: CredentialInstall,
  isInstalled: IsArchiveInstalled, clock: Clock = productionClock,
): Promise<Response> {
  if (!idPattern.test(installationId)) return failed(404, "ARCHIVE_CREDENTIALS_NOT_FOUND", "找不到此归档凭据申请");
  const input = await credentialSubmission(request);
  if (!input) return failed(400, "ARCHIVE_CREDENTIALS_INVALID", "凭据申请或输入格式无效");
  await trimCredentials(root, vault, clock, isInstalled);
  const directory = join(credentialRoot(root), installationId);
  if (!await readCredentialStage(directory)) return expiredCredentials();
  const release = claimUpload(directory);
  if (!release) return failed(409, "ARCHIVE_CREDENTIALS_BUSY", "归档凭据正在处理，请稍后重试");
  try {
    const stage = await readCredentialStage(directory);
    if (!stage || clock.now().getTime() >= stage.expiresAt) return expiredCredentials();
    if (stage.completed) {
      return stage.completed.credentialIds.includes(input.id) ? pendingCredentials(installationId, stage)
        : failed(404, "ARCHIVE_CREDENTIALS_NOT_FOUND", "找不到此归档凭据申请");
    }
    const item = stage.credentials.find(entry => entry.id === input.id);
    if (!item) return failed(404, "ARCHIVE_CREDENTIALS_NOT_FOUND", "找不到此归档凭据申请");
    const installed = stage.installAttempted && await isInstalled(installationId);
    if (!installed && stage.keyConflict && item.ready && item.id !== stage.retryCredentialId) {
      return pendingCredentials(installationId, stage);
    }
    if (!installed && (!item.ready || item.id === stage.retryCredentialId)) {
      const structure = await runProjectSecretValidator({ name: item.name, readSecret: async () => input.value });
      if (!structure.ok) return json({ code: "SECRET_VALIDATION_FAILED", reason: structure.code, message: "凭据验证失败，请检查输入后重试" }, 422);
      const previous = item.ready ? await vault.get(item.vaultRef) : undefined;
      let validation: Awaited<ReturnType<typeof runProjectSecretValidator>> | undefined;
      try {
        await vault.put(item.vaultRef, input.value);
        validation = await runProjectSecretValidator({ name: item.name, value: input.value, readSecret: () => vault.get(item.vaultRef) });
        if (validation.ok) {
          const updated = { ...stage, keyConflict: undefined, credentials: stage.credentials.map(entry => entry === item ? { ...entry, ready: true } : entry) };
          if (updated.credentials.every(entry => entry.ready)) updated.retryCredentialId = item.id;
          await writeCredentialStage(directory, updated);
          item.ready = true;
          stage.keyConflict = undefined;
          stage.retryCredentialId = updated.retryCredentialId;
        }
      } catch { validation = undefined; }
      if (!validation?.ok) {
        let restored = false;
        if (previous !== undefined) {
          try {
            await vault.put(item.vaultRef, previous);
            restored = await vault.get(item.vaultRef) === previous;
          } catch { /* Mark the credential pending when the prior value cannot be restored. */ }
        }
        if (!restored) {
          await vault.delete(item.vaultRef).catch(() => undefined);
          if (item.ready) {
            item.ready = false;
            await writeCredentialStage(directory, stage);
          }
        }
        if (validation) return json({ code: "SECRET_VALIDATION_FAILED", reason: validation.code, message: "凭据写入校验失败，请重试" }, 422);
        return failed(503, "ARCHIVE_CREDENTIALS_UNAVAILABLE", "暂时无法保存归档凭据，请重试");
      }
    }
    const values = new Map<string, { value: string; vaultRef: string; verificationDigest?: string }>();
    if (!installed) {
      if (stage.credentials.some(entry => !entry.ready)) return pendingCredentials(installationId, stage);
      for (const entry of stage.credentials) {
        const value = await vault.get(entry.vaultRef);
        const validation = await runProjectSecretValidator({ name: entry.name, readSecret: async () => value });
        if (!validation.ok || value === undefined) entry.ready = false;
        else values.set(entry.sourceId, { value, vaultRef: entry.vaultRef, verificationDigest: validation.verificationDigest });
      }
      if (stage.credentials.some(entry => !entry.ready)) {
        await writeCredentialStage(directory, stage);
        return pendingCredentials(installationId, stage);
      }
      stage.installAttempted = true;
      await writeCredentialStage(directory, stage);
    }
    const file = join(directory, "payload");
    let result: Response;
    try {
      result = await install(file, stage.type, installationId, values);
    } catch (error) {
      if (installed || !(error instanceof ArchiveCredentialKeyConflict)) throw error;
      const implicated = stage.credentials.filter(entry => error.sourceIds.has(entry.sourceId));
      if (!implicated.length) return failed(400, "ARCHIVE_CREDENTIAL_KEY_CONFLICT", "业务包存在重名字段，无法安装");
      // If two filled keys collide, either can be corrected. Cycle only the
      // implicated cards if the conflict persists, keeping other Vault values.
      stage.retryCredentialId = implicated[(implicated.indexOf(item) + 1) % implicated.length].id;
      stage.keyConflict = error.scope;
      await writeCredentialStage(directory, stage);
      return pendingCredentials(installationId, stage);
    }
    if (result.ok && result.status !== 202) {
      const receipt: CredentialStage = { type: stage.type, expiresAt: stage.expiresAt, credentials: [], completed: {
        status: result.status, body: await result.clone().json(), credentialIds: stage.credentials.map(entry => entry.id),
      } };
      await writeCredentialStage(directory, receipt);
      await rm(file, { force: true });
    }
    return result;
  } catch {
    return failed(503, "ARCHIVE_CREDENTIALS_UNAVAILABLE", "暂时无法处理归档凭据，请重试");
  } finally {
    release();
  }
}

export async function handleArchiveUpload(request: Request, root: string, segments: string[], install: (path: string, type: ArchiveType, installationId: string) => Promise<Response>, clock: Clock = productionClock,
  credentials?: { vault: SecretProvider; isInstalled: IsArchiveInstalled },
): Promise<Response> {
  const parent = join(transferRoot(root), "uploads");
  const [id, operation] = segments;
  if (!id && request.method === "POST") {
    const raw = await request.json().catch(() => undefined) as Partial<Upload> | undefined;
    if (!raw || (raw.type !== "zip" && raw.type !== "tar") || typeof raw.size !== "number"
      || !Number.isSafeInteger(raw.size) || raw.size <= 0
      || (raw.sha256 !== undefined && (typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)))) {
      return failed(400, "ARCHIVE_UPLOAD_INVALID", "归档格式、文件大小或摘要无效");
    }
    await trim(parent, clock, true);
    if (credentials) await trimCredentials(root, credentials.vault, clock, credentials.isInstalled);
    const uploadId = randomUuid();
    const directory = join(parent, uploadId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const token = randomUuid();
    try {
      await writeFile(join(directory, "payload"), "", { flag: "wx", encoding: "utf8", mode: 0o600 });
      await writeFile(join(directory, "upload.json"), JSON.stringify({ size: raw.size, type: raw.type, token: tokenHash(token), sha256: raw.sha256 }), { flag: "wx", encoding: "utf8", mode: 0o600 });
      await writeFile(join(directory, "offset"), "0", { flag: "wx", encoding: "utf8", mode: 0o600 });
    } catch (error) {
      await removeStage(parent, uploadId).catch(() => undefined);
      throw error;
    }
    return json({ id: uploadId, token, offset: 0, chunkSize: chunkLimit }, 201);
  }
  if (!idPattern.test(id ?? "") || segments.length > 2) return failed(404, "ARCHIVE_UPLOAD_NOT_FOUND", "上传记录不存在");
  const directory = join(parent, id);
  const payload = join(directory, "payload");
  const metadata = await Bun.file(join(directory, "upload.json")).json().catch(() => undefined) as Upload | undefined;
  const token = request.headers.get("x-mao-upload-token");
  // Bind the ticket before returning an offset, pending card, or cached receipt.
  // Legacy clients may omit the digest only for their own unbound uploads.
  if (!metadata || !token || metadata.token !== tokenHash(token)
    || (request.headers.get("x-mao-upload-sha256") ?? undefined) !== metadata.sha256) {
    return failed(404, "ARCHIVE_UPLOAD_NOT_FOUND", "上传记录不存在");
  }
  const release = claimUpload(directory);
  if (!release) return failed(409, "ARCHIVE_UPLOAD_BUSY", "归档正在处理，请稍后重试");
  try {
    if (await stat(join(directory, "expired")).then(() => true).catch(() => false)) return failed(404, "ARCHIVE_UPLOAD_NOT_FOUND", "上传记录不存在");
    const previous = await Bun.file(join(directory, "result.json")).json().catch(() => undefined) as { pendingCredentials?: boolean } | undefined;
    if (previous !== undefined) {
      if (operation === "complete" && request.method === "POST") {
        if (!previous.pendingCredentials) return json(previous, 201);
        const stage = await readCredentialStage(join(credentialRoot(root), id));
        return stage && clock.now().getTime() < stage.expiresAt ? pendingCredentials(id, stage) : expiredCredentials();
      }
      if (!operation && request.method === "GET") return json({ id, offset: metadata.size, chunkSize: chunkLimit });
      return failed(409, "ARCHIVE_UPLOAD_COMPLETE", "业务包已导入");
    }
    const offset = Number(await Bun.file(join(directory, "offset")).text());
    const received = await archiveSize(payload);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > metadata.size || received < offset) {
      return failed(409, "ARCHIVE_UPLOAD_DAMAGED", "上传暂存文件已损坏");
    }
    if (!operation && request.method === "GET") return json({ id, offset, chunkSize: chunkLimit });
    if (!operation && request.method === "PUT") {
      const position = request.headers.get("x-mao-upload-offset");
      if (position !== String(offset)) return json({ code: "ARCHIVE_UPLOAD_OFFSET", message: "上传偏移已变化", offset }, 409);
      const expected = Number(request.headers.get("x-mao-chunk-size") ?? request.headers.get("content-length"));
      const digest = request.headers.get("x-mao-chunk-sha256");
      if (!request.body || (digest !== null && !/^[a-f0-9]{64}$/.test(digest)) || !Number.isSafeInteger(expected) || expected <= 0
        || expected > chunkLimit || expected > metadata.size - offset) return failed(400, "ARCHIVE_CHUNK_INVALID", "上传分片大小或摘要无效");
      const part = join(directory, randomUuid() + ".part");
      const hash = createHash("sha256");
      try {
        const downloaded = await writeArchiveStream(part, request.body, expected, (bytes) => { hash.update(bytes); });
        if (downloaded !== expected || (digest !== null && digest !== hash.digest("hex"))) return failed(400, "ARCHIVE_CHUNK_CORRUPT", "上传分片内容校验失败");
        await commitChunk(payload, part, offset, async (position) => {
          await writeFile(part, String(position), { encoding: "utf8", mode: 0o600 });
          await rename(part, join(directory, "offset"));
        });
        return json({ id, offset: offset + downloaded, chunkSize: chunkLimit });
      } finally {
        await rm(part, { force: true });
      }
    }
    if (operation === "complete" && request.method === "POST") {
      if (offset !== metadata.size || received !== offset) return json({ code: "ARCHIVE_UPLOAD_INCOMPLETE", message: "归档尚未上传完成", offset }, 409);
      if (metadata.sha256) {
        const hash = createHash("sha256");
        await consumeFileChunks(payload, bytes => { hash.update(bytes); });
        if (hash.digest("hex") !== metadata.sha256) return failed(400, "ARCHIVE_UPLOAD_MISMATCH", "归档内容已变化，请重新选择文件");
      }
      const result = await install(payload, metadata.type, id);
      if (result.ok) {
        const receipt = join(directory, "result.part");
        const outcome = await result.clone().json() as { pendingCredentials?: boolean };
        const stored = result.status === 202 && outcome.pendingCredentials ? { pendingCredentials: true } : outcome;
        await writeFile(receipt, JSON.stringify(stored), { encoding: "utf8", mode: 0o600 });
        await rename(receipt, join(directory, "result.json"));
        await rm(payload, { force: true });
      }
      return result;
    }
    return failed(404, "ARCHIVE_UPLOAD_NOT_FOUND", "上传操作不存在");
  } finally {
    release();
  }
}
