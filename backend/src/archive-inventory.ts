import { archiveRecordLinks } from "./archive-record-links";
import { canonicalBytes, canonicalJson, digestBytes } from "./legacy/foundation";

type Json = Record<string, unknown>;
type Sensitivity = "non-sensitive" | "unknown" | "sensitive";
export type ArchiveNode = {
  id: string; kind: string; label: string; sensitivity: Sensitivity;
  selector?: string; digest?: string; version?: string; capturedAt?: string; required?: boolean;
  dependsOn?: string[]; status?: string; children?: ArchiveNode[];
};
export type ArchiveInventory = { format: "mao.archive-inventory/1"; tree: ArchiveNode };

function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}
function rows(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(object) : [];
}
function combine(values: Sensitivity[]): Sensitivity {
  if (values.includes("sensitive")) return "sensitive";
  return values.includes("unknown") ? "unknown" : "non-sensitive";
}
function grade(value: unknown): Sensitivity {
  return value === "sensitive" || value === "non-sensitive" ? value : "unknown";
}

function references(value: unknown): string[] {
  const result = new Set<string>();
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string" && /^cas:\/\/sha256:[\da-f]{64}$/.test(item)) result.add(item.slice(6));
    else if (item && typeof item === "object") for (const child of Object.values(item)) pending.push(child);
  }
  return [...result].sort();
}

function group(id: string, kind: string, label: string, own: Sensitivity, children: ArchiveNode[]): ArchiveNode {
  return { id, kind, label, sensitivity: combine([own, ...children.map(child => child.sensitivity)]), children };
}

/** Build from verified business documents. A shared digest has the strictest classification of any occurrence. */
export function createArchiveInventory(documents: readonly Json[]): ArchiveInventory {
  const grades = new Map<string, Sensitivity>();
  const register = (digest: string, sensitivity: Sensitivity) => {
    grades.set(digest, combine([grades.get(digest) ?? "non-sensitive", sensitivity]));
  };
  for (const doc of documents) {
    const review = rows(object(doc.archiveReview).receipts);
    for (const item of review) {
      if (typeof item.resourceId !== "string" || !item.resourceId.startsWith("platform/files/") || typeof item.outputDigest !== "string") continue;
      register(item.outputDigest, grade(item.sensitivity));
    }
    for (const res of rows(doc.externalResources)) for (const file of rows(res.files)) {
      for (const digest of references(file)) register(digest, grade(file.sensitivity));
    }
  }
  const systems = documents.map((doc, index) => {
    const system = object(doc.system);
    const base = "system/" + encodeURIComponent(String(system.id ?? index));
    const review = rows(object(doc.archiveReview).receipts);
    const ratings = new Map(review.map(item => [item.resourceId, item]));
    const branch = (field: string, id?: unknown) => "platform/" + field + (id === undefined ? "" : "/" + digestBytes(canonicalBytes(id)).slice(7));
    const rating = (field: string, id?: unknown) => grade(ratings.get(branch(field, id))?.sensitivity);
    const own = rating("system");
    const fileNodes = (parent: string, value: unknown): ArchiveNode[] => references(value).map(digest => ({
      id: parent + "/" + digest, kind: "file", label: digest, digest, selector: base + "/platform/files/" + digest.slice(7), sensitivity: grades.get(digest) ?? "unknown",
    }));
    const allRecords = rows(doc.records);
    const links = archiveRecordLinks(allRecords);
    const gradesByRecord = new Map<string, Sensitivity>();
    const dependants = new Map<string, string[]>();
    for (const record of allRecords) {
      const id = String(record.id);
      gradesByRecord.set(id, combine([rating("records", id), ...fileNodes("", record).map(file => file.sensitivity)]));
      for (const prior of links(record)) {
        const consumers = dependants.get(prior) ?? [];
        consumers.push(id);
        dependants.set(prior, consumers);
      }
    }
    const queue = [...gradesByRecord.keys()];
    for (let index = 0; index < queue.length; index++) {
      const sourceId = queue[index];
      for (const next of dependants.get(sourceId) ?? []) {
        const effective = combine([gradesByRecord.get(next)!, gradesByRecord.get(sourceId)!]);
        if (gradesByRecord.get(next) !== effective) { gradesByRecord.set(next, effective); queue.push(next); }
      }
    }
    const projects = rows(doc.projects).map(project => {
      const id = base + "/project/" + encodeURIComponent(String(project.id));
      const records = rows(doc.records).filter(r => r.projectId === project.id).map(record => {
        const path = id + "/record/" + encodeURIComponent(String(record.id));
        return { ...group(path, "record", String(record.title ?? record.summary ?? record.kind ?? record.id), gradesByRecord.get(String(record.id)) ?? "unknown", fileNodes(path, record)), selector: base + "/" + branch("records", record.id) };
      });
      return { ...group(id, "project", String(project.name ?? project.id), rating("projects", project.id), [...records, ...fileNodes(id, project)]), selector: base + "/" + branch("projects", project.id) };
    });
    const external = rows(doc.externalResources);
    const byId = new Map(external.map(resource => [String(resource.id), resource]));
    const resourceRatings = new Map<string, Sensitivity>();
    const visiting = new Set<string>();
    function resourceSensitivity(id: string): Sensitivity {
      const cached = resourceRatings.get(id);
      if (cached) return cached;
      const resource = byId.get(id);
      if (!resource || visiting.has(id)) throw new Error("invalid external resource dependency");
      visiting.add(id);
      const dependencies = Array.isArray(resource.dependsOn) ? resource.dependsOn.map(key => resourceSensitivity(String(key))) : [];
      const files = rows(resource.files).flatMap(file => references(file).map(ref => grades.get(ref) ?? "unknown"));
      const sensitivity = combine([grade(resource.sensitivity), ...files, ...dependencies]);
      resourceRatings.set(id, sensitivity);
      visiting.delete(id);
      return sensitivity;
    }
    const resources = external.map(res => {
      const id = base + "/resource/" + encodeURIComponent(String(res.id));
      const node = group(id, String(res.adapter ?? "resource"), String(res.description ?? res.id), resourceSensitivity(String(res.id)), rows(res.files).map(file => {
        const digest = references(file)[0];
        return { id: id + "/" + encodeURIComponent(String(file.key)), kind: "file", label: String(file.key), sensitivity: grades.get(digest) ?? "unknown", digest };
      }));
      if (typeof res.version === "string") node.version = res.version;
      if (typeof res.snapshotAt === "string") node.capturedAt = res.snapshotAt;
      node.selector = base + "/external/" + String(res.id);
      node.required = res.required !== false;
      if (typeof res.status === "string") node.status = res.status;
      if (Array.isArray(res.dependsOn)) node.dependsOn = res.dependsOn.map(target => base + "/resource/" + encodeURIComponent(String(target)));
      return node;
    });
    const children = [...projects, ...resources];
    const labels: Record<string, string> = { continuity: "运营进度", registry: "工厂 Registry", units: "生产单元", graph: "工艺图", conversions: "物料转换", runs: "运行历史", ingress: "接入路由", deliveryWebhooks: "交付订阅" };
    for (const [field, label] of Object.entries(labels)) {
      const content = doc[field];
      if (content === undefined) continue;
      const path = base + "/" + field;
      if (Array.isArray(content)) {
        const entries = rows(content).map((item, position) => {
          const id = path + "/" + encodeURIComponent(String(item.id ?? position));
          return group(id, field, String(item.name ?? item.kind ?? item.id ?? position), combine([rating(field, item.id), ...[...links(item)].map(key => gradesByRecord.get(key) ?? "unknown")]), fileNodes(id, item));
        });
        children.push(group(path, field, label, "non-sensitive", entries));
      } else children.push(group(path, field, label, rating(field), fileNodes(path, content)));
    }
    // Metadata on the business system itself may reference files.
    children.push(...fileNodes(base, system));
    const node = group(base,"business_system",String(system.name ?? system.id ?? index),own,children);
    node.selector = base + "/platform";
    if (typeof doc.exportedAt === "string") node.capturedAt = doc.exportedAt;
    return node;
  });
  return { format: "mao.archive-inventory/1", tree: group("archive","archive","业务归档","non-sensitive",systems) };
}

export function verifyArchiveInventory(value: unknown, documents: readonly Json[]): void {
  if (value === undefined) {
    if (documents.some(document => document.archiveReview !== undefined || document.externalResources !== undefined)) throw new Error("reviewed archive is missing its resource inventory");
    return;
  }
  const expected = createArchiveInventory(documents);
  if (canonicalJson(value) !== canonicalJson(expected)) throw new Error("archive resource inventory does not match its business documents");
}
