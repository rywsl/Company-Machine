import { constants, linkSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { EncryptedValue, KmsProvider } from "./providers";
import { randomUuid } from "./legacy/foundation";

export interface DeepSeekCheckpointScope {
  unitRunId: string;
  sessionId: string;
  bindingDigest: string;
  generation: number;
}

const format = "mao.deepseek-checkpoint/1";
const cwd = "/tmp";
const workspace = "--tmp--";
const sessionFile = "session.v4.jsonl.zstd";
const maxFileBytes = 4 * 1024 * 1024;
const maxDecodedBytes = 32 * 1024 * 1024;
const maxEnvelopeBytes = 6 * 1024 * 1024;
const maxRecordBytes = 2 * 1024 * 1024;
const maxRecords = 50_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const zstd = Bun as typeof Bun & { zstdDecompressSync(bytes: Uint8Array): Uint8Array };

function scopeHeader(scope: DeepSeekCheckpointScope): Uint8Array {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(scope.sessionId)
    || !/^[\da-f]{64}$/.test(scope.bindingDigest) || !Number.isSafeInteger(scope.generation) || scope.generation < 1
    || typeof scope.unitRunId !== "string" || !scope.unitRunId || scope.unitRunId.length > 256) {
    throw new Error("operator-session-checkpoint-invalid-scope");
  }
  return encoder.encode(JSON.stringify([format, scope.unitRunId, scope.sessionId, scope.bindingDigest, scope.generation]) + "\n");
}

/** Zstd permits concatenated frames. Bound their decoder windows and block output before inflating. */
function boundZstd(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let worstCaseBytes = 0;
  const requireBytes = (length: number) => {
    if (offset + length > bytes.length) throw new Error("operator-session-checkpoint-partial");
  };
  while (offset < bytes.length) {
    requireBytes(5);
    if (view.getUint32(offset, true) !== 0xfd2fb528) throw new Error("operator-session-checkpoint-invalid-frame");
    offset += 4;
    const descriptor = bytes[offset++];
    if (descriptor & 0x1b) throw new Error("operator-session-checkpoint-invalid-frame");
    const singleSegment = Boolean(descriptor & 0x20);
    const sizeFlag = descriptor >>> 6;
    const sizeBytes = [singleSegment ? 1 : 0, 2, 4, 8][sizeFlag];
    let windowBytes = 0;
    if (!singleSegment) {
      requireBytes(1);
      const window = bytes[offset++];
      const base = 2 ** (10 + (window >>> 3));
      windowBytes = base + (base / 8) * (window & 7);
    }
    requireBytes(sizeBytes);
    if (singleSegment) {
      windowBytes = sizeBytes === 8 ? Number(view.getBigUint64(offset, true))
        : sizeBytes === 4 ? view.getUint32(offset, true)
        : sizeBytes === 2 ? view.getUint16(offset, true) + 256 : bytes[offset];
    }
    offset += sizeBytes;
    if (windowBytes > maxDecodedBytes) throw new Error("operator-session-checkpoint-too-large");

    const maxBlockBytes = Math.min(windowBytes, 128 * 1024);
    let lastBlock = false;
    while (!lastBlock) {
      requireBytes(3);
      const block = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
      offset += 3;
      lastBlock = Boolean(block & 1);
      const kind = (block >>> 1) & 3;
      const size = block >>> 3;
      if (kind === 3 || size > maxBlockBytes) throw new Error("operator-session-checkpoint-invalid-frame");
      worstCaseBytes += kind === 2 ? maxBlockBytes : size;
      if (worstCaseBytes > maxDecodedBytes) throw new Error("operator-session-checkpoint-too-large");
      const storedSize = kind === 1 ? 1 : size;
      requireBytes(storedSize);
      offset += storedSize;
    }
    if (descriptor & 4) {
      requireBytes(4);
      offset += 4;
    }
  }
}

function validateSession(bytes: Uint8Array, sessionId: string): void {
  if (!bytes.byteLength) throw new Error("operator-session-checkpoint-partial");
  if (bytes.byteLength > maxFileBytes) throw new Error("operator-session-checkpoint-too-large");
  boundZstd(bytes);
  let log: string;
  try { log = decoder.decode(zstd.zstdDecompressSync(bytes)); }
  catch { throw new Error("operator-session-checkpoint-invalid-frame"); }
  if (!log.endsWith("\n")) throw new Error("operator-session-checkpoint-partial");
  let start = 0;
  let records = 0;
  let completedTurns = 0;
  let activeTurns = 0;
  let finalTurnInterrupted = false;
  while (start < log.length) {
    const end = log.indexOf("\n", start);
    if (end - start > maxRecordBytes || ++records > maxRecords) throw new Error("operator-session-checkpoint-too-large");
    let record;
    try { record = JSON.parse(log.slice(start, end)); }
    catch { throw new Error("operator-session-checkpoint-partial"); }
    if (!record || typeof record.type !== "string") throw new Error("operator-session-checkpoint-partial");
    if (records === 1 && (record.type !== "session" || record.id !== sessionId || record.cwd !== cwd || record.version !== 4)) {
      throw new Error("operator-session-checkpoint-invalid-session");
    }
    if (record.type === "turn/start") activeTurns++;
    if (record.type === "turn/end") {
      if (activeTurns < 1) throw new Error("operator-session-checkpoint-partial");
      activeTurns--;
      completedTurns++;
      finalTurnInterrupted = record.data?.reason?.kind === "interrupted";
    }
    start = end + 1;
  }
  if (activeTurns || !completedTurns) throw new Error("operator-session-checkpoint-partial");
  // ACP restore can append this end marker without finishing the prompt.
  if (finalTurnInterrupted) throw new Error("operator-session-checkpoint-interrupted");
}

type Handle = Awaited<ReturnType<typeof open>> & { readonly fd: number };
const descriptorPath = (handle: Handle) => "/proc/self/fd/" + handle.fd;
const child = (handle: Handle, name: string) => join(descriptorPath(handle), name);

async function openSafe(path: string, directory: boolean): Promise<Handle> {
  if (process.platform !== "linux" || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) {
    throw new Error("operator-session-checkpoint-linux-required");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) as Handle;
  try {
    const info = await handle.stat();
    if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) {
      throw new Error("operator-session-checkpoint-unsafe-path");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function openRoot(root: string): Promise<Handle> {
  if (!isAbsolute(root) || resolve(root) !== root || root === "/") throw new Error("operator-session-checkpoint-unsafe-path");
  let current = await openSafe("/", true);
  try {
    for (const segment of root.slice(1).split("/")) {
      const previous = current;
      current = await openSafe(child(previous, segment), true);
      await previous.close();
    }
    return current;
  } catch (error) {
    await current.close();
    throw error;
  }
}

async function withHandle<T>(handle: Promise<Handle>, operation: (handle: Handle) => Promise<T>): Promise<T> {
  const resource = await handle;
  try { return await operation(resource); }
  finally { await resource.close(); }
}

async function readSession(root: string, sessionId: string): Promise<Uint8Array> {
  return withHandle(openRoot(root), (sessions) =>
    withHandle(openSafe(child(sessions, workspace), true), (working) =>
      withHandle(openSafe(child(working, sessionId), true), (current) =>
        withHandle(openSafe(child(current, sessionFile), false), async (file) => {
          const before = await file.stat();
          if (!before.size) throw new Error("operator-session-checkpoint-partial");
          if (before.size > maxFileBytes) throw new Error("operator-session-checkpoint-too-large");
          const bytes = new Uint8Array(before.size);
          let offset = 0;
          while (offset < bytes.byteLength) {
            const { bytesRead } = await file.read(bytes, offset, bytes.byteLength - offset, offset);
            if (!bytesRead) throw new Error("operator-session-checkpoint-partial");
            offset += bytesRead;
          }
          const after = await file.stat();
          if (after.size !== before.size || after.ctimeMs !== before.ctimeMs || after.mtimeMs !== before.mtimeMs || after.nlink !== 1) {
            throw new Error("operator-session-checkpoint-partial");
          }
          return bytes;
        }))));
}

async function installSession(root: string, sessionId: string, bytes: Uint8Array): Promise<void> {
  await withHandle(openRoot(root), async (sessions) => {
    const workspacePath = child(sessions, workspace);
    try { mkdirSync(workspacePath, { mode: 0o700 }); }
    catch (error) { if ((error as { code?: string }).code !== "EEXIST") throw error; }
    await withHandle(openSafe(workspacePath, true), async (working) => {
      const destination = child(working, sessionId);
      mkdirSync(destination, { mode: 0o700 });
      try {
        await withHandle(openSafe(destination, true), async (current) => {
          const prepared = child(current, ".checkpoint-" + randomUuid());
          writeFileSync(prepared, bytes, { mode: 0o600, flag: "wx", flush: true });
          try { linkSync(prepared, child(current, sessionFile)); }
          finally { unlinkSync(prepared); }
        });
      } catch (error) {
        try { rmdirSync(destination); } catch { /* Preserve files already linked. */ }
        throw error;
      }
    });
  });
}

function encryptionEnvelope(value: Partial<EncryptedValue> | null, keyId: string): EncryptedValue {
  if (!value || value.keyId !== keyId || (value.algorithm !== "aes-256-gcm" && value.algorithm !== "openbao-transit")
    || typeof value.ciphertext !== "string" || !value.ciphertext.length || typeof value.iv !== "string" || typeof value.tag !== "string") {
    throw new Error("operator-session-checkpoint-invalid-envelope");
  }
  return { keyId, algorithm: value.algorithm, ciphertext: value.ciphertext, iv: value.iv, tag: value.tag };
}

function decodeEnvelope(bytes: Uint8Array, keyId: string): EncryptedValue {
  if (!bytes.byteLength || bytes.byteLength > maxEnvelopeBytes) throw new Error("operator-session-checkpoint-invalid-envelope");
  let value;
  try { value = JSON.parse(decoder.decode(bytes)); }
  catch { throw new Error("operator-session-checkpoint-invalid-envelope"); }
  return encryptionEnvelope(value, keyId);
}

/** Call with the old writer fenced and a quiescent 0.4.41 session. The result contains only ciphertext. */
export async function encryptDeepSeekCheckpoint(bytes: Uint8Array, scope: DeepSeekCheckpointScope, kms: KmsProvider, keyId: string): Promise<Uint8Array> {
  const header = scopeHeader(scope);
  validateSession(bytes, scope.sessionId);
  const payload = new Uint8Array(header.length + bytes.length);
  payload.set(header);
  payload.set(bytes, header.length);
  const encrypted = await kms.encrypt(payload, keyId);
  const envelope = encoder.encode(JSON.stringify(encryptionEnvelope(encrypted, keyId)));
  if (envelope.length > maxEnvelopeBytes) throw new Error("operator-session-checkpoint-too-large");
  return envelope;
}

export async function decryptDeepSeekCheckpoint(envelope: Uint8Array, scope: DeepSeekCheckpointScope, kms: KmsProvider, keyId: string): Promise<Uint8Array> {
  const header = scopeHeader(scope);
  const value = decodeEnvelope(envelope, keyId);
  const payload = await kms.decrypt(value);
  if (payload.length > header.length + maxFileBytes) throw new Error("operator-session-checkpoint-too-large");
  if (header.some((byte, index) => payload[index] !== byte)) throw new Error("operator-session-checkpoint-scope-mismatch");
  const bytes = payload.subarray(header.length);
  validateSession(bytes, scope.sessionId);
  return bytes;
}

/** Call with the old writer fenced and a quiescent 0.4.41 session. */
export async function packDeepSeekCheckpoint(root: string, scope: DeepSeekCheckpointScope, kms: KmsProvider, keyId: string): Promise<Uint8Array> {
  scopeHeader(scope);
  return encryptDeepSeekCheckpoint(await readSession(root, scope.sessionId), scope, kms, keyId);
}

/** Install into a fresh local session location owned by the destination container UID. */
export async function unpackDeepSeekCheckpoint(root: string, scope: DeepSeekCheckpointScope, kms: KmsProvider, keyId: string, envelope: Uint8Array): Promise<void> {
  await installSession(root, scope.sessionId, await decryptDeepSeekCheckpoint(envelope, scope, kms, keyId));
}
