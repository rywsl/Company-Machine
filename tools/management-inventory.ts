import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { LocalMachineGit } from "../backend/src/machine-git-local";
import { canonicalJson } from "../backend/src/legacy/foundation";

// Read only. Never copy cell values, paths to private repositories or credentials to the report.
export async function managementInventory(root: string, file = join(root, "factory.db")) {
  const db = new Database(file, { readonly: true });
  try {
    const tables = new Set(db.query("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const counts: Record<string,number> = {};
    const names = ["projects", "business_systems", "business_units", "business_graph_releases", "business_runs",
      "unit_runs", "runtime_revisions", "machine_development", "deliveries", "artifacts", "project_sources",
      "foreman_outbox", "business_foreman_sessions", "async_foreman_sessions", "foreman_conversations",
      "management_revisions", "management_commands", "management_effects", "management_conflicts"];
    for (const name of names) if (tables.has(name)) counts[name] = db.query("SELECT COUNT(*) AS n FROM "+name).get()!.n;
    const running = ["unit_runs", "business_runs"].filter(t => tables.has(t)).map(t =>
      db.query("SELECT COUNT(*) AS n FROM "+t+" WHERE status='running'").get()!.n);
    const machines = tables.has("machine_development") ? db.query("SELECT machine_id,state FROM machine_development").all() : [];
    const directory = join(root, "machine-git");
    const repositories = new Set(existsSync(directory) ? readdirSync(directory).filter(key=>/^[0-9a-f]{64}$/.test(key)) : []);
    const history = [];
    for (const machine of machines) {
      const key = createHash("sha256").update(machine.machine_id).digest("hex");
      const state = JSON.parse(machine.state);
      const bare = repositories.delete(key);
      const refs = bare ? [...await new LocalMachineGit(join(directory,key)).refs()].sort() : [];
      history.push({ key, bare, refs: refs.length, digest: createHash("sha256").update(canonicalJson(refs)).digest("hex"),
        archived: !!state.gitBundleRef, releases: state.releases?.length ?? 0, drafts: state.privateRevisions?.length ?? 0 });
    }
    return { format:"mao.management-inventory/1", counts, running: running.some(Boolean), history,
      unassignedRepositories:repositories.size, snapshotVerified:false };
  } finally { db.close(); }
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? process.env.FACTORY_ROOT ?? ".factory");
  console.log(JSON.stringify(await managementInventory(root, process.argv[3]),null,2));
}
