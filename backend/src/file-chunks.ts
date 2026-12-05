import { open } from "node:fs/promises";

const chunkSize = 256 * 1024;
type FileHandle = Awaited<ReturnType<typeof open>>;

/** The bytes are reused after the consumer returns. Copy them only if they must be retained. */
export async function consumeFileChunks(path: string, consume: (bytes: Uint8Array<ArrayBuffer>) => void | Promise<void>): Promise<number> {
  const source = await open(path, "r");
  try {
    return await consumeFileRange(source, 0, Infinity, consume);
  } finally {
    await source.close();
  }
}

export async function consumeFileRange(source: FileHandle, start: number, length: number, consume: (bytes: Uint8Array<ArrayBuffer>) => void | Promise<void>): Promise<number> {
  if (length === 0) return 0;
  const bytes = new Uint8Array(chunkSize);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await source.read(bytes, 0, Math.min(bytes.length, length - offset), start + offset);
    if (bytesRead === 0) break;
    await consume(bytesRead === bytes.length ? bytes : bytes.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return offset;
}
