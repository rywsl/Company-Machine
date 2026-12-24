import { encodePerceptionPng } from "./browser-perception";
import { FactoryError } from "./legacy/errors";
import { digestBytes } from "./legacy/foundation";

export type PerceptionImageRequest = Readonly<{
  relevant: boolean;
  level: 0 | 1 | 2 | 3 | 4 | 5;
  regions?: readonly Readonly<{ ref: string; box: readonly number[] }>[];
  mosaic?: boolean;
}>;
export type PerceptionImageUsage = Readonly<{ visualTokens: number; images: number }>;
export type PerceptionImageHost<T> = Readonly<{
  leaseId: string;
  scopeId: string;
  sourceGeneration: string;
  frame: number;
  structureVersion: string | number;
  width: number;
  height: number;
  expiresAt: number;
  now: () => number;
  authorized: (box: readonly number[], ref?: string) => boolean;
  read: (box: number[]) => Uint8Array;
  estimate: (width: number, height: number, detail: "low" | "high") => number;
  charge: (usage: PerceptionImageUsage) => boolean;
  attach: (png: Uint8Array, width: number, height: number) => T;
}>;
export type PerceptionTile = Readonly<{
  number: string;
  sourceBox: readonly number[];
  imageBox: readonly number[];
  scaleX: number;
  scaleY: number;
}>;
export type PerceptionImageMetadata = Readonly<{
  leaseId: string;
  scopeId: string;
  sourceGeneration: string;
  frame: number;
  structureVersion: string | number;
  originalWidth: number;
  originalHeight: number;
  expiresAt: number;
  width: number;
  height: number;
  level: PerceptionImageRequest["level"];
  detail: "low" | "high";
  mosaic: boolean;
  inputAllowed: false;
  tiles: readonly PerceptionTile[];
  digest: string;
}>;
export type PerceptionImageResult<T> = Readonly<{
  metadata: PerceptionImageMetadata;
  attachment: T;
  usage: PerceptionImageUsage;
}>;
export type PerceptionPngCapture = Readonly<{
  metadata: PerceptionImageMetadata;
  png: Uint8Array;
  usage: PerceptionImageUsage;
}>;

function requireImage(ok: unknown): asserts ok {
  if (!ok) throw new FactoryError("PERCEPTION_IMAGE_DENIED", "Invalid, stale or unauthorized perception image");
}

function identifier(value: string) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

// Same bounds as the host's RGB viewport decoder. Also bound the work for a
// mosaic of many overlapping crops independently of its final scaled size.
const maxPixels = 16_777_216;
function checkDimensions(width: number, height: number) {
  requireImage(Number.isSafeInteger(width) && Number.isSafeInteger(height) &&
    width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= maxPixels);
}
function sourceOf(host: PerceptionImageHost<unknown>) {
  const { leaseId, scopeId, sourceGeneration, frame, structureVersion, width, height, expiresAt } = host;
  checkDimensions(width, height);
  requireImage(identifier(leaseId) && identifier(scopeId) && identifier(sourceGeneration) &&
    Number.isSafeInteger(frame) && frame >= 0 && Number.isFinite(expiresAt) &&
    (typeof structureVersion === "number" ? Number.isSafeInteger(structureVersion) && structureVersion >= 0 :
      identifier(structureVersion)));
  return { leaseId, scopeId, sourceGeneration, frame, structureVersion, originalWidth: width, originalHeight: height, expiresAt };
}
function checkLive(host: PerceptionImageHost<unknown>, source: ReturnType<typeof sourceOf>) {
  const now = host.now();
  requireImage(Number.isFinite(now) && now >= 0 && now < source.expiresAt &&
    source.expiresAt === host.expiresAt && source.leaseId === host.leaseId && source.scopeId === host.scopeId &&
    source.sourceGeneration === host.sourceGeneration && source.frame === host.frame &&
    source.structureVersion === host.structureVersion && source.originalWidth === host.width &&
    source.originalHeight === host.height);
  return now;
}

function layout(request: PerceptionImageRequest, width: number, height: number) {
  const { regions = [], mosaic = false, level } = request;
  const local = level === 3 || level === 4;
  requireImage([1, 2, 3, 4, 5].includes(level) && Array.isArray(regions) && typeof mosaic === "boolean");
  requireImage(local ? (mosaic ? regions.length >= 2 && regions.length <= 16 : regions.length === 1) :
    !mosaic && regions.length === 0);
  const inputs = local ? regions : [{ box: [0, 0, width, height], ref: undefined }];
  const refs = new Set<string>();
  const boxes = new Set<string>();
  let pixels = 0;
  const sizes = inputs.map((region) => {
    requireImage(region && typeof region === "object");
    const { ref, box } = region;
    requireImage(Array.isArray(box) && box.length === 4);
    const sourceBox = Object.freeze([...box]);
    const [left, top, right, bottom] = sourceBox;
    requireImage(sourceBox.every(Number.isSafeInteger) && left >= 0 && top >= 0 &&
      right <= width && bottom <= height && left < right && top < bottom);
    if (local) {
      requireImage(ref !== undefined && identifier(ref) && !refs.has(ref) && !boxes.has(sourceBox.join(",")));
      refs.add(ref);
      boxes.add(sourceBox.join(","));
    }
    const w = right - left, h = bottom - top;
    pixels += w * h;
    requireImage(pixels <= maxPixels);
    const limit = mosaic ? 256 : 512;
    const ratio = Math.min(1, level === 1 ? Math.min(384 / w, 216 / h) :
      level === 2 ? Math.min(640 / w, 360 / h) : level === 3 ? limit / Math.max(w, h) : 1);
    const tw = Math.max(1, Math.round(w * ratio)), th = Math.max(1, Math.round(h * ratio));
    return { ref, sourceBox, tw, th, scaleX: tw / w, scaleY: th / h };
  });
  const columns = Math.ceil(Math.sqrt(sizes.length));
  const cellWidth = Math.max(...sizes.map((s) => s.tw), mosaic ? 18 : 0) + (mosaic ? 8 : 0);
  const cellHeight = Math.max(...sizes.map((s) => s.th)) + (mosaic ? 24 : 0);
  const outWidth = cellWidth * columns, outHeight = cellHeight * Math.ceil(sizes.length / columns);
  checkDimensions(outWidth, outHeight);
  const tiles = sizes.map(({ sourceBox, tw, th, scaleX, scaleY }, index) => {
    const x = (index % columns) * cellWidth + Math.floor((cellWidth - tw) / 2);
    const y = Math.floor(index / columns) * cellHeight + (mosaic ? 20 : 0);
    const imageBox = Object.freeze([x, y, x + tw, y + th]);
    return Object.freeze({ number: String(index + 1).padStart(2, "0"), sourceBox, imageBox, scaleX, scaleY });
  });
  return { level, mosaic, width: outWidth, height: outHeight, tiles: Object.freeze(tiles),
    refs: sizes.map((s) => s.ref) };
}

// A tiny 3x5 decimal font. Paint outside the tile, so labels never obscure
// original evidence and cannot be confused with a coordinate within the crop.
const digits = [
  [7,5,5,5,7], [2,6,2,2,7], [7,1,7,4,7], [7,1,7,1,7], [5,5,7,1,1],
  [7,4,7,1,7], [7,4,7,5,7], [7,1,2,2,2], [7,5,7,5,7], [7,5,7,1,7],
];
function label(rgb: Uint8Array, width: number, tile: PerceptionTile) {
  const [x, y, right] = tile.imageBox;
  const left = Math.floor((x + right - 14) / 2);
  for (let i = 0; i < 2; i++) {
    const glyph = digits[Number(tile.number[i])];
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 3; col++) {
        if (!(glyph[row >> 1] & (4 >> col))) continue;
        const start = ((y - 15 + row) * width + left + i * 8 + col * 2) * 3;
        rgb.fill(255, start, start + 6);
      }
    }
  }
}

// Area-average when reducing a crop. At native resolution use exact RGB rows.
function paint(rgb: Uint8Array, width: number, tile: PerceptionTile, input: Uint8Array) {
  const [left, top, right, bottom] = tile.sourceBox;
  const [x, y, toX, toY] = tile.imageBox;
  const sw = right - left, sh = bottom - top, dw = toX - x, dh = toY - y;
  requireImage(input instanceof Uint8Array && input.length === sw * sh * 3);
  for (let j = 0; j < dh; j++) {
    let out = ((y + j) * width + x) * 3;
    if (sw === dw && sh === dh) {
      rgb.set(input.subarray(j * sw * 3, (j + 1) * sw * 3), out);
      continue;
    }
    const y1 = Math.floor(j * sh / dh), y2 = Math.floor((j + 1) * sh / dh);
    for (let i = 0; i < dw; i++) {
      const x1 = Math.floor(i * sw / dw), x2 = Math.floor((i + 1) * sw / dw);
      let r = 0, g = 0, b = 0;
      for (let sy = y1; sy < y2; sy++) {
        for (let sx = x1; sx < x2; sx++) {
          const pos = (sy * sw + sx) * 3;
          r += input[pos];
          g += input[pos + 1];
          b += input[pos + 2];
        }
      }
      const count = (x2 - x1) * (y2 - y1);
      rgb[out++] = Math.round(r / count);
      rgb[out++] = Math.round(g / count);
      rgb[out++] = Math.round(b / count);
    }
  }
}

/** One instance per lease. The host owns both the pixel source and the
 * attachment sink. Only bounded metadata and private references are retained.
 */
export class PerceptionImageDelivery {
  private readonly issued = new Map<string, { metadata: PerceptionImageMetadata; refs: (string | undefined)[] }>();
  private epoch = 0;

  clear() {
    this.issued.clear();
    this.epoch++;
  }

  /** Produce a bounded, authorized PNG for a Harness turn. The host still
   * owns pixels and accounting. Callers can attach the returned bytes through
   * a negotiated media protocol without exposing a filesystem path. */
  capturePng(host: PerceptionImageHost<unknown>, request: PerceptionImageRequest): PerceptionPngCapture | undefined {
    const frame = this.render(host, request, false);
    if (frame) return { metadata: frame.metadata, png: frame.png, usage: frame.usage };
  }

  deliver<T>(request: PerceptionImageRequest, host: PerceptionImageHost<T>): PerceptionImageResult<T> | undefined {
    const frame = this.render(host, request, true);
    if (!frame) return;
    const { metadata, png, refs, usage, key, authorize } = frame;
    const attachment = host.attach(png, metadata.width, metadata.height);
    metadata.tiles.forEach(authorize);
    if (this.issued.size >= 64) this.issued.delete(this.issued.keys().next().value!);
    this.issued.set(key, { metadata, refs });
    return { metadata, attachment, usage };
  }

  private render(host: PerceptionImageHost<unknown>, request: PerceptionImageRequest, deduplicate: boolean) {
    if (request.relevant !== true || request.level === 0) return;
    const epoch = this.epoch;
    const source = sourceOf(host);
    const { refs, ...view } = layout(request, source.originalWidth, source.originalHeight);
    const { width, height, tiles, mosaic, level } = view;
    const detail = level === 1 ? "low" : "high";
    const authorize = (tile: PerceptionTile, i: number) => {
      checkLive(host, source);
      requireImage(host.authorized(tile.sourceBox, refs[i]) === true && epoch === this.epoch);
      checkLive(host, source);
    };
    // Refuse the whole request before any read if even one region is denied.
    tiles.forEach(authorize);
    const rgb = new Uint8Array(width * height * 3);
    tiles.forEach((tile, i) => {
      authorize(tile, i);
      paint(rgb, width, tile, host.read([...tile.sourceBox]));
      if (mosaic) label(rgb, width, tile);
    });
    const png = encodePerceptionPng(rgb, width, height);
    const digest = digestBytes(png);
    const key = JSON.stringify([source.leaseId, source.scopeId, source.sourceGeneration, digest]);
    tiles.forEach(authorize);
    const now = checkLive(host, source);
    for (const [id, entry] of this.issued) {
      if (entry.metadata.expiresAt <= now) this.issued.delete(id);
    }
    // An explicit tool read may reuse a digest. A direct turn attachment
    // must actually accompany the current structure even for static pixels.
    if (deduplicate && this.issued.has(key)) return;
    const visualTokens = host.estimate(width, height, detail);
    requireImage(Number.isSafeInteger(visualTokens) && visualTokens > 0);
    const usage = Object.freeze({ visualTokens, images: 1 });
    tiles.forEach(authorize);
    if (host.charge(usage) !== true) return;
    tiles.forEach(authorize);
    const metadata: PerceptionImageMetadata = Object.freeze({ ...source, ...view, detail, digest, inputAllowed: false });
    return { metadata, png, usage, refs, key, authorize };
  }

  /** A decision on a printed number only asks the host to re-observe the
   * original reference. No input coordinate or authority is derived here.
   */
  reacquire<T, R>(metadata: PerceptionImageMetadata, number: string, host: PerceptionImageHost<T>,
    verify: (ref: string) => R): R {
    requireImage(typeof number === "string" && /^[0-9]{2}$/.test(number));
    const record = [...this.issued.values()].find((entry) => entry.metadata === metadata);
    requireImage(record && metadata.mosaic);
    const i = metadata.tiles.findIndex((tile) => tile.number === number);
    const ref = record.refs[i];
    requireImage(ref !== undefined);
    checkLive(host, metadata);
    requireImage(host.authorized(metadata.tiles[i].sourceBox, ref) === true);
    checkLive(host, metadata);
    requireImage([...this.issued.values()].includes(record));
    return verify(ref);
  }
}
