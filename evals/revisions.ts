import { createHash } from "node:crypto";
import { PromptLibrary, prompts, type PromptRole } from "../backend/src/prompt-library";
import { promptResources } from "../backend/src/prompt-resources";
import { closure, locales, prepare, type Scenario } from "./scenarios";

export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function digest(library: PromptLibrary) {
  return hash([library.manifest, ...[...library.records.keys()].sort().map(id => library.get(id))]);
}
function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw Error("Unable to read prompt revision from Git");
  return result.stdout;
}
export function readRevision(ref: string) {
  const revision = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").toString().trim();
  if (!/^[a-f0-9]{40,64}$/.test(revision)) throw Error("Invalid prompt revision");
  // Read blobs only, never execute checkout code or load historical credentials.
  const paths = git("ls-tree", "-r", "-z", revision, "--", "prompts").toString().split("\0")
    .flatMap(line => {
      const m = /^100644 blob ([a-f0-9]+)\t(prompts\/[\w./-]+\.yaml)$/.exec(line);
      return m ? [{ id: m[1], path: m[2] }] : [];
    });
  if (!paths.some(row => row.path === "prompts/manifest.yaml")) throw Error("Revision predates the YAML prompt catalog");
  const result = Bun.spawnSync(["git", "cat-file", "--batch"], {
    stdin: Buffer.from(paths.map(p => p.id + "\n").join("")), stdout: "pipe", stderr: "pipe",
  });
  if (result.exitCode !== 0) throw Error("Cannot read prompt blobs");
  const resources: Record<string, string> = {};
  let offset = 0;
  for (const { id, path } of paths) {
    const end = result.stdout.indexOf(10, offset);
    const [actual, type, length] = result.stdout.subarray(offset, end).toString().split(" ");
    if (actual !== id || type !== "blob" || !/^\d+$/.test(length)) throw Error("Malformed prompt blob");
    offset = end + 1;
    resources[path] = result.stdout.subarray(offset, offset + Number(length)).toString();
    offset += Number(length) + 1;
  }
  return { revision, library: new PromptLibrary(resources) };
}

export function changes(before: PromptLibrary, after = prompts) {
  const ids = new Set([...before.records.keys(), ...after.records.keys()]);
  return [...ids].filter(id => hash(before.records.get(id) ?? null) !== hash(after.records.get(id) ?? null)).map(id => ({
    id, previousVersion: before.records.get(id)?.version ?? null, version: after.records.get(id)?.version ?? null,
  }));
}

export function dependencies(scenario: Scenario, library = prompts) {
  const explicit = closure(library, scenario.targets);
  const direct = new Set<string>();
  const mounted = new Set<string>();
  for (const step of scenario.steps) for (const locale of locales) {
    const input = prepare(step, locale, library);
    input.ids.forEach(id => direct.add(id));
    input.mounted.forEach(id => mounted.add(id));
  }
  return { explicit, direct: [...direct], mounted: [...mounted] };
}
export function impacted(cases: Scenario[], changed: string[], compare?: PromptLibrary) {
  const roles = new Set<PromptRole>();
  for (const id of changed) {
    const record = prompts.records.get(id) ?? compare?.records.get(id);
    if (!record || record.metadata.role === "shared") { roles.add("operator"); roles.add("foreman"); }
    else if (id.startsWith("management.") || record.metadata.category === "feedback" || !prompts.records.has(id))
      roles.add(record.metadata.role);
  }
  return cases.filter(item => {
    if (item.steps.some(s => roles.has(s.role) || compare && hash(compare.manifest.roles[s.role]) !== hash(prompts.manifest.roles[s.role]))) return true;
    const { direct, mounted, explicit } = dependencies(item);
    return [...direct, ...mounted, ...explicit].some(id => changed.includes(id));
  });
}

// Catch new/deleted resources even if the compiled lookup table is stale.
export function assertIndex() {
  const actual = [...new Bun.Glob("prompts/**/*.yaml").scanSync(".")].map(s => s.replaceAll("\\", "/")).sort();
  if (hash(actual) !== hash(Object.keys(promptResources).sort())) throw Error("Run bun run prompt:index");
}
