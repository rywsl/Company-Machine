type CatalogModel = { id: string; releasedAt?: string };

const numeric = new Intl.Collator("en", { numeric: true });
const familyVersion = /^(gpt|o|claude|gemini|qwen|deepseek|kimi|k)[- ]?(?:(?:opus|sonnet|haiku|fable|v|r|k)[- ]?)?(\d+(?:\.\d+)*)(?=[a-z-]|$)/;
const snapshotSuffix = /[-@]((?:19|20)\d{2})-?(\d{2})-?(\d{2})$/;
const specialized = /(?:^|[-/])(?:auto-review|audio|realtime|embedding|tts|transcribe|moderation|reserve)(?:-|$)/;

function modelTier(id: string) {
  const tokens = id.split("-");
  if (tokens.some(token => ["nano", "lite", "luna", "haiku"].includes(token))) return 3;
  if (tokens.some(token => ["mini", "flash", "spark", "terra"].includes(token))) return 2;
  if (tokens.some(token => ["astra", "pro", "max", "ultra", "opus"].includes(token))) return 0;
  return 1;
}

export function orderCatalogModels<T extends CatalogModel>(models: readonly T[], fallbacks: readonly T[] = []): T[] {
  const unique = new Map<string, T>();
  for (const model of [...models, ...fallbacks]) {
    if (model.id && !unique.has(model.id)) unique.set(model.id, model);
  }
  const families = new Map<string, Map<string, number>>();
  const entries = Array.from(unique.values(), model => {
    const id = model.id.toLowerCase().split("/").at(-1) ?? "";
    const snapshot = id.match(snapshotSuffix);
    const alias = id.replace(snapshotSuffix, "");
    // Claude also publishes versions such as opus-4-6 and 3-5-sonnet.
    const versioned = alias.startsWith("claude-") ? alias.replace(/(\d+)-(\d+)(?=-|$)/, "$1.$2") : alias;
    const match = familyVersion.exec(versioned);
    const family = match?.[1] ?? model.id;
    const version = match?.[2] ?? "";
    const releases = families.get(family) ?? new Map<string, number>();
    const released = Date.parse(model.releasedAt ?? "") || 0;
    releases.set(version, Math.max(released, releases.get(version) ?? 0));
    families.set(family, releases);
    return { model, family, version, released, tier: modelTier(alias), specialized: specialized.test(id),
      snapshot: snapshot ? snapshot.slice(1).join("") : undefined };
  });

  // A newer generation in an old cache may lack a release date. Its known
  // predecessors give it a lower bound without comparing unrelated version numbers.
  for (const releases of families.values()) {
    let latest = 0;
    for (const version of [...releases.keys()].sort(numeric.compare)) {
      latest = Math.max(latest, releases.get(version)!);
      releases.set(version, latest);
    }
  }
  const familyOrder = new Map([...families.keys()].map((family, index) => [family, index]));
  return entries.sort((a, b) =>
    Number(a.specialized) - Number(b.specialized)
    || families.get(b.family)!.get(b.version)! - families.get(a.family)!.get(a.version)!
    || familyOrder.get(a.family)! - familyOrder.get(b.family)!
    || numeric.compare(b.version, a.version)
    || a.tier - b.tier
    || Number(Boolean(a.snapshot)) - Number(Boolean(b.snapshot))
    || (b.snapshot ?? "").localeCompare(a.snapshot ?? "")
    || b.released - a.released
  ).map(entry => entry.model);
}
