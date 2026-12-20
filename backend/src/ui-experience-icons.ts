import { createHash } from "node:crypto";
import {
  matchVerifiedStructure,
  type UiExperienceCandidate,
  type UiExperienceHooks,
  type UiExperienceMatcher,
  type UiIcon,
  type UiIconSource,
} from "./ui-experience";
import { decodeChromeViewport, type UiPixels } from "./ui-experience-png";

type IconRequest = Pick<UiIconSource, "page" | "scope"> & { index: number; purpose: "teach" | "match" };
type IconRule = { meaning: number; prototype: Uint8Array };
export type UiIconEngine = {
  prototype(rgb: Uint8Array, width: number, height: number): Uint8Array | undefined;
  match(query: Uint8Array, rules: readonly IconRule[]): readonly number[];
};
type Options = {
  engine: UiIconEngine;
  // Return a host-defined context only for an approved icon in the current page.
  iconContext: (request: IconRequest) => Promise<string | undefined>;
  approve: NonNullable<UiExperienceHooks["approve"]>;
  decode?: (png: Uint8Array) => UiPixels | Promise<UiPixels>;
};
const SIZE = 160;
const failure = () => new Error("UI experience icon engine unavailable");
function crop(image: UiPixels, viewport: { width: number; height: number }, box: number[]) {
  const { width, height, channels, bytes } = image;
  if (
    !(bytes instanceof Uint8Array) ||
    ![3, 4].includes(channels) ||
    ![width, height, viewport.width, viewport.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192) ||
    width * height > 16777216 ||
    bytes.length !== width * height * channels
  )
    throw failure();
  const sx = width / viewport.width,
    sy = height / viewport.height;
  if (Math.abs(sx - sy) > 0.005) return;
  const x = Math.ceil(box[0] * sx),
    y = Math.ceil(box[1] * sy),
    w = Math.floor(box[2] * sx) - x,
    h = Math.floor(box[3] * sy) - y;
  if (x < 0 || y < 0 || x + w > width || y + h > height || w < 6 || h < 6 || w > 512 || h > 512) return;
  const rgb = new Uint8Array(w * h * 3);
  let j = 0;
  for (let row = y; row < y + h; row++) {
    let i = (row * width + x) * channels;
    for (let col = 0; col < w; col++) {
      if (channels === 4 && bytes[i + 3] !== 255) return;
      rgb[j++] = bytes[i++];
      rgb[j++] = bytes[i++];
      rgb[j++] = bytes[i++];
      if (channels === 4) i++;
    }
  }
  return { rgb, w, h };
}

function prepareRules(candidates: readonly UiExperienceCandidate[]) {
  if (!candidates.length || candidates.length > 1024) throw failure();
  const meanings = new Map<string, number>();
  return candidates.map((entry) => {
    const desc = entry.prototype;
    if (!desc || desc.length !== SIZE || !desc.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)) throw failure();
    const token = JSON.stringify([entry.semanticKey, entry.meaning, entry.verify]);
    if (!meanings.has(token)) meanings.set(token, meanings.size + 1);
    return { meaning: meanings.get(token)!, prototype: Uint8Array.from(desc) };
  });
}

// The host owns the engine's lifecycle. Only isolated crops and context-local
// numeric IDs and descriptors are passed to these two callbacks.
export function createUiIconExperience(options: Options) {
  const { engine } = options;
  if (
    typeof engine?.prototype !== "function" ||
    typeof engine.match !== "function" ||
    typeof options.iconContext !== "function" ||
    typeof options.approve !== "function"
  )
    throw failure();
  const decode = options.decode ?? decodeChromeViewport;
  const sample = async ({ page, scope, capture }: UiIconSource, groups?: Set<string>) => {
    const icons = new Map<number, UiIcon>();
    const { elements, viewport } = page;
    if (!capture || !elements || !viewport || page.captcha?.found || new URL(page.url).origin !== scope.origin)
      return icons;
    let decoded: UiPixels | undefined;
    for (let index = 0; index < Math.min(elements.length, 120); index++) {
      const { box, icon, tag, role } = elements[index];
      if (
        !icon ||
        !box ||
        box.length !== 4 ||
        !box.every(Number.isSafeInteger) ||
        box[0] < 0 ||
        box[1] < 0 ||
        box[2] > viewport.width ||
        box[3] > viewport.height ||
        box[2] - box[0] < 6 ||
        box[3] - box[1] < 6 ||
        box[2] - box[0] > 192 ||
        box[3] - box[1] > 192 ||
        (box[2] - box[0]) * (box[3] - box[1]) > (viewport.width * viewport.height) / 8
      )
        continue;
      const purpose = groups ? "match" : "teach";
      const context = await options.iconContext({ scope, page, index, purpose });
      if (typeof context !== "string" || !context.trim() || context.length > 128) continue;
      const iconGroup = createHash("sha256")
        .update(JSON.stringify([scope.origin, context, tag, role]))
        .digest("hex");
      if (groups && !groups.has(iconGroup)) continue;
      decoded ??= await decode(await capture());
      const region = crop(decoded, viewport, box);
      if (!region) continue;
      const { rgb, w, h } = region;
      const descriptor = engine.prototype(rgb, w, h);
      if (descriptor === undefined) continue;
      if (!(descriptor instanceof Uint8Array) || descriptor.length !== SIZE) throw failure();
      icons.set(index, { prototype: Uint8Array.from(descriptor), iconGroup });
    }
    return icons;
  };
  const matcher: UiExperienceMatcher = async (input) => {
    const result = [...(await matchVerifiedStructure(input))];
    const byGroup = new Map<string, UiExperienceCandidate[]>();
    for (const candidate of input.candidates) {
      if (candidate.status !== "verified" || candidate.kind !== "tool" || !candidate.prototype || !candidate.iconGroup)
        continue;
      const list = byGroup.get(candidate.iconGroup) ?? [];
      list.push(candidate);
      byGroup.set(candidate.iconGroup, list);
    }
    if (!byGroup.size) return result;
    const groups = new Set(byGroup.keys());
    const icons = await sample(input, groups);
    const visual: { index: number; id: string; revision: number }[] = [];
    const prepared = new Map<string, IconRule[]>();
    for (const [index, { prototype, iconGroup }] of icons) {
      const items = byGroup.get(iconGroup)!;
      const rules = prepared.get(iconGroup) ?? prepareRules(items);
      prepared.set(iconGroup, rules);
      const hits = engine.match(prototype.slice(), rules);
      if (!Array.isArray(hits) || hits.length > items.length || new Set(hits).size !== hits.length) throw failure();
      for (const i of hits) {
        if (!Number.isSafeInteger(i) || i < 0 || i >= items.length) throw failure();
        const { id, revision } = items[i];
        visual.push({ index, id, revision });
      }
    }
    if (visual.length) {
      // An icon can change under the same DOM node. Recheck just the matching
      // regions; unrelated video frames must not invalidate the whole page.
      const after = await sample(input, groups);
      for (const hit of visual) {
        const before = icons.get(hit.index)!,
          now = after.get(hit.index);
        if (now?.iconGroup === before.iconGroup && now.prototype.every((v, i) => v === before.prototype[i]))
          result.push(hit);
      }
    }
    return result;
  };
  return {
    matcher,
    approve: options.approve,
    sampleIcons: (source: UiIconSource) => sample(source),
  };
}
