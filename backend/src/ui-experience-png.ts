import { crc32, inflateSync } from "node:zlib";

// Deliberately narrow input: bounded, 8-bit, non-interlaced RGB/RGBA Chrome viewport screenshots.
// Decode once per capture. Only a separately approved icon crop crosses the native boundary.
export type UiPixels = { bytes: Uint8Array; width: number; height: number; channels: 3 | 4 };
const invalid = () => new Error("Unsupported browser screenshot");
function paeth(a: number, b: number, c: number) {
  const p = a + b - c,
    x = Math.abs(p - a),
    y = Math.abs(p - b),
    z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

export function decodeChromeViewport(png: Uint8Array): UiPixels {
  if (png.length < 45 || png.length > 48 * 1024 * 1024 || ![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => png[i] === v))
    throw invalid();
  const input = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Uint8Array[] = [];
  let pos = 8,
    width = 0,
    height = 0,
    channels: 3 | 4 = 3,
    ended = false;
  for (let count = 0; pos <= png.length - 12 && count < 2048; count++) {
    const n = input.getUint32(pos),
      type = input.getUint32(pos + 4),
      start = pos + 8,
      end = start + n;
    if (end + 4 > png.length || crc32(png.subarray(pos + 4, end)) >>> 0 !== input.getUint32(end)) throw invalid();
    pos = end + 4;
    if (type === 0x49484452) {
      if (count !== 0 || n !== 13) throw invalid();
      width = input.getUint32(start);
      height = input.getUint32(start + 4);
      if (
        !width ||
        !height ||
        width > 8192 ||
        height > 8192 ||
        width * height > 16777216 ||
        png[start + 8] !== 8 ||
        ![2, 6].includes(png[start + 9]) ||
        png[start + 10] ||
        png[start + 11] ||
        png[start + 12]
      )
        throw invalid();
      channels = png[start + 9] === 2 ? 3 : 4;
    } else if (!width) throw invalid();
    else if (type === 0x49444154) chunks.push(png.subarray(start, end));
    else if (type === 0x49454e44) {
      if (n || pos !== png.length) throw invalid();
      ended = true;
      break;
    } else if ((type & 0x20000000) === 0 || type === 0x74524e53) throw invalid();
  }
  if (!ended || !chunks.length) throw invalid();
  const stride = width * channels;
  const expected = (stride + 1) * height;
  const raw: Uint8Array = inflateSync(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks), { maxOutputLength: expected });
  if (raw.length !== expected) throw invalid();
  // Unfilter in-place, overwriting the leading filter byte only after reading it.
  for (let row = 0; row < height; row++) {
    const dest = row * stride,
      source = dest + row,
      filter = raw[source];
    if (filter > 4) throw invalid();
    if (!filter || (filter === 2 && !row)) {
      raw.copyWithin(dest, source + 1, source + 1 + stride);
      continue;
    }
    if (filter === 2) {
      // Fast Chrome screenshots commonly use Up for every row. No left
      // neighbor or per-channel prediction is needed. Uint8Array wraps sums.
      for (let col = 0; col < stride; col++) raw[dest + col] = raw[source + 1 + col] + raw[dest - stride + col];
      continue;
    }
    for (let col = 0; col < stride; col++) {
      const i = dest + col;
      const a = col >= channels ? raw[i - channels] : 0,
        b = row ? raw[i - stride] : 0,
        c = row && col >= channels ? raw[i - stride - channels] : 0;
      raw[i] =
        raw[source + col + 1] + (filter === 1 ? a : filter === 3 ? (a + b) >>> 1 : paeth(a, b, c));
    }
  }
  return { width, height, channels, bytes: raw.subarray(0, stride * height) };
}
