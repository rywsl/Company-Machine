import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { LocalMachineGit } from "../backend/src/machine-git-local";
import { maintenanceDrain } from "../backend/src/backup-recovery";
import { canonicalJson } from "../backend/src/legacy/foundation";

// Read only. Never copy cell values, paths to private repositories or credentials to the report.
export async function managementInventory(root: string, file = join(root, "factory.db")) {
  const db = new Database(file, { readonly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    db.exec("BEGIN");
    const tables = new Set(db.query<{name:string}>("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const counts: Record<string,number> = {};
    const names = ["projects", "business_systems", "business_units", "business_graph_releases", "business_runs",
      "unit_runs", "runtime_revisions", "machine_development", "deliveries", "artifacts", "project_sources",
      "foreman_outbox", "business_foreman_sessions", "async_foreman_sessions", "foreman_conversations",
      "management_revisions", "management_commands", "management_effects", "management_conflicts"];
    for (const name of names) if (tables.has(name)) counts[name] = db.query("SELECT COUNT(*) AS n FROM "+name).get()!.n;
    const maintenance=maintenanceDrain(db,tables);
    const running=maintenance.blockers.runningUnits+maintenance.blockers.runningBusinesses>0;
    const inventory:Record<string,number>={};
    // These totals can change when a staged copy rotates authority or converts
    // old records. They are reported separately from stable identity counts.
    for(const name of ["business_resource_grants","runtime_permission_grants","secret_requests","secret_audit",
      "approval_votes","approvals","human_action_cards","delivery_webhooks","action_receipts","receipts",
      "foreman_mailbox_receipts","harness_profiles","async_harness_profiles","operator_skill_versions",
      "registry_snapshots","epoch_pointers","management_releases","production_publications","management_lineage",
      "management_git_repositories","management_git_mappings","management_git_reference_grants","management_git_reference_objects",
      "execution_hosts","execution_bindings","execution_tasks","execution_priorities","unit_recovery_reviews"]) {
      if(tables.has(name))inventory[name]=Number(db.query("SELECT COUNT(*) AS n FROM "+name).get()!.n);
    }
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
    return { format:"mao.management-inventory/1", counts, inventory, running, maintenance, history,
      unassignedRepositories:repositories.size, snapshotVerified:false };
  } finally { db.close(); }
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? process.env.FACTORY_ROOT ?? ".factory");
  console.log(JSON.stringify(await managementInventory(root, process.argv[3]),null,2));
}
