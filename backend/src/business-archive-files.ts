import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { updateZipCrc } from "./zip";
import { consumeFileChunks, consumeFileRange } from "./file-chunks";

type FileHandle = Awaited<ReturnType<typeof open>>;
const localFile = 0x04034b50;
const centralFile = 0x02014b50;
const endOfDirectory = 0x06054b50;
const zip64End = 0x06064b50;
const zip64Locator = 0x07064b50;
const maxUint32 = 0xffffffff;
const utf8 = 0x800;
const entryDataDescriptor = 0x08;
const decoder = new TextDecoder("utf-8", { fatal: true });

function safeArchivePath(path: string): string {
  if (!path || path.normalize("NFC") !== path || path.split("/").some((part) =>
    !part || part === "." || part === ".." || /[\\:\x00-\x1f<>|?*"]|[ .]$/.test(part)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("unsafe business archive path");
  return path;
}

class ArchiveReader {
  constructor(readonly file: FileHandle, readonly size: number) {}

  async read(offset: number, length: number): Promise<Buffer> {
    if (!Number.isSafeInteger(offset + length) || offset < 0 || offset + length > this.size) throw new Error("archive record is outside file");
    const bytes = Buffer.alloc(length);
    let completed = 0;
    while (completed < length) {
      const result = await this.file.read(bytes, completed, length - completed, offset + completed);
      if (result.bytesRead === 0) throw new Error("truncated archive");
      completed += result.bytesRead;
    }
    return bytes;
  }

  range(offset: number, length: number) {
    let remaining = length;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (controller) => {
        if (remaining === 0) {
          controller.close();
          return;
        }
        const bytes = await this.read(offset, Math.min(remaining, 64 * 1024));
        controller.enqueue(bytes);
        offset += bytes.length;
        remaining -= bytes.length;
      },
    });
  }
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("archive offset cannot be represented by the filesystem");
  return Number(value);
}

function directoryEnd(entries: number, size: number, offset: number): Buffer {
  const records = Buffer.alloc(98);
  records.writeUInt32LE(zip64End, 0);
  records.writeBigUInt64LE(44n, 4);
  records.writeUInt16LE(45, 12);
  records.writeUInt16LE(45, 14);
  records.writeBigUInt64LE(BigInt(entries), 24);
  records.writeBigUInt64LE(BigInt(entries), 32);
  records.writeBigUInt64LE(BigInt(size), 40);
  records.writeBigUInt64LE(BigInt(offset), 48);
  records.writeUInt32LE(zip64Locator, 56);
  records.writeBigUInt64LE(BigInt(offset + size), 64);
  records.writeUInt32LE(1, 72);
  records.writeUInt32LE(endOfDirectory, 76);
  records.writeUInt16LE(0xffff, 84);
  records.writeUInt16LE(0xffff, 86);
  records.writeUInt32LE(maxUint32, 88);
  records.writeUInt32LE(maxUint32, 92);
  return records;
}

function zip64Extra(...values: number[]): Buffer {
  const extra = Buffer.alloc(4 + 8 * values.length);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(extra.length - 4, 2);
  values.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + 8 * index));
  return extra;
}

export async function writeBusinessZip(path: string, files: ReadonlyMap<string, string>): Promise<void> {
  // Keep the central directory on disk as well, so the writer is bounded by a file chunk.
  const central = path + ".central";
  const directory = await open(central, "wx");
  try {
    const output = await open(path, "wx");
    try {
      let offset = 0;
      let directorySize = 0;
      for (const [name, source] of files) {
        const encoded = Buffer.from(safeArchivePath(name));
        if (encoded.length > 0xffff) throw new Error("ZIP entry name exceeds the format limit");
        const { size } = await stat(source);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(localFile, 0);
        header.writeUInt16LE(45, 4);
        let state = 0xffffffff;
        const measured = size ? await consumeFileChunks(source, (bytes) => { state = updateZipCrc(bytes, state); }) : 0;
        if (measured !== size) throw new Error("ZIP input changed during packaging");
        const checksum = (state ^ 0xffffffff) >>> 0;
        header.writeUInt16LE(utf8, 6);
        header.writeUInt32LE(checksum, 14);
        header.writeUInt32LE(maxUint32, 18);
        header.writeUInt32LE(maxUint32, 22);
        header.writeUInt16LE(encoded.length, 26);
        const extra = zip64Extra(size, size);
        header.writeUInt16LE(extra.length, 28);
        await writeAll(output, Buffer.concat([header, encoded, extra]));
        let writtenState = 0xffffffff;
        const written = size ? await consumeFileChunks(source, async (bytes) => {
          writtenState = updateZipCrc(bytes, writtenState);
          await writeAll(output, bytes);
        }) : 0;
        if (written !== size || ((writtenState ^ 0xffffffff) >>> 0) !== checksum) throw new Error("ZIP input changed during packaging");
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(centralFile, 0);
        entry.writeUInt16LE(45, 4);
        entry.writeUInt16LE(45, 6);
        entry.writeUInt16LE(utf8, 8);
        entry.writeUInt32LE(checksum, 16);
        entry.writeUInt32LE(maxUint32, 20);
        entry.writeUInt32LE(maxUint32, 24);
        entry.writeUInt16LE(encoded.length, 28);
        const centralExtra = zip64Extra(size, size, offset);
        entry.writeUInt16LE(centralExtra.length, 30);
        entry.writeUInt32LE(maxUint32, 42);
        const directoryEntry = Buffer.concat([entry, encoded, centralExtra]);
        await writeAll(directory, directoryEntry);
        directorySize += directoryEntry.length;
        offset += header.length + encoded.length + extra.length + size;
      }
      await consumeFileChunks(central, (bytes) => writeAll(output, bytes));
      await writeAll(output, directoryEnd(files.size, directorySize, offset));
      await output.close();
    } catch (error) {
      await output.close().catch(() => undefined);
      await rm(path, { force: true }).catch(() => undefined);
      throw error;
    }
  } finally {
    await directory.close();
    await rm(central, { force: true });
  }
}

async function writeAll(file: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.length) {
    const result = await file.write(bytes, offset, bytes.length - offset, null);
    if (!result.bytesWritten) throw new Error("archive write made no progress");
    offset += result.bytesWritten;
  }
}

async function zipDirectory(reader: ArchiveReader): Promise<{ count: number; start: number; size: number }> {
  const tailOffset = Math.max(0, reader.size - 65_557);
  const tail = await reader.read(tailOffset, reader.size - tailOffset);
  for (let offset = tail.length - 22; offset >= 0; offset -= 1) {
    if (tail.readUInt32LE(offset) !== endOfDirectory || offset + 22 + tail.readUInt16LE(offset + 20) !== tail.length) continue;
    if (tail.readUInt32LE(offset + 4) !== 0 || tail.readUInt16LE(offset + 8) !== tail.readUInt16LE(offset + 10)) throw new Error("split ZIP archive is unsupported");
    const count = tail.readUInt16LE(offset + 10);
    const size = tail.readUInt32LE(offset + 12);
    const start = tail.readUInt32LE(offset + 16);
    const end = tailOffset + offset;
    if (count !== 0xffff && size !== maxUint32 && start !== maxUint32) {
      if (start + size !== end) throw new Error("ZIP directory has an invalid extent");
      return { count, start, size };
    }
    const locator = await reader.read(end - 20, 20);
    if (locator.readUInt32LE(0) !== zip64Locator || locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) throw new Error("invalid ZIP64 locator");
    const recordOffset = safeNumber(locator.readBigUInt64LE(8));
    const record = await reader.read(recordOffset, 56);
    if (record.readUInt32LE(0) !== zip64End || recordOffset + 12 + safeNumber(record.readBigUInt64LE(4)) !== end - 20
      || record.readBigUInt64LE(16) !== 0n || record.readBigUInt64LE(24) !== record.readBigUInt64LE(32)) throw new Error("invalid ZIP64 directory");
    const directoryStart = safeNumber(record.readBigUInt64LE(48));
    const directorySize = safeNumber(record.readBigUInt64LE(40));
    if (directoryStart + directorySize !== recordOffset) throw new Error("ZIP64 directory has an invalid extent");
    return { count: safeNumber(record.readBigUInt64LE(32)), start: directoryStart, size: directorySize };
  }
  throw new Error("ZIP directory is missing");
}

function zipSizes(header: Buffer, extra: Buffer): [number, number, number] {
  const values: [number, number, number] = [header.readUInt32LE(24), header.readUInt32LE(20), header.readUInt32LE(42)];
  if (values.every((value) => value !== maxUint32)) return values;
  for (let cursor = 0; cursor + 4 <= extra.length;) {
    const length = extra.readUInt16LE(cursor + 2);
    const content = cursor + 4;
    if (content + length > extra.length) break;
    if (extra.readUInt16LE(cursor) === 1) {
      let position = content;
      for (let index = 0; index < values.length; index += 1) if (values[index] === maxUint32) {
        if (position + 8 > content + length) throw new Error("truncated ZIP64 extra field");
        values[index] = safeNumber(extra.readBigUInt64LE(position));
        position += 8;
      }
      return values;
    }
    cursor = content + length;
  }
  throw new Error("ZIP64 sizes are missing");
}

export async function extractBusinessZip(path: string, destination: string): Promise<void> {
  return visitZipFiles(path, async ({ name, mode, extract }) => {
    if ((mode & 0xf000) !== 0 && (mode & 0xf000) !== 0x8000) throw new Error("ZIP entry is not a regular file");
    await extract(join(destination, safeArchivePath(name)));
  });
}

/** Shared streaming decoder. Callers decide which entry types to accept and where to write them. */
export async function visitZipFiles(path: string, visit: (entry: {
  name: string; mode: number; size: number; extract: (destination: string) => Promise<void>;
}) => Promise<void>): Promise<void> {
  const file = await open(path, "r");
  try {
    const reader = new ArchiveReader(file, (await file.stat()).size);
    const directory = await zipDirectory(reader);
    const names = new Set<string>();
    let cursor = directory.start;
    for (let index = 0; index < directory.count; index += 1) {
      const header = await reader.read(cursor, 46);
      if (header.readUInt32LE(0) !== centralFile || header.readUInt16LE(34) !== 0) throw new Error("invalid ZIP entry");
      const nameLength = header.readUInt16LE(28);
      const extraLength = header.readUInt16LE(30);
      const raw = await reader.read(cursor + 46, nameLength + extraLength);
      cursor += 46 + raw.length + header.readUInt16LE(32);
      if (cursor > directory.start + directory.size) throw new Error("ZIP entry is outside the central directory");
      const name = decoder.decode(raw.subarray(0, nameLength));
      const key = safeArchivePath(name.replace(/\/$/, "")).toLowerCase();
      if (names.has(key)) throw new Error("duplicate archive path");
      names.add(key);
      const mode = header.readUInt32LE(38) >>> 16;
      const flags = header.readUInt16LE(8);
      const method = header.readUInt16LE(10);
      if ((flags & ~(utf8 | entryDataDescriptor | 6)) || ![0, 8].includes(method)) throw new Error("unsupported ZIP entry");
      const [size, compressed, offset] = zipSizes(header, raw.subarray(nameLength));
      if (method === 0 && compressed !== size) throw new Error("stored ZIP size mismatch");
      const local = await reader.read(offset, 30);
      if (local.readUInt32LE(0) !== localFile || local.readUInt16LE(6) !== flags || local.readUInt16LE(8) !== method
        || local.readUInt16LE(26) !== nameLength) throw new Error("ZIP headers disagree");
      if (!(await reader.read(offset + 30, nameLength)).equals(raw.subarray(0, nameLength))) throw new Error("ZIP filenames disagree");
      const start = offset + 30 + nameLength + local.readUInt16LE(28);
      if (!Number.isSafeInteger(start + compressed) || start + compressed > directory.start) throw new Error("ZIP file data overlaps its directory");
      await visit({ name, mode, size, extract: destination =>
        extractZipEntry(reader, destination, start, compressed, size, method, header.readUInt32LE(16)) });
    }
    if (cursor !== directory.start + directory.size) throw new Error("unexpected ZIP directory entries");
  } finally {
    await file.close();
  }
}

async function extractZipEntry(reader: ArchiveReader, destination: string, start: number, compressed: number, size: number, method: number, crc: number): Promise<void> {
  let checksum = 0xffffffff;
  const inspect = (chunk: Uint8Array) => {
    checksum = updateZipCrc(chunk, checksum);
  };
  const written = method === 8
    ? await writeArchiveStream(destination, reader.range(start, compressed).pipeThrough(new DecompressionStream("deflate-raw")), size, inspect)
    : await extractStored(reader.file, destination, start, size, inspect);
  if (written !== size || (checksum ^ 0xffffffff) >>> 0 !== crc) throw new Error("ZIP entry checksum mismatch");
}

async function extractStored(source: FileHandle, destination: string, offset: number, length: number, inspect?: (chunk: Uint8Array) => void): Promise<number> {
  await mkdir(dirname(destination), { recursive: true });
  const output = await open(destination, "wx");
  try {
    return await consumeFileRange(source, offset, length, async (chunk) => {
      inspect?.(chunk);
      await writeAll(output, chunk);
    });
  } finally {
    await output.close();
  }
}

export async function writeArchiveStream(destination: string, stream: ReadableStream<Uint8Array>, length?: number, inspect?: (chunk: Uint8Array) => void): Promise<number> {
  await mkdir(dirname(destination), { recursive: true });
  const output = await open(destination, "wx");
  const input = stream.getReader();
  let written = 0;
  try {
    for (;;) {
      const chunk = await input.read();
      if (chunk.done) return written;
      written += chunk.value.length;
      if (length !== undefined && written > length) throw new Error("archive stream exceeds declared size");
      inspect?.(chunk.value);
      await writeAll(output, chunk.value);
    }
  } finally {
    await input.cancel().catch(() => undefined);
    input.releaseLock();
    await output.close();
  }
}

const tarBlockSize = 512;
const tarEmptyBlock = Buffer.alloc(tarBlockSize);
const tarName = /^(?:manifest\.json|business\.json|blobs\/[a-f0-9]{64})$/;

function tarNumber(field: Buffer): number {
  if ((field[0] & 0x80) !== 0) {
    if (field[0] !== 0x80) throw new Error("invalid TAR size");
    let value = 0n;
    for (const byte of field.subarray(1)) value = (value << 8n) + BigInt(byte);
    return safeNumber(value);
  }
  const octal = field.toString("latin1").replace(/[\0 ]+$/, "").trimStart();
  if (!/^[0-7]+$/.test(octal)) throw new Error("invalid TAR numeric field");
  return Number.parseInt(octal, 8);
}

function tarChecksum(header: Buffer): number {
  let checksum = 0;
  for (let index = 0; index < tarBlockSize; index++) checksum += index >= 148 && index < 156 ? 32 : header[index];
  return checksum;
}

export async function writeBusinessTar(path: string, files: ReadonlyMap<string, string>): Promise<void> {
  const output = await open(path, "wx");
  try {
    for (const [name, source] of files) {
      if (!tarName.test(name)) throw new Error("invalid legacy TAR entry");
      const { size } = await stat(source);
      const header = Buffer.alloc(tarBlockSize);
      header.write(name);
      header.write("0000600", 100);
      header.write("0000000", 108);
      header.write("0000000", 116);
      if (size < 8 ** 11) header.write(size.toString(8).padStart(11, "0"), 124);
      else {
        header[124] = 0x80;
        header.writeBigUInt64BE(BigInt(size), 128);
      }
      header.write("00000000000", 136);
      header[156] = 48;
      header.write("ustar", 257);
      header.write("00", 263);
      header.write(tarChecksum(header).toString(8).padStart(6, "0") + "\0 ", 148);
      await writeAll(output, header);
      const written = size ? await consumeFileChunks(source, (bytes) => writeAll(output, bytes)) : 0;
      if (written !== size) throw new Error("TAR input changed during packaging");
      await writeAll(output, tarEmptyBlock.subarray(0, (tarBlockSize - size % tarBlockSize) % tarBlockSize));
    }
    await writeAll(output, Buffer.alloc(2 * tarBlockSize));
    await output.close();
  } catch (error) {
    await output.close().catch(() => undefined);
    await rm(path, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function extractBusinessTar(path: string, destination: string): Promise<void> {
  const file = await open(path, "r");
  try {
    const reader = new ArchiveReader(file, (await file.stat()).size);
    const names = new Set<string>();
    let offset = 0;
    let end = 0;
    while (offset < reader.size) {
      const header = await reader.read(offset, tarBlockSize);
      offset += tarBlockSize;
      if (header.equals(tarEmptyBlock)) {
        end++;
        continue;
      }
      if (end) throw new Error("unexpected data after TAR end");
      const name = header.subarray(0, 100).toString("latin1").replace(/\0+$/, "");
      if (!tarName.test(name) || names.has(name) || (header[156] !== 0 && header[156] !== 48)
        || header.subarray(157, 257).some(Boolean) || header.subarray(345, 500).some(Boolean)
        || tarNumber(header.subarray(148, 156)) !== tarChecksum(header)) throw new Error("invalid TAR entry");
      names.add(name);
      const size = tarNumber(header.subarray(124, 136));
      const next = offset + Math.ceil(size / tarBlockSize) * tarBlockSize;
      if (!Number.isSafeInteger(next) || next > reader.size) throw new Error("TAR entry is outside archive");
      const target = join(destination, name);
      if (await extractStored(reader.file, target, offset, size) !== size) throw new Error("TAR entry is truncated");
      offset = next;
    }
    if (end < 2 || !names.has("manifest.json") || !names.has("business.json")) throw new Error("incomplete TAR archive");
  } finally {
    await file.close();
  }
}
