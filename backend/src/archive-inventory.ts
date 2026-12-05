import { canonicalJson } from "./legacy/foundation";

type Json = Record<string, unknown>;
type Sensitivity = "non-sensitive" | "unknown" | "sensitive";
export type ArchiveNode = {
  id: string; kind: string; label: string; sensitivity: Sensitivity;
  digest?: string; version?: string; capturedAt?: string; required?: boolean;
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
    const platform = review.find(r => r.resourceId === "platform");
    const own = grade(platform?.sensitivity);
    const fileNodes = (parent: string, value: unknown): ArchiveNode[] => references(value).map(digest => ({
      id: parent + "/" + digest, kind: "file", label: digest, digest, sensitivity: grades.get(digest) ?? "unknown",
    }));
    const projects = rows(doc.projects).map(project => {
      const id = base + "/project/" + encodeURIComponent(String(project.id));
      const records = rows(doc.records).filter(r => r.projectId === project.id).map(record => {
        const path = id + "/record/" + encodeURIComponent(String(record.id));
        return group(path, "record", String(record.title ?? record.summary ?? record.kind ?? record.id), own, fileNodes(path,record));
      });
      return group(id, "project", String(project.name ?? project.id), own, [...records,...fileNodes(id,project)]);
    });
    const resources = rows(doc.externalResources).map(res => {
      const id = base + "/resource/" + encodeURIComponent(String(res.id));
      const node = group(id, String(res.adapter ?? "resource"), String(res.description ?? res.id), grade(res.sensitivity), rows(res.files).map(file => {
        const digest = references(file)[0];
        return { id: id + "/" + encodeURIComponent(String(file.key)), kind: "file", label: String(file.key), sensitivity: grades.get(digest) ?? "unknown", digest };
      }));
      if (typeof res.version === "string") node.version = res.version;
      if (typeof res.snapshotAt === "string") node.capturedAt = res.snapshotAt;
      node.required = res.required !== false;
      if (typeof res.status === "string") node.status = res.status;
      if (Array.isArray(res.dependsOn)) node.dependsOn = res.dependsOn.map(String);
      return node;
    });
    const { projects: _projects, records: _records, externalResources: _resources, ...other } = doc;
    const children = [...projects, ...resources, ...fileNodes(base,other)];
    if (doc.continuity) children.push(group(base + "/continuity","continuity","运营进度",own,[]));
    const node = group(base,"business_system",String(system.name ?? system.id ?? index),own,children);
    if (typeof doc.exportedAt === "string") node.capturedAt = doc.exportedAt;
    return node;
  });
  return { format: "mao.archive-inventory/1", tree: group("archive","archive","业务归档","non-sensitive",systems) };
}

export function verifyArchiveInventory(value: unknown, documents: readonly Json[]): void {
  const expected = createArchiveInventory(documents);
  if (canonicalJson(value) !== canonicalJson(expected)) throw new Error("archive resource inventory does not match its business documents");
}
