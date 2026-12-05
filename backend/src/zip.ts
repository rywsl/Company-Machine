const LOCAL_FILE = 0x04034b50;
const CENTRAL_FILE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

export function updateZipCrc(bytes: Uint8Array, value = 0xffffffff): number {
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function crc32(bytes: Uint8Array): number { return (updateZipCrc(bytes) ^ 0xffffffff) >>> 0; }

function u16(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);
}

function u32(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function read16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function read32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function safeName(name: string): void {
  if (!name || name.startsWith("/") || /^[A-Za-z]:[\\/]/.test(name) || name.includes("\\") || name.includes("\0")
    || name.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("unsafe ZIP path");
}

export async function createZip(entries: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array> {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  let count = 0;
  for (const [name, content] of [...entries.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    safeName(name);
    if (count >= 65_535 || content.byteLength > 0xffffffff) throw new Error("ZIP is too large");
    const nameBytes = new TextEncoder().encode(name);
    const checksum = crc32(content);
    const header = concat([
      u32(LOCAL_FILE), u16(20), u16(0x800), u16(0), u16(0), u16(0), u32(checksum), u32(content.byteLength), u32(content.byteLength), u16(nameBytes.byteLength), u16(0), nameBytes,
    ]);
    local.push(header, content);
    const centralHeader = concat([
      u32(CENTRAL_FILE), u16(20), u16(20), u16(0x800), u16(0), u16(0), u16(0), u32(checksum), u32(content.byteLength), u32(content.byteLength), u16(nameBytes.byteLength), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameBytes,
    ]);
    central.push(centralHeader);
    offset += header.byteLength + content.byteLength;
    count += 1;
  }
  const centralBytes = concat(central);
  const end = concat([u32(END_OF_CENTRAL_DIRECTORY), u16(0), u16(0), u16(count), u16(count), u32(centralBytes.byteLength), u32(offset), u16(0)]);
  return concat([...local, centralBytes, end]);
}

async function inflate(bytes: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const content = new Uint8Array(expectedSize);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > expectedSize) {
        await reader.cancel().catch(() => undefined);
        throw new Error("ZIP entry exceeds declared size");
      }
      content.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== expectedSize) throw new Error("ZIP entry checksum mismatch");
  return content;
}

export async function readZip(bytes: Uint8Array, maxSize = 64 * 1024 * 1024, options: { storedOnly?: boolean } = {}): Promise<Map<string, Uint8Array>> {
  if (bytes.byteLength > maxSize) throw new Error("ZIP is too large");
  const start = Math.max(0, bytes.byteLength - 65_557);
  let end = -1;
  for (let offset = bytes.byteLength - 22; offset >= start; offset -= 1) {
    if (read32(bytes, offset) === END_OF_CENTRAL_DIRECTORY) { end = offset; break; }
  }
  if (end < 0 || end + 22 > bytes.byteLength) throw new Error("ZIP end record is missing");
  const disk = read16(bytes, end + 4);
  const centralDisk = read16(bytes, end + 6);
  const count = read16(bytes, end + 10);
  const centralSize = read32(bytes, end + 12);
  const centralOffset = read32(bytes, end + 16);
  if (disk !== 0 || centralDisk !== 0 || read16(bytes, end + 8) !== count || centralOffset + centralSize > end) throw new Error("ZIP central directory is invalid");
  const output = new Map<string, Uint8Array>();
  let totalSize = 0;
  let offset = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.byteLength || read32(bytes, offset) !== CENTRAL_FILE) throw new Error("ZIP central entry is invalid");
    const flags = read16(bytes, offset + 8);
    const method = read16(bytes, offset + 10);
    const checksum = read32(bytes, offset + 16);
    const compressedSize = read32(bytes, offset + 20);
    const uncompressedSize = read32(bytes, offset + 24);
    const nameSize = read16(bytes, offset + 28);
    const extraSize = read16(bytes, offset + 30);
    const commentSize = read16(bytes, offset + 32);
    const localOffset = read32(bytes, offset + 42);
    const name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
    safeName(name);
    if (output.has(name) || (flags & 1) !== 0 || (flags & 8) !== 0 || method !== 0 && (method !== 8 || options.storedOnly)) throw new Error("ZIP entry is unsupported");
    if (uncompressedSize > maxSize - totalSize) throw new Error("ZIP expanded content is too large");
    if (localOffset + 30 > bytes.byteLength || read32(bytes, localOffset) !== LOCAL_FILE) throw new Error("ZIP local entry is invalid");
    const localNameSize = read16(bytes, localOffset + 26);
    const localExtraSize = read16(bytes, localOffset + 28);
    const localFlags = read16(bytes, localOffset + 6);
    const localMethod = read16(bytes, localOffset + 8);
    const localName = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameSize));
    if (localName !== name || localFlags !== flags || localMethod !== method) throw new Error("ZIP local entry does not match central directory");
    const dataStart = localOffset + 30 + localNameSize + localExtraSize;
    if (dataStart + compressedSize > bytes.byteLength) throw new Error("ZIP entry exceeds archive");
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    const content = method === 0 ? new Uint8Array(compressed) : await inflate(compressed, uncompressedSize);
    if (content.byteLength !== uncompressedSize || crc32(content) !== checksum) throw new Error("ZIP entry checksum mismatch");
    totalSize += content.byteLength;
    output.set(name, content);
    offset += 46 + nameSize + extraSize + commentSize;
  }
  return output;
}
