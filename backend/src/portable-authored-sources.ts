import { authoredProjectSourceFormat, maxAuthoredProjectSourceSize, readAuthoredProjectSourceArchive } from "./authored-project-source";

const digestPattern = /^sha256:[a-f0-9]{64}$/;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Authored sources and their historical revisions must be self-contained. */
export function portableAuthoredSourceDigests(document: unknown): Set<string> {
  const digests = new Set<string>();
  const projects = record(document)?.projects;
  if (!Array.isArray(projects)) return digests;
  for (const project of projects) {
    const sources = record(project)?.sources;
    if (!Array.isArray(sources)) continue;
    for (const input of sources) {
      const source = record(input);
      const metadata = record(source?.metadata);
      if (metadata?.format !== authoredProjectSourceFormat) continue;
      const { digest, revisions = [] } = metadata;
      if (source?.kind !== "uploaded_file" || typeof digest !== "string" || !digestPattern.test(digest)
        || source.ref !== `cas://${digest}` || !Array.isArray(revisions)) throw new Error("invalid portable authored project source");
      digests.add(digest);
      for (const ref of revisions) {
        if (typeof ref !== "string" || !ref.startsWith("cas://") || !digestPattern.test(ref.slice(6))) throw new Error("invalid portable authored project source revision");
        digests.add(ref.slice(6));
      }
    }
  }
  return digests;
}

export async function verifyPortableAuthoredSourceFile(path: string): Promise<void> {
  const file = Bun.file(path);
  if (file.size > maxAuthoredProjectSourceSize) throw new Error("portable authored project source is too large");
  await readAuthoredProjectSourceArchive(new Uint8Array(await file.arrayBuffer()));
}
