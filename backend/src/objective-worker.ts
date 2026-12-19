import type { AcpSpawn } from "./acp";
import { runOfflineObjectiveHarness } from "./async-coordinators";
import type { AsyncBusinessStore, AsyncHarnessProfile } from "./async-db";
import { objectiveLogin, type ObjectiveLogin } from "./foreman-host";
import { withActiveAssetSnapshot } from "./asset-cli";
import { resolveOfficialHarness, type OfficialSpawn } from "./harness";
import { HarnessTurn } from "./harness-turn";
import { FactoryError } from "./legacy/errors";
import { canonicalJson, randomUuid } from "./legacy/foundation";
import type { Snapshot } from "./legacy/snapshot";
import { isLocalObjectiveProfile, isOfflineObjectiveProfile } from "./objective-discovery";
import { ObjectiveTaskDispatchStore, type ObjectiveWorkerBinding } from "./objective-dispatch";
import { objectiveWorkerMcpFormat, openObjectiveWorkerMcp } from "./objective-worker-mcp";
import { getActivePlatformSettings } from "./platform-settings";
import { renderPrompt } from "./prompt-library";
import type { BlobProvider } from "./providers";

const leaseSeconds = 610;
const concurrency = 4;

export function offlineObjectiveWorkerProfile(snapshot: Snapshot, { agent_key, runtime_key }: ObjectiveWorkerBinding, local = false): AsyncHarnessProfile {
  const agent = snapshot.doc(agent_key);
  const runtime = snapshot.doc(runtime_key);
  const definition = resolveOfficialHarness(runtime.metadata.name);
  const image = runtime.spec.inject?.volume;
  const allowed = runtime.spec.models_allowed as string[];
  const model = agent.spec.model ?? (allowed?.length === 1 ? allowed[0] : undefined);
  if (!definition || (!local && !isOfflineObjectiveProfile({ image, network: "none" })) || !model || !allowed?.includes(model)) {
    throw new FactoryError("OBJECTIVE_FORBIDDEN", "目标 Worker 缺少固定的离线 Harness", { id: agent_key, reason: "offline-worker-unavailable" });
  }
  return { id: agent_key, runtime: definition.id, role: "worker", model, ...(local ? { execution_mode: "native_host" } : { image }), network: "none" };
}

export class OfflineObjectiveWorkers {
  private readonly running = new Map<string, { turn?: HarnessTurn; done: Promise<void> }>();
  private readonly owner = randomUuid();
  private closed = false;

  constructor(private readonly options: {
    store: AsyncBusinessStore; dispatches: ObjectiveTaskDispatchStore; root: string; blob: BlobProvider;
    ensureRuntime: () => Promise<void>; enabled: () => Promise<boolean>; cwd?: string; spawn?: OfficialSpawn; acpSpawn?: AcpSpawn;
  }) {}

  async recover() {
    const slots = concurrency - this.running.size;
    if (this.closed || slots <= 0) return;
    const ids = await this.options.dispatches.listReady(concurrency);
    for (const id of ids.filter((id) => !this.running.has(id)).slice(0, slots)) {
      const entry = { done: Promise.resolve(), turn: undefined as HarnessTurn | undefined };
      entry.done = this.run(id, entry).catch(async (error) => {
        if (!this.closed) await this.options.store.appendEvent("objective.worker.dispatch.failed", {
          message_id: id, code: error instanceof FactoryError ? error.code : "OBJECTIVE_WORKER_DISPATCH_FAILED",
        });
      }).finally(() => { this.running.delete(id); });
      this.running.set(id, entry);
      void entry.done.catch(() => { /* Dispatch will resume after a state store outage. */ });
    }
  }

  private async run(id: string, entry: { turn?: HarnessTurn }) {
    const { root, blob, store, dispatches, enabled } = this.options;
    await this.options.ensureRuntime();
    if (this.closed || !await enabled()) return;
    await withActiveAssetSnapshot(store.db, blob, root, async (snapshot) => {
      let login:ObjectiveLogin, pinned:AsyncHarnessProfile|undefined;
      const claim = await dispatches.claim(snapshot, id, this.owner, leaseSeconds, store.harnessHost ? async(db,assignment,until)=>{
        const planner=(await store.listHarnessProfiles(db)).find(item=>item.role==="foreman");
        if(!planner)return false;
        pinned=offlineObjectiveWorkerProfile(snapshot,assignment.worker,isLocalObjectiveProfile(planner));
        if(!isLocalObjectiveProfile(pinned))return true;
        login=await objectiveLogin(store,db,pinned,assignment.objective_id,until);
        return !!login;
      } : undefined);
      if (!claim || this.closed) return login?.release();
      const { assignment } = claim;
      const turn = entry.turn = new HarnessTurn();
      login?.watch(()=>{void turn.close();});
      try {
        const planner = pinned ? undefined : (await store.listHarnessProfiles()).find(item => item.role === "foreman");
        const profile = pinned ?? offlineObjectiveWorkerProfile(snapshot, assignment.worker, isLocalObjectiveProfile(planner));
        if(login&&!await login.valid())return;
        const task = canonicalJson({
          task: assignment.task, plan_asset: assignment.plan_asset, cycle_id: assignment.cycle_id,
          agent: assignment.worker.agent_key, charter: snapshot.doc(assignment.worker.agent_key).spec.charter,
        });
        const startAssignedRun = () => dispatches.startRun(snapshot, claim, {
          line: assignment.task.line, inputs: assignment.task.inputs, requestKey: assignment.message_id,
        },login?.valid);
        const runtime = snapshot.doc(assignment.worker.runtime_key);
        if (runtime.spec.invoke?.mcp?.format === objectiveWorkerMcpFormat) {
          if (profile.runtime !== "kimi-code") throw new Error("Objective Worker MCP requires Kimi Code");
          const mailbox = openObjectiveWorkerMcp(async () => {
            if (this.closed || !await enabled() || this.closed) throw new Error("Objective Worker is unavailable");
            return (await startAssignedRun()).id;
          }, async (runId) => {
            if (this.closed || !await enabled() || this.closed || login&&!await login.valid()) return null;
            const summary = await store.db.query<{ run_id: string; state: string; as_of_seq: number | string }>(`
              SELECT run.id AS run_id,run.state,(SELECT COALESCE(MAX(seq),0) FROM events WHERE run_id=run.id) AS as_of_seq
              FROM run_requests AS request JOIN runs AS run ON run.id=request.run_id
              JOIN execution_origins AS origin ON origin.kind='run' AND origin.execution_id=run.id
              WHERE run.id=? AND request.agent=? AND request.cycle_id=? AND request.task_id=? AND origin.objective_id=?
                AND origin.parent_kind='turn' AND origin.parent_id=?
            `).get(runId, assignment.task.agent, assignment.cycle_id, assignment.task_id, assignment.objective_id, claim.turn_id);
            return summary && { ...summary, as_of_seq: Number(summary.as_of_seq) };
          });
          try {
            await runOfflineObjectiveHarness(turn, profile, task,
              renderPrompt("shared.objective-worker-mcp", getActivePlatformSettings().promptLocale),
              this.options, mailbox);
          } finally {
            await mailbox.close();
          }
          if (!mailbox.started() && !this.closed && (!login || await login.valid())) await dispatches.fail(snapshot, claim);
          return;
        }
        const output = await runOfflineObjectiveHarness(turn, profile, task,
          renderPrompt("shared.objective-worker-json", getActivePlatformSettings().promptLocale), this.options);
        if (this.closed || !await enabled() || login&&!await login.valid()) return;
        if (canonicalJson(output) !== '{"action":"run_start"}') {
          await dispatches.fail(snapshot, claim);
          return;
        }
        await startAssignedRun();
      } catch (error) {
        if (this.closed || login&&!await login.valid()) return;
        await dispatches.fail(snapshot, claim);
        throw error;
      } finally {
        await turn.close();
        await login?.release();
      }
    });
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.running.values()].map(async ({ turn, done }) => {
      await turn?.close();
      await done;
    }));
  }
}
