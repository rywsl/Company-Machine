import type { EventBus } from "./event-bus";
import type { SqliteStore } from "./db";
import type { PrepareProjectSources } from "./project-source-mounts";
import type { Project } from "./models";
import type { RuntimeRevision } from "./runtime-revisions";

export interface MachineExecutorOptions {
  store: SqliteStore;
  events: EventBus;
  /**
   * Prepare the project boundary before the Operator starts. The default
   * server implementation validates local and uploaded sources without
   * cloning repositories. Tests and deployments may provide a stricter
   * preparation function.
   */
  prepareSources?: PrepareProjectSources;
  /** Records a portable source activation that downstream Operators can consume. */
  onActivated?: (project: Project, facts: readonly Record<string, unknown>[], machineId: string) => string[];
  /** Reads the active Foreman revision for this business Machine. */
  runtimeRevision?: (businessSystemId: string, machineId: string) => RuntimeRevision | undefined;
  /** Wakes Foreman when a source-backed Machine cannot continue yet. */
  onSourceUnavailable?: (input: { runId: string; unitRunId: string; unitId: string; businessSystemId: string; projectId: string; reason: string }) => boolean | Promise<boolean>;
  onProgress?: (runId: string, completedUnitRunId: string) => void;
}

/** Executes the ordinary, source-backed Machine unit in a durable run. */
export class MachineExecutor {
  private readonly active = new Map<string, Promise<void>>();
  private readonly activeRuns = new Map<string, string>();
  private readonly cancelledRuns = new Set<string>();
  private stopped = false;

  constructor(private readonly options: MachineExecutorOptions) {}

  dispatch(runId: string, unitRunId: string, recovering = false): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.cancelledRuns.delete(runId);
    const existing = this.active.get(unitRunId);
    if (existing) return existing;
    const work = this.run(runId, unitRunId, recovering).finally(() => {
      this.active.delete(unitRunId);
      this.activeRuns.delete(unitRunId);
    });
    this.active.set(unitRunId, work);
    this.activeRuns.set(unitRunId, runId);
    return work;
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelledRuns.add(runId);
    await Promise.allSettled([...this.active.entries()]
      .filter(([unitRunId]) => this.activeRuns.get(unitRunId) === runId)
      .map(([, work]) => work));
  }

  /** Interrupts one Machine unit and lets the caller re-dispatch its run. */
  async restartUnit(unitId: string): Promise<void> {
    const unit = this.options.store.getBusinessUnit(unitId);
    if (!unit) return;
    for (const run of this.options.store.listBusinessRuns(unit.businessSystemId)) {
      for (const unitRun of this.options.store.listUnitRuns(run.id).filter((item) => item.unitId === unitId && item.status === "running")) {
        const owner = this.options.store.db.query<{ token: string }>("SELECT token FROM unit_run_owners WHERE unit_run_id=?").get(unitRun.id);
        const failed = this.options.store.completeUnitRun(unitRun.id, "failed", [], "runtime-restart", owner?.token);
        if (failed) this.options.events.publish("machine.run.failed", { runId: run.id, unitRunId: unitRun.id, machineId: unitId, error: "runtime-restart" });
        await this.active.get(unitRun.id);
      }
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.active.values());
  }

  stop(): void {
    this.stopped = true;
  }

  private async run(runId: string, unitRunId: string, recovering: boolean): Promise<void> {
    const { store, events } = this.options;
    if (this.cancelledRuns.has(runId)) return;
    const unitRun = store.getUnitRun(runId, unitRunId);
    const run = store.getBusinessRun(runId);
    const unit = unitRun ? store.getBusinessUnit(unitRun.unitId) : undefined;
    if (!unitRun || !run || !unit || unit.kind !== "machine" || unitRun.status !== "running") return;

    const sessionId = unitRun.sessionId ?? `machine:${unitRun.id}`;
    const attempt = store.startMachineAttempt(unitRun.id, sessionId, recovering);
    if (!attempt) return;
    events.publish("machine.run.claimed", {
      runId,
      unitRunId,
      machineId: unit.id,
      sessionId,
      attempt: attempt.attempt,
      recovering,
    });
    const project = unit.projectId ? store.getProject(unit.projectId) : undefined;
    try {
      if (!unit.projectId) throw new Error("machine-project-unavailable");
      if (!project || project.businessSystemId !== unit.businessSystemId) throw new Error("machine-project-unavailable");
      let sourceFacts: readonly Record<string, unknown>[] = [];
      if (this.options.prepareSources) {
        const prepared = await this.options.prepareSources(project);
        try {
          sourceFacts = prepared?.facts ?? [];
          if (this.stopped || this.cancelledRuns.has(runId)) return;
        } finally {
          prepared?.close();
        }
      }
      const revision = this.options.runtimeRevision?.(unit.businessSystemId, unit.id);
      if (revision) {
        sourceFacts = [...sourceFacts, {
          kind: "runtime.revision",
          revision: { id: revision.id, summary: revision.patchSummary, capabilities: revision.capabilities, configuration: revision.configuration },
        }];
      }
      if (this.stopped || this.cancelledRuns.has(runId)) return;
      const outputs = this.options.onActivated?.(project, sourceFacts, unit.id) ?? [];
      const completed = store.completeUnitRun(unitRun.id, "completed", outputs, undefined, attempt.ownerToken);
      store.finishMachineAttempt(unitRun.id, attempt.attempt, completed ? "completed" : "failed", completed ? undefined : "machine-run-already-finished");
      if (!completed) return;
      events.publish("machine.run.completed", {
        runId,
        unitRunId,
        machineId: unit.id,
        state: "SUCCEEDED",
        attempt: attempt.attempt,
        outputs: completed.outputs,
      });
      this.options.onProgress?.(runId, completed.id);
    } catch (error) {
      if (this.stopped || this.cancelledRuns.has(runId)) return;
      const message = error instanceof Error ? error.message : String(error);
      const repositorySourceUnavailable = unit.projectId && project
        ? project.sources.some((source) => source.kind === "repo_url") && (message === "project-source-unavailable" || message === "project-repository-invalid")
        : false;
      if (repositorySourceUnavailable && this.options.onSourceUnavailable) {
        const shouldWait = await this.options.onSourceUnavailable({
          runId, unitRunId, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId!, reason: message,
        });
        if (!shouldWait) {
          const failed = store.completeUnitRun(unitRun.id, "failed", [], message, attempt.ownerToken);
          store.finishMachineAttempt(unitRun.id, attempt.attempt, failed ? "failed" : "completed", failed ? message : undefined);
          if (failed) {
            events.publish("machine.run.failed", { runId, unitRunId, machineId: unit.id, attempt: attempt.attempt, error: message });
            this.options.onProgress?.(runId, failed.id);
          }
          return;
        }
        const waiting = store.completeUnitRun(unitRun.id, "waiting_resources", [], "waiting-foreman-action", attempt.ownerToken);
        if (waiting) {
          events.publish("machine.run.waiting_foreman", { runId, unitRunId, machineId: unit.id, reason: message });
          await this.options.onSourceUnavailable?.({
            runId, unitRunId, unitId: unit.id, businessSystemId: unit.businessSystemId, projectId: unit.projectId!, reason: message,
          });
        }
        store.finishMachineAttempt(unitRun.id, attempt.attempt, "failed", waiting ? message : "machine-run-already-finished");
        return;
      }
      const failed = store.completeUnitRun(unitRun.id, "failed", [], message, attempt.ownerToken);
      store.finishMachineAttempt(unitRun.id, attempt.attempt, failed ? "failed" : "completed", failed ? message : undefined);
      if (!failed) return;
      events.publish("machine.run.failed", {
        runId,
        unitRunId,
        machineId: unit.id,
        attempt: attempt.attempt,
        error: message,
      });
      this.options.onProgress?.(runId, failed.id);
    }
  }
}
