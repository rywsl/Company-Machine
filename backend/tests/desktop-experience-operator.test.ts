import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncBusinessStore } from "../src/async-db";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { AttemptBrowserVision } from "../src/browser-vision";
import { SqliteStore } from "../src/db";
import type { DesktopPerceptionHost, DesktopPerceptionScope } from "../src/desktop-perception";
import type { BusinessUnit } from "../src/models";
import { operatorMachines } from "../src/operator-machines";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { DesktopExperienceStore, type UiAnnotation } from "../src/ui-experience";
import { createUnitRunOwner } from "../src/unit-run-owner";

type Store = SqliteStore | Awaited<ReturnType<typeof openAsyncBusinessStore>>;
type Note = Omit<UiAnnotation, "status">;
type Frame = { frame: number; viewId: string };
type Row = { annotations?: UiAnnotation[]; details?: Row[] };
type View = Frame & { objects: Row[]; details?: Row[] };
const surfaceId = "design.canvas";
const otherSurface = "design.viewer";
const tool: Note = {
  id: "properties",
  kind: "tool",
  revision: 0,
  semanticKey: "show_properties",
  label: "属性",
  context: "设计工具栏",
  meaning: "打开属性面板",
  verify: "检查面板标题",
};
const situation: Note = {
  id: "selection",
  kind: "situation",
  revision: 0,
  semanticKey: "check_selection",
  label: "检查选择",
  context: "属性面板",
  meaning: "确认当前选中的对象",
  verify: "核对选择数量",
};
const iconGroup = "c".repeat(64);
const detail = (frame: number) => "g" + frame + "_1";

async function exercise(store: Store, root: string) {
  type Access = {
    owner: Omit<DesktopPerceptionScope, "surfaceId">;
    generation: string;
    experience?: "read" | "write";
    approve: boolean;
  };
  const grants = new Map<string, Access>();
  let captures = 0,
    evidence = 0;
  function access(scope: DesktopPerceptionScope, generation?: string) {
    const entry = grants.get(scope.unitRunId)!;
    expect(scope).toEqual({ ...entry.owner, surfaceId: scope.surfaceId });
    if (generation !== undefined) expect(generation).toBe(entry.generation);
    return entry;
  }
  // Every owner sees the same icon. Matching never filters by user, surface or
  // business identifiers. Scope and approval must be enforced by MAO itself.
  const host: DesktopPerceptionHost = {
    async authorize(scope) {
      const { generation, experience } = access(scope);
      return { generation, pixels: false, ...(experience && { experience }) };
    },
    async capture(scope, generation) {
      access(scope, generation);
      return { rgb: new Uint8Array(64 * 48 * 3), width: 64, height: 48, sequence: ++captures };
    },
    async approveExperience(scope, generation, entry) {
      expect(["properties", "selection"]).toContain(entry.id);
      return access(scope, generation).approve;
    },
    open() {
      let latest = 0;
      return {
        supportsNegative: true,
        observe: () => ++latest,
        inspect: (frame, source, details) => ({
          frame,
          width: 64,
          height: 48,
          epoch: 1,
          quality: "exact",
          keyframes: [],
          objects: [{ ref: "r1", box: [0, 0, 64, 48], role: "pane", layer: "ui", source, agreement: "vision_only" }],
          ...(details && { details: [{ ref: detail(frame), box: [8, 8, 24, 24], score: 0.97 }] }),
        }),
        experienceEvidence({ scope, generation, frame, target, annotation }) {
          access(scope, generation);
          expect(frame).toBe(latest);
          const isTool = annotation.kind === "tool";
          expect(target).toBe(isTool ? "r1" : detail(frame));
          evidence++;
          return {
            prototype: new Uint8Array(160).fill(isTool ? 17 : 25),
            surround: new Uint8Array(144).fill(39),
            iconGroup,
          };
        },
        async matchExperience({ scope, generation, frame, candidates, details }) {
          access(scope, generation);
          expect(frame).toBe(latest);
          return candidates.map((item) => {
            expect(item.iconGroup).toBe(iconGroup);
            expect(item.surround).toHaveLength(144);
            expect(item.prototype).toHaveLength(160);
            const hit = { id: item.id, revision: item.revision };
            if (item.prototype![0] === 17) return { ...hit, target: "r1" };
            return details ? { ...hit, target: detail(frame) } : { ...hit, parent: "r1", box: [8, 8, 24, 24] };
          });
        },
        read() {
          throw Error("no pixel export");
        },
        close() {},
      };
    },
  };
  const runtime = new AuthoredMachineRuntime({
    provider: () => {
      throw Error("no container");
    },
    prepareSources: async () => undefined,
    state: store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db),
    desktopPerception: host,
  });
  const visions: AttemptBrowserVision[] = [];
  async function claim(unit: BusinessUnit) {
    const owner = createUnitRunOwner();
    const run =
      store instanceof SqliteStore
        ? store.createBusinessRun(unit.businessSystemId)!
        : await store.createBusinessRun({ businessSystemId: unit.businessSystemId });
    const attempt =
      store instanceof SqliteStore
        ? store.claimUnitRun(run.id, unit.id, "session", owner)!
        : (await store.claimUnitRun(run.id, unit.id, owner.token))!;
    expect(attempt.status).toBe("running");
    expect((await store.getBusinessUnit(unit.id))?.status).toBe("running");
    const active = () =>
      store instanceof SqliteStore
        ? store.ownsRunningUnitRun(attempt.id, owner.token)
        : store.ownsUnitRunClaim(attempt.id, owner.token);
    const scope = { businessSystemId: unit.businessSystemId, projectId: unit.projectId!, unitId: unit.id };
    const grant: Access = {
      owner: { ...scope, runId: run.id, unitRunId: attempt.id },
      generation: "private-" + attempt.id,
      approve: false,
    };
    grants.set(attempt.id, grant);
    const vision = new AttemptBrowserVision(join(root, "mailbox-" + attempt.id));
    visions.push(vision);
    const invoke = operatorMachines(runtime, store, unit, attempt, owner.token, active, () => {})!;
    const call = (op: string, args: Record<string, unknown>) => invoke(op, args, crypto.randomUUID(), vision);
    const execution = { runId: run.id, unitRunId: attempt.id };
    const experiences = (binding?: typeof execution) =>
      new DesktopExperienceStore(
        store.db,
        { ...scope, surfaceId },
        async () => {
          expect(await active()).toBe(true);
        },
        () => new Date().toISOString(),
        binding,
      );
    return {
      grant,
      observe: async (surface = surfaceId, details = true) =>
        ((await call("desktop.observe", { surfaceId: surface, perception: { details } })) as { perception: View })
          .perception,
      save: ({ viewId, frame }: Frame, annotation: Note, surface = surfaceId) =>
        call("desktop.annotate", {
          surfaceId: surface,
          viewId,
          frame,
          target: annotation.kind === "tool" ? "r1" : detail(frame),
          annotation,
        }),
      revoke: (revision: number) =>
        call("desktop.annotate", { surfaceId, annotation: { id: tool.id, revision, revoke: true } }),
      candidates: () => experiences(execution).candidates(),
      async assertBound(revision: number) {
        // The callback above remains live. The store itself must fence both
        // IDs, including INSERT and UPDATE, on the same database statement.
        const verified = await experiences(execution).candidates();
        expect(verified.find((item) => item.id === tool.id)?.revision).toBe(revision);
        for (const binding of [
          undefined,
          { ...execution, runId: crypto.randomUUID() },
          { ...execution, unitRunId: crypto.randomUUID() },
        ]) {
          const wrong = experiences(binding);
          expect(await wrong.candidates()).toEqual([]);
          const samples = async () => ({ prototype: new Uint8Array(160).fill(17), iconGroup });
          for (const value of [
            { ...tool, id: "unbound" },
            { ...tool, revision, label: "未授权更改" },
            { id: tool.id, revision, revoke: true },
          ]) {
            await expect(wrong.save(value, samples, async () => true)).rejects.toHaveProperty(
              "code",
              "UI_EXPERIENCE_CONFLICT",
            );
          }
        }
        expect(await experiences(execution).candidates()).toEqual(verified);
      },
      finish: async () => {
        const done = await store.completeUnitRun(attempt.id, "completed", [], undefined, owner.token);
        expect(done?.status).toBe("completed");
        expect(await active()).toBe(false);
        vision.close();
      },
    };
  }
  async function project(businessSystemId: string, name: string) {
    const record =
      store instanceof SqliteStore
        ? store.createIntake({ business_system_id: businessSystemId, name, skip_default_units: true })
        : await store.createProject({ businessSystemId, name });
    return { businessSystemId, projectId: record.id };
  }
  const operator = (base: { businessSystemId: string; projectId: string }, id: string) =>
    store.createBusinessUnit({ ...base, id, name: id, kind: "operator", status: "ready", metadata: {} });
  const primary = await store.createBusinessSystem({ name: "Design" });
  const other = await store.createBusinessSystem({ name: "Engineering" });
  const scope = await project(primary.id, "Draft");
  const unit = await operator(scope, "designer");
  const siblings = [
    await operator(scope, "reviewer"),
    await operator(await project(primary.id, "Assembly"), "builder"),
    await operator(await project(other.id, "Draft"), "engineer"),
  ];
  try {
    const first = await claim(unit);
    const start = await first.observe();
    await expect(first.save(start, tool)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    expect(evidence).toBe(0);
    first.grant.experience = "write";
    const basis = await first.observe();
    expect(await first.save(basis, tool)).toEqual({ id: tool.id, revision: 1, status: "candidate" });
    expect(await first.candidates()).toEqual([]);
    const review = await first.observe();
    expect(review.objects[0].annotations).toBeUndefined();
    first.grant.approve = true;
    expect(await first.save(review, { ...tool, revision: 1 })).toEqual({
      id: tool.id,
      revision: 2,
      status: "verified",
    });
    expect(await first.save(review, situation)).toEqual({ id: situation.id, revision: 1, status: "verified" });
    await first.assertBound(2);
    const approved = await first.observe();
    expect(approved).toMatchObject({ annotation_count: 2, annotated_count: 2 });
    expect(approved.objects[0].annotations).toEqual([{ ...tool, revision: 2, status: "verified" }]);
    expect(approved.details![0].annotations).toEqual([{ ...situation, revision: 1, status: "verified" }]);
    expect(JSON.stringify(approved)).not.toMatch(/prototype|surround|iconGroup|private-|unitRunId/);
    const edit = { ...tool, revision: 2, label: "选择属性" };
    expect(await first.save(approved, edit)).toEqual({ id: tool.id, revision: 3, status: "verified" });
    await expect(first.save(approved, edit)).rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
    const previous = await first.observe();
    const revised = [{ ...edit, revision: 3, status: "verified" }];
    expect(previous.objects[0].annotations).toEqual(revised);
    await first.finish();
    await expect(first.revoke(3)).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");

    for (const sibling of siblings) {
      const separate = await claim(sibling);
      separate.grant.experience = "write";
      separate.grant.approve = true;
      const view = await separate.observe();
      expect(view.objects[0].annotations).toBeUndefined();
      expect(view.details![0].annotations).toBeUndefined();
      expect(await separate.candidates()).toEqual([]);
      expect(await separate.save(view, tool)).toEqual({ id: tool.id, revision: 1, status: "verified" });
      expect((await separate.observe()).objects[0].annotations![0].label).toBe(tool.label);
      await separate.finish();
    }

    const next = await claim(unit);
    expect(next.grant.owner.unitRunId).not.toBe(first.grant.owner.unitRunId);
    expect((await next.observe()).objects[0].annotations).toBeUndefined();
    next.grant.experience = "read";
    const read = await next.observe();
    expect(read.viewId).not.toBe(previous.viewId);
    expect(read.objects[0].annotations).toEqual(revised);
    expect(read.details![0].annotations).toEqual(approved.details![0].annotations);
    await expect(next.revoke(3)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    await expect(next.save(read, { ...edit, revision: 3 })).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_DENIED");
    next.grant.experience = "write";
    next.grant.approve = true;
    const compact = await next.observe(surfaceId, false);
    expect(compact.details).toBeUndefined();
    expect(compact.objects[0].annotations).toEqual(revised);
    expect(compact.objects[0].details).toEqual([
      { box: [8, 8, 24, 24], can_act: false, annotations: approved.details![0].annotations },
    ]);
    await expect(next.save(compact, { ...situation, revision: 1 })).rejects.toHaveProperty(
      "code",
      "DESKTOP_PERCEPTION_EXPIRED",
    );
    const fresh = await next.observe();
    const stale = { ...edit, revision: 3 };
    await expect(next.save(previous, stale)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    await expect(next.save(read, stale)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    const alternate = await next.observe(otherSurface);
    expect(alternate.objects[0].annotations).toBeUndefined();
    expect(alternate.details![0].annotations).toBeUndefined();
    expect(await next.save(alternate, tool, otherSurface)).toEqual({ id: tool.id, revision: 1, status: "verified" });
    expect(fresh.objects[0].annotations).toEqual(revised);
    const before = { captures, evidence };
    expect(await next.revoke(3)).toEqual({ id: tool.id, revision: 4, status: "revoked" });
    expect({ captures, evidence }).toEqual(before);
    const revoked = await next.observe();
    expect(revoked).toMatchObject({ annotation_count: 1, annotated_count: 1 });
    expect(revoked.objects[0].annotations).toBeUndefined();
    expect(revoked.details![0].annotations).toEqual(approved.details![0].annotations);
    expect((await next.candidates()).map((item) => item.id)).toEqual([situation.id]);
    expect((await next.observe(otherSurface)).objects[0].annotations![0].label).toBe(tool.label);
    // A negative correction on a separate surface can be replaced using
    // fresh, still-visible evidence without releasing the Operator claim.
    const mediaSurface = "design.preview";
    const background: Note = { ...tool, kind: "hallucination", meaning: "画面中的装饰图标" };
    const visible = await next.observe(mediaSurface);
    expect(await next.save(visible, background, mediaSurface)).toEqual({
      id: tool.id, status: "verified", revision: 1,
    });
    const filtered = await next.observe(mediaSurface);
    expect(filtered).toMatchObject({ suppressed_count: 1, annotation_count: 0, annotated_count: 0 });
    expect(filtered.details).toEqual([]);
    await expect(next.save(filtered, situation, mediaSurface)).rejects.toHaveProperty("code", "DESKTOP_PERCEPTION_EXPIRED");
    expect(await next.save(filtered, { ...tool, revision: 1 }, mediaSurface)).toEqual({
      id: tool.id, status: "verified", revision: 2,
    });
    const restored = await next.observe(mediaSurface);
    expect(restored).toMatchObject({ suppressed_count: 0, annotation_count: 1, annotated_count: 1 });
    expect(restored.objects[0].annotations![0]).toMatchObject({ kind: "tool", revision: 2 });
    expect(restored.details).toHaveLength(1);
    await next.finish();
  } finally {
    for (const vision of visions) vision.close();
  }
}

async function run(asyncMode: boolean) {
  const root = mkdtempSync(join(tmpdir(), "mao-desktop-operator-"));
  const path = join(root, "state.db");
  const storage = asyncMode
    ? createAsyncStorageProviders({
        root,
        env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", BUSINESS_DB_PATH: path },
      })
    : undefined;
  try {
    const store = storage ? await openAsyncBusinessStore(storage) : new SqliteStore(path, path);
    try {
      await exercise(store, root);
    } finally {
      await store.close();
    }
  } finally {
    if (storage) await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
}

test("Operator desktop experience survives attempts and isolates owners and surfaces on SQLite", () => run(false));
test("Operator desktop experience survives attempts and isolates owners and surfaces on async SQLite", () => run(true));
