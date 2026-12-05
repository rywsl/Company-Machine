import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJson, digestBytes } from "./legacy/foundation";
import { resourceObject, resourceSetting, type ExternalResourceAdapter, type ResourceObject, type ResourcePart } from "./external-resource-types";

type Revision = { id: number; timestamp: string; entity: ResourceObject };
type Entity = { id: string; title: string; namespace: number; revisions: Revision[] };
type Attachment = { key: string; name: string; sha1: string };

function entityId(value: unknown): string {
  if (typeof value !== "string" || !/^[QP][1-9][0-9]*$/.test(value)) throw new Error("invalid Wikibase entity identifier");
  return value;
}

function fileTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 220 || /[\\/\x00-\x1f#<>[\]{}|:]/.test(value)) {
    throw new Error("invalid Wikibase attachment title");
  }
  return value;
}

function wikiSettings(config: ResourceObject) {
  const endpoint = new URL(String(config.apiUrl));
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("invalid host Wikibase API configuration");
  }
  const itemPrefix = String(config.itemPrefix ?? "");
  const propertyPrefix = String(config.propertyPrefix ?? "Property:");
  if (![itemPrefix, propertyPrefix].every((prefix) => /^(?:[A-Za-z][A-Za-z _-]*:)?$/.test(prefix))) throw new Error("invalid Wikibase namespace prefix");
  const itemNamespace = Number(config.itemNamespace ?? 0);
  const propertyNamespace = Number(config.propertyNamespace ?? 120);
  if (![itemNamespace, propertyNamespace].every((namespace) => Number.isSafeInteger(namespace) && namespace >= 0)) throw new Error("invalid Wikibase namespace number");
  return { endpoint, itemPrefix, propertyPrefix, itemNamespace, propertyNamespace };
}

class Wiki {
  private readonly cookies = new Map<string, string>();
  constructor(readonly endpoint: URL) {}

  async api(params: Record<string, string>, upload?: Record<string, Blob>): Promise<ResourceObject> {
    const body = new FormData();
    for (const [key, value] of Object.entries({ ...params, format: "json", formatversion: "2", errorformat: "plaintext" })) body.set(key, value);
    for (const [key, value] of Object.entries(upload ?? {})) body.set(key, value, key === "xml" ? "archive.xml" : params.filename);
    const response = await fetch(this.endpoint, {
      method: "POST", body, redirect: "error",
      headers: { cookie: [...this.cookies].map(([key, value]) => key + "=" + value).join("; "), "user-agent": "MachineAgentOrg/1.0 (business data archive)" },
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error("Wikibase API request failed");
    for (const cookie of response.headers.getSetCookie()) {
      const nameValue = cookie.split(";", 1)[0];
      const separator = nameValue.indexOf("=");
      if (separator > 0) this.cookies.set(nameValue.slice(0, separator), nameValue.slice(separator + 1));
    }
    const result = resourceObject(await response.json());
    if (!result || result.error || result.errors) {
      const issue = resourceObject(result?.error) ?? (Array.isArray(result?.errors) ? resourceObject(result.errors[0]) : undefined);
      const code = typeof issue?.code === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(issue.code) ? " (" + issue.code + ")" : "";
      throw new Error("Wikibase API rejected archive operation " + params.action + code);
    }
    return result;
  }

  async token(type: "csrf" | "login"): Promise<string> {
    const result = await this.api({ action: "query", meta: "tokens", type });
    const token = resourceObject(resourceObject(result.query)?.tokens)?.[type + "token"];
    if (typeof token !== "string") throw new Error("Wikibase API token unavailable");
    return token;
  }

  async login(config: ResourceObject): Promise<void> {
    if (config.userEnv === undefined) return;
    const result = await this.api({ action: "login", lgname: resourceSetting(config.userEnv), lgpassword: resourceSetting(config.passwordEnv), lgtoken: await this.token("login") });
    if (resourceObject(result.login)?.result !== "Success") throw new Error("Wikibase archive account login failed");
  }

  async page(params: Record<string, string>): Promise<{ page?: ResourceObject; next?: string }> {
    const result = await this.api({ action: "query", ...params });
    const pages = resourceObject(result.query)?.pages;
    const next = resourceObject(result.continue)?.rvcontinue;
    return { page: Array.isArray(pages) ? resourceObject(pages[0]) : undefined, ...(typeof next === "string" ? { next } : {}) };
  }
}

function parsedEntity(data: unknown, id: string): ResourceObject {
  const entity = resourceObject(data);
  const expectedType = id.startsWith("Q") ? "item" : "property";
  if (!entity || entity.id !== id || entity.type !== expectedType) throw new Error("Wikibase archive entity type or identity differs");
  return entity;
}

function revisionData(rawRevision: unknown, id: string): Revision {
  const revision = resourceObject(rawRevision);
  const content = resourceObject(resourceObject(revision?.slots)?.main)?.content;
  if (!Number.isSafeInteger(revision?.revid) || typeof revision?.timestamp !== "string" || !Number.isFinite(Date.parse(revision.timestamp))
    || (typeof content !== "string" && !resourceObject(content))) throw new Error("Wikibase revision content unavailable");
  return { id: Number(revision.revid), timestamp: revision.timestamp, entity: parsedEntity(typeof content === "string" ? JSON.parse(content) : content, id) };
}

function checkEntityReferences(entity: ResourceObject, permitted: ReadonlySet<string>) {
  const pending: unknown[] = [entity.claims, entity.statements];
  while (pending.length) {
    const next = pending.pop();
    if (Array.isArray(next)) pending.push(...next);
    else {
      const row = resourceObject(next);
      if (!row) continue;
      if (typeof row.property === "string" && /^P\d+$/.test(row.property) && !permitted.has(row.property)) throw new Error("Wikibase property outside the registered archive scope");
      if (typeof row.id === "string" && /^[QP]\d+$/.test(row.id) && !permitted.has(row.id)) throw new Error("Wikibase linked entity outside the registered archive scope");
      pending.push(...Object.values(row));
    }
  }
}

function entityLocation(settings: ReturnType<typeof wikiSettings>, id: string) {
  return id.startsWith("Q") 
    ? { title: settings.itemPrefix + id, namespace: settings.itemNamespace }
    : { title: settings.propertyPrefix + id, namespace: settings.propertyNamespace };
}

async function fileInfo(wiki: Wiki, name: string): Promise<{ url: string; sha1: string } | undefined> {
  const { page } = await wiki.page({ titles: "File:" + name, prop: "imageinfo", iiprop: "url|sha1", iilimit: "1" });
  const image = Array.isArray(page?.imageinfo) ? resourceObject(page.imageinfo[0]) : undefined;
  if (!image || typeof image.url !== "string" || typeof image.sha1 !== "string") return undefined;
  return { url: image.url, sha1: image.sha1 };
}

async function sha1File(path: string): Promise<string> {
  const hash = createHash("sha1");
  for await (const chunk of Bun.file(path).stream() as AsyncIterable<Uint8Array>) hash.update(chunk);
  return hash.digest("hex");
}

async function copyMedia(body: ReadableStream<Uint8Array>, path: string): Promise<void> {
  const output = await open(path, "wx");
  const reader = body.getReader();
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (let offset = 0; offset < chunk.value.length; ) {
        const { bytesWritten } = await output.write(chunk.value, offset, chunk.value.length - offset, null);
        if (!bytesWritten) throw new Error("Wikibase media copy stopped");
        offset += bytesWritten;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
    await output.close();
  }
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function entityXml(entity: Entity): Blob {
  const model = entity.id.startsWith("Q") ? "wikibase-item" : "wikibase-property";
  const header = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<mediawiki xmlns="http://www.mediawiki.org/xml/export-0.10/" version="0.10" xml:lang="en"><page>'
    + "<title>" + escapeXml(entity.title) + "</title><ns>" + String(entity.namespace) + "</ns>";
  const revisions = entity.revisions.map((revision) => "<revision><timestamp>" + escapeXml(revision.timestamp) + "</timestamp><contributor><username>Archive</username></contributor>"
    + "<model>" + model + "</model><format>application/json</format><text xml:space=\"preserve\">"
    + escapeXml(JSON.stringify(revision.entity)) + "</text></revision>");
  return new Blob([header, ...revisions, "</page></mediawiki>"], { type: "application/xml" });
}

function revisionKey(revision: Revision): string {
  const { timestamp, entity } = revision;
  return digestBytes(new TextEncoder().encode(canonicalJson({ timestamp: new Date(timestamp).toISOString(), entity })));
}

async function verifyHistory(wiki: Wiki, entity: Entity): Promise<void> {
  const missing = new Set(entity.revisions.map(revisionKey));
  let continuation: string | undefined;
  let newest: Revision | undefined;
  do {
    const result = await wiki.page({
      titles: entity.title, prop: "revisions", rvslots: "main", rvprop: "ids|timestamp|content", rvlimit: "50",
      ...(continuation ? { rvcontinue: continuation, continue: "||" } : {}),
    });
    if (!Array.isArray(result.page?.revisions)) throw new Error("Wikibase restored entity history is unavailable");
    for (const raw of result.page.revisions) {
      const revision = revisionData(raw, entity.id);
      newest ??= revision;
      missing.delete(revisionKey(revision));
    }
    continuation = result.next;
  } while (continuation && missing.size);
  const expected = entity.revisions[entity.revisions.length - 1].entity;
  if (missing.size || !newest || canonicalJson(newest.entity) !== canonicalJson(expected)) throw new Error("Wikibase restored entity does not match its snapshot");
}

function readIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length) throw new Error("Wikibase archive entities must be registered");
  return value.map(entityId);
}

export const wikibaseResource: ExternalResourceAdapter = {
  version: "1",
  async verifyBinding(config) {
    const settings = wikiSettings(config);
    const wiki = new Wiki(settings.endpoint);
    await wiki.login(config);
    const entities = readIds(config.entities);
    for (const id of entities) {
      const { page } = await wiki.page({ titles: entityLocation(settings, id).title, prop: "revisions", rvslots: "main", rvprop: "ids|timestamp|content", rvlimit: "1" });
      const revisions = page?.revisions;
      const latest = revisionData(Array.isArray(revisions) ? revisions[0] : undefined, id);
      checkEntityReferences(latest.entity, new Set(entities));
    }
    const media = config.media ?? [];
    if (!Array.isArray(media)) throw new Error("invalid Wikibase resource media");
    for (const filename of media) if (!await fileInfo(wiki, fileTitle(filename))) throw new Error("registered Wikibase media is missing");
  },
  async capture(config, directory, review, includeSensitive) {
    const settings = wikiSettings(config);
    const wiki = new Wiki(settings.endpoint);
    await wiki.login(config);
    const ids = readIds(config.entities);
    const permitted = new Set(ids);
    const records: { id: string; title: string; revisionId: number }[] = [];
    const attachments: Attachment[] = [];
    const parts: ResourcePart[] = [];
    const configuredMedia = config.media ?? [];
    if (!Array.isArray(configuredMedia) || new Set(configuredMedia).size !== configuredMedia.length) throw new Error("invalid registered Wikibase media");
    // Each entity's revisions are dated and identified by MediaWiki. Verify the
    // newest revision again at the end to catch concurrent external writes.
    for (const id of ids) {
      const { title, namespace } = entityLocation(settings, id);
      const revisions: Revision[] = [];
      let continuation: string | undefined;
      let highestRevision = 0;
      do {
        const result = await wiki.page({
          titles: title, prop: "revisions", rvslots: "main", rvprop: "ids|timestamp|content", rvlimit: "50", rvdir: "newer",
          ...(continuation ? { rvcontinue: continuation, continue: "||" } : {}),
        });
        if (!result.page || !Array.isArray(result.page.revisions)) throw new Error("registered Wikibase entity is unavailable");
        for (const rawRevision of result.page.revisions) {
          const revision = revisionData(rawRevision, id);
          checkEntityReferences(revision.entity, permitted);
          const value = await review(revision.entity, (path, existing, operation) => typeof existing === "string" && operation === "replace"
            && /^(?:labels|descriptions|aliases)\/[^/]+\/(?:\d+\/)?value$/.test(path.join("/")));
          if (value === undefined) return undefined;
          revision.entity = parsedEntity(value, id);
          revisions.push(revision);
          highestRevision = Math.max(highestRevision, revision.id);
        }
        continuation = result.next;
      } while (continuation);
      if (!revisions.length) throw new Error("Wikibase entity history unavailable");
      const path = join(directory, id + ".json");
      await Bun.write(path, JSON.stringify({ id, title, namespace, revisions }, null, 2));
      parts.push({ key: id + ".json", path });
      records.push({ id, title, revisionId: highestRevision });
    }
    for (const [index, entry] of configuredMedia.entries()) {
      if (!includeSensitive) return undefined;
      const name = fileTitle(entry);
      const info = await fileInfo(wiki, name);
      if (!info) throw new Error("registered Wikibase media is missing");
      const url = new URL(info.url, settings.endpoint);
      const allowedOrigin = config.mediaOrigin === undefined ? settings.endpoint.origin : new URL(String(config.mediaOrigin)).origin;
      if (url.origin !== allowedOrigin || url.username || url.password) throw new Error("Wikibase media is outside the registered origin");
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
      if (!response.ok || !response.body) throw new Error("Wikibase media download failed");
      const key = "media-" + String(index + 1);
      const path = join(directory, key);
      await copyMedia(response.body, path);
      if (await sha1File(path) !== info.sha1) throw new Error("Wikibase media changed during snapshot");
      parts.push({ key, path });
      attachments.push({ key, name, sha1: info.sha1 });
    }
    for (const record of records) {
      const { page } = await wiki.page({ titles: record.title, prop: "revisions", rvprop: "ids", rvlimit: "1" });
      const revisions = page?.revisions;
      if (!Array.isArray(revisions) || resourceObject(revisions[0])?.revid !== record.revisionId) throw new Error("Wikibase changed during snapshot");
    }
    for (const attachment of attachments) {
      if ((await fileInfo(wiki, attachment.name))?.sha1 !== attachment.sha1) throw new Error("Wikibase media changed during snapshot");
    }
    const path = join(directory, "wikibase.json");
    await Bun.write(path, JSON.stringify({ format: "mao.wikibase-resource/1", entities: ids, media: attachments }, null, 2));
    return [{ key: "wikibase.json", path }, ...parts];
  },
  async restore(config, files, restoreKey) {
    const manifestPath = files.get("wikibase.json");
    if (!manifestPath) throw new Error("Wikibase resource manifest missing");
    const manifest = resourceObject(JSON.parse(await Bun.file(manifestPath).text()));
    if (manifest?.format !== "mao.wikibase-resource/1" || !Array.isArray(manifest.media)) throw new Error("invalid Wikibase resource manifest");
    const ids = readIds(manifest.entities);
    const settings = wikiSettings(config);
    const configuredIds = readIds(config.entities);
    const configuredMedia = config.media ?? [];
    if (JSON.stringify(ids) !== JSON.stringify(configuredIds) || !Array.isArray(configuredMedia) || configuredMedia.length !== manifest.media.length) {
      throw new Error("Wikibase restore scope must match the host registration");
    }
    const wiki = new Wiki(settings.endpoint);
    await wiki.login(config);
    const marker = "Project:MAO_Archive_Restore";
    const previous = await wiki.page({ titles: marker, prop: "revisions", rvslots: "main", rvprop: "content" });
    const revision = Array.isArray(previous.page?.revisions) ? resourceObject(previous.page.revisions[0]) : undefined;
    const existing = resourceObject(resourceObject(revision?.slots)?.main)?.content;
    if (existing === restoreKey + ":complete") return;
    if (existing !== undefined && existing !== restoreKey) throw new Error("Wikibase destination belongs to another installation");
    const resumed = existing === restoreKey;
    const token = await wiki.token("csrf");
    if (!resumed) {
      for (const id of ids) {
        const { page } = await wiki.page({ titles: entityLocation(settings, id).title });
        if (page?.missing !== true) throw new Error("Wikibase restore destination is not empty");
      }
      for (const name of configuredMedia) if (await fileInfo(wiki, fileTitle(name))) throw new Error("Wikibase restore media destination is not empty");
      await wiki.api({ action: "edit", title: marker, text: restoreKey, createonly: "1", token });
    }
    const permitted = new Set(ids);
    for (const id of [...ids].sort((a, b) => Number(a.startsWith("Q")) - Number(b.startsWith("Q")) || a.localeCompare(b, "en", { numeric: true }))) {
      const path = files.get(id + ".json");
      if (!path) throw new Error("Wikibase archived entity file missing");
      const saved = resourceObject(JSON.parse(await Bun.file(path).text()));
      const { title, namespace } = entityLocation(settings, id);
      if (saved?.id !== id || !Array.isArray(saved.revisions) || !saved.revisions.length) throw new Error("invalid Wikibase archived entity");
      const entity = { id, title, namespace, revisions: saved.revisions as Revision[] };
      for (const revision of entity.revisions) {
        if (typeof revision?.timestamp !== "string" || !Number.isFinite(Date.parse(revision.timestamp))) throw new Error("invalid Wikibase archive revision");
        revision.entity = parsedEntity(revision.entity, id);
        checkEntityReferences(revision.entity, permitted);
      }
      // MediaWiki writes an import log revision at current time after each
      // upload. Send the page's full history in one upload so that revision
      // records the newest archived content. Repeat imports skip matches.
      await wiki.api({ action: "import", token, interwikiprefix: "mao-archive", summary: "Restore business archive" }, { xml: entityXml(entity) });
      await verifyHistory(wiki, entity);
    }
    for (const [index, attachment] of manifest.media.entries()) {
      const name = fileTitle(attachment?.name);
      const key = "media-" + String(index + 1);
      const path = files.get(key);
      if (name !== fileTitle(configuredMedia[index]) || attachment.key !== key || !path || await sha1File(path) !== attachment.sha1) throw new Error("Wikibase archive media does not match its snapshot");
      if ((await fileInfo(wiki, name))?.sha1 !== attachment.sha1) {
        await wiki.api({ action: "upload", filename: name, ignorewarnings: "1", token }, { file: Bun.file(path) });
      }
      if ((await fileInfo(wiki, name))?.sha1 !== attachment.sha1) throw new Error("Wikibase restored media does not match its snapshot");
    }
    await wiki.api({ action: "edit", title: marker, text: restoreKey + ":complete", token });
  },
};
