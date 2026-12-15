import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { Substitution } from "./archive-linked-credentials";
import { consumeFileRange } from "./file-chunks";

type File = Awaited<ReturnType<typeof open>>;
const blockSize = 512;
const copyTerminator = "\\.\n\n\n";
const commitmentPrefix = "-- MAO credential placeholders sha256 ";
const encode = new TextEncoder();
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const escapes: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\" };
const copyEscapes = Object.fromEntries(Object.entries(escapes).map(([key, value]) => [value, "\\" + key]));
const roundToBlock = (size: number) => Math.ceil(size / blockSize) * blockSize;
const escapePattern = (input: string) => input.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
const jsonEscape = (input: string) => JSON.stringify(input).slice(1, -1);
const zero = (bytes: Uint8Array) => bytes.every(value => value === 0);

function formatError(): never {
  throw new Error("invalid PostgreSQL credential archive format");
}

function unsupported(): never {
  throw new Error("a vault credential appears in an unsupported PostgreSQL archive section");
}

function numberField(bytes: Uint8Array): number {
  let value: number;
  if (bytes[0] === 0x80) value = bytes.subarray(1).reduce((sum, next) => sum * 256 + next, 0);
  else {
    const field = Buffer.from(bytes).toString("ascii").replace(/[\0 ]+$/, "");
    if (!/^[0-7]+$/.test(field)) formatError();
    value = Number.parseInt(field, 8);
  }
  if (!Number.isSafeInteger(value)) formatError();
  return value;
}

function checksum(header: Uint8Array) {
  return header.reduce((sum, next, index) => sum + (index >= 148 && index < 156 ? 32 : next), 0);
}

export function nativePostgresCredentialCommitment(placeholders: readonly string[]) {
  return createHash("sha256").update(JSON.stringify([...placeholders].sort())).digest("hex");
}

function member(header: Uint8Array, members: Set<string>, offset: number, fileSize: number) {
  const name = Buffer.from(header.subarray(0, 100)).toString("utf8").split("\0", 1)[0] as string;
  if ((header[156] !== 0 && header[156] !== 48) || !zero(header.subarray(345, 500)) || members.has(name)
    || (!members.size && name !== "toc.dat") || !/^(toc\.dat|restore\.sql|\d+\.dat|blob_\d+\.dat|blobs(?:_\d+)?\.toc)$/.test(name)
    || checksum(header) !== numberField(header.subarray(148, 156))) formatError();
  members.add(name);
  const size = numberField(header.subarray(124, 136));
  const padded = roundToBlock(size);
  if (offset + blockSize + padded > fileSize) formatError();
  return { name, size, padded };
}

function newHeader(header: Uint8Array, size: number): Uint8Array {
  const result = header.slice();
  if (size < 8 ** 11) result.set(encode.encode(size.toString(8).padStart(11, "0") + " "), 124);
  else {
    result[124] = 0x80;
    for (let remaining = size, offset = 135; offset > 124; offset--, remaining = Math.floor(remaining / 256)) result[offset] = remaining % 256;
  }
  result.set(encode.encode(checksum(result).toString(8).padStart(7, "0") + " "), 148);
  return result;
}

async function exact(source: File, position: number, length: number) {
  const result = new Uint8Array(length);
  for (let read = 0; read < length;) {
    const { bytesRead } = await source.read(result, read, length - read, position + read);
    if (!bytesRead) formatError();
    read += bytesRead;
  }
  return result;
}

async function write(target: File, bytes: Uint8Array, position: number) {
  for (let written = 0; written < bytes.byteLength;) {
    const { bytesWritten } = await target.write(bytes, written, bytes.byteLength - written, position + written);
    if (!bytesWritten) throw new Error("PostgreSQL credential archive write stopped");
    written += bytesWritten;
  }
}

function matchers(substitutions: readonly Substitution[]) {
  const values = new Map<string, Substitution>();
  const unsupportedTokens = new Set<string>();
  for (const item of substitutions) {
    if (!item.from || item.to.includes("\0")) throw new Error("invalid PostgreSQL archive credential substitution");
    values.set(item.from, item);
    const escaped = jsonEscape(item.from);
    for (const token of [item.from, escaped, item.from.replace(/'/g, "''"), item.from.replace(/\\/g, "\\\\").replace(/'/g, "''")]) {
      if (token) unsupportedTokens.add(token);
    }
  }
  return {
    values,
    text: new RegExp([...values.keys()].sort((a, b) => b.length - a.length).map(escapePattern).join("|"), "g"),
    raw: [...unsupportedTokens].map(value => Buffer.from(value, "utf8")),
  };
}

function replaceCopyValue(value: string, match: ReturnType<typeof matchers>, depth = 0): string {
  const exactMatch = match.values.get(value);
  if (exactMatch) { exactMatch.onMatch?.(); return exactMatch.to; }
  const replace = (text: string) => text.replace(match.text, part => {
    const item = match.values.get(part)!;
    item.onMatch?.();
    return item.to;
  });
  // Preserve JSON whitespace and unchanged strings while escaping new credential bytes inside matched strings.
  if (depth < 24 && /^\s*[[{"]/.test(value)) {
    let json = false;
    try { JSON.parse(value); json = true; } catch { /* Ordinary COPY text may also start with a JSON delimiter. */ }
    if (json) return value.replace(/"(?:[^"\\]|\\.)*"/g, token => {
      const before = JSON.parse(token) as string;
      const after = replaceCopyValue(before, match, depth + 1);
      return before === after ? token : JSON.stringify(after);
    });
  }
  return replace(value);
}

function convertCopyField(input: string, match: ReturnType<typeof matchers>): string {
  if (input === "\\N") return input;
  // These are the only escapes emitted by PostgreSQL COPY TO in text format.
  // Reject other escape forms instead of interpreting potentially structural bytes.
  const value = input.replace(/\\(.)/g, (_, key: string) => Object.hasOwn(escapes, key) ? escapes[key] : formatError());
  if (input.endsWith("\\") && /(?<!\\)(?:\\\\)*\\$/.test(input)) formatError();
  // bytea emits hex by default, but its wire representation is ambiguous with an ordinary text value.
  if (/^\\x(?:[0-9a-f]{2})+$/i.test(value)) {
    const binary = Buffer.from(value.slice(2), "hex");
    if (match.raw.some(secret => binary.includes(secret))) unsupported();
  }
  const converted = replaceCopyValue(value, match);
  return value === converted ? input : converted.replace(/[\\\b\f\n\r\t\v]/g, char => copyEscapes[char]);
}

async function rewriteTable(source: File, sourceOffset: number, size: number, target: File, targetOffset: number,
  match: ReturnType<typeof matchers>): Promise<number> {
  let tail: Buffer[] = [];
  let end = "";
  let written = 0;
  const length = await consumeFileRange(source, sourceOffset, size, async chunk => {
    const newline = chunk.lastIndexOf(10);
    if (newline < 0) { tail.push(Buffer.from(chunk)); return; }
    const prefix = chunk.subarray(0, newline);
    const lines = decode.decode(tail.length ? Buffer.concat([...tail, prefix]) : prefix).split("\n");
    const output = lines.map(line => {
      if (end || line === "\\.") {
        end += line + "\n";
        if (!copyTerminator.startsWith(end)) formatError();
        return line;
      }
      return line.split("\t").map(field => convertCopyField(field, match)).join("\t");
    }).join("\n") + "\n";
    const converted = encode.encode(output);
    await write(target, converted, targetOffset + written);
    written += converted.byteLength;
    tail = newline + 1 < chunk.length ? [Buffer.from(chunk.subarray(newline + 1))] : [];
  });
  if (length !== size || tail.length || end !== copyTerminator) formatError();
  return written;
}

async function copyUnchanged(source: File, sourceOffset: number, length: number, target: File, targetOffset: number,
  tokens: ReturnType<typeof matchers>["raw"]) {
  const overlap = Math.max(0, ...tokens.map(item => item.byteLength - 1));
  let previous = Buffer.alloc(0);
  let copied = 0;
  const count = await consumeFileRange(source, sourceOffset, length, async chunk => {
    const combined = previous.length ? Buffer.concat([previous, chunk]) : Buffer.from(chunk);
    if (tokens.some(token => combined.includes(token))) unsupported();
    await write(target, chunk, targetOffset + copied);
    copied += chunk.byteLength;
    previous = combined.subarray(Math.max(0, combined.length - overlap));
  });
  if (count !== length) formatError();
}

/** Only PostgreSQL COPY table member data can be edited. DDL and binary members retain their exact bytes. */
export async function rewriteNativePostgresTar(sourcePath: string, destinationPath: string, substitutions: readonly Substitution[], commitPlaceholders = false) {
  if (!substitutions.length) throw new Error("PostgreSQL archive substitutions are missing");
  const matches = new Set<string>();
  const match = matchers(commitPlaceholders ? substitutions.map(item => ({ ...item, onMatch() { matches.add(item.to); item.onMatch?.(); } })) : substitutions);
  const source = await open(sourcePath, "r");
  try {
    const target = await open(destinationPath, "wx");
    try {
      const { size: sourceSize } = await source.stat();
      const members = new Set<string>();
      let input = 0;
      let output = 0;
      let committed = false;
      while (input < sourceSize) {
        const header = await exact(source, input, blockSize);
        if (zero(header)) {
          if (!members.has("toc.dat") || sourceSize % blockSize || sourceSize - input < 2 * blockSize
            || (commitPlaceholders && matches.size && !committed)) formatError();
          const length = await consumeFileRange(source, input, sourceSize - input, async chunk => {
            if (!zero(chunk)) formatError();
            await write(target, chunk, output);
            output += chunk.byteLength;
          });
          if (length !== sourceSize - input) formatError();
          return [...matches].sort();
        }
        const { name, size, padded } = member(header, members, input, sourceSize);
        if (match.raw.some(token => Buffer.from(header).includes(token))) unsupported();
        const padding = await exact(source, input + blockSize + size, padded - size);
        if (!zero(padding)) formatError();
        if (commitPlaceholders && members.has("restore.sql") && name !== "restore.sql") formatError();
        // pg_dump writes restore.sql last. Bind the requirement list to the authenticated dump bytes
        // even when the target trusts a local dump digest and there is no separate manifest signature.
        const note = commitPlaceholders && name === "restore.sql" && matches.size
          ? encode.encode(commitmentPrefix + nativePostgresCredentialCommitment([...matches]) + "\n") : undefined;
        if (note) { await write(target, note, output + blockSize); committed = true; }
        const length = /^\d+\.dat$/.test(name)
          ? await rewriteTable(source, input + blockSize, size, target, output + blockSize, match)
          : (await copyUnchanged(source, input + blockSize, size, target, output + blockSize + (note?.byteLength ?? 0), match.raw), size + (note?.byteLength ?? 0));
        await write(target, length === size ? header : newHeader(header, length), output);
        const paddedOutput = roundToBlock(length);
        await write(target, new Uint8Array(paddedOutput - length), output + blockSize + length);
        input += blockSize + padded;
        output += blockSize + paddedOutput;
      }
      formatError();
    } finally { await target.close(); }
  } finally { await source.close(); }
}

/** PostgreSQL custom dumps produced before the credential flow carry no embedded commitment. */
export async function readNativePostgresCredentialCommitment(path: string): Promise<string | undefined> {
  const source = await open(path, "r");
  try {
    if (Buffer.from(await exact(source, 0, 5)).toString("ascii") === "PGDMP") return;
    const { size: fileSize } = await source.stat();
    const members = new Set<string>();
    const noteLength = commitmentPrefix.length + 65;
    for (let offset = 0; offset < fileSize;) {
      const header = await exact(source, offset, blockSize);
      if (zero(header)) return;
      const { name, size, padded } = member(header, members, offset, fileSize);
      if (name === "restore.sql") {
        if (size < noteLength) return;
        const note = Buffer.from(await exact(source, offset + blockSize, noteLength)).toString("ascii");
        if (!note.startsWith(commitmentPrefix)) return;
        const digest = note.slice(commitmentPrefix.length, -1);
        if (!note.endsWith("\n") || !/^[a-f0-9]{64}$/.test(digest)) formatError();
        return digest;
      }
      offset += blockSize + padded;
    }
    formatError();
  } finally { await source.close(); }
}
