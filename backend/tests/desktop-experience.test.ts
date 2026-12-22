import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAsyncBusinessStore } from "../src/async-db";
import { purgeAsyncBusinessRows, purgeBusinessRows } from "../src/business-purge";
import { SqliteStore } from "../src/db";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { DesktopExperienceStore, UiExperienceStore } from "../src/ui-experience";

const note = {
  id: "panel",
  revision: 0,
  kind: "tool" as const,
  semanticKey: "show_panel",
  label: "属性",
  context: "编辑工具栏",
  meaning: "打开属性面板",
  verify: "检查面板标题",
};
const icon = { prototype: new Uint8Array(160).fill(37), iconGroup: "a".repeat(64) };
const evidence = async () => icon;
const approve = async () => true;
const now = () => new Date().toISOString();
type Store = SqliteStore | Awaited<ReturnType<typeof openAsyncBusinessStore>>;

async function exercise(mode: "sync" | "async") {
  const root = mkdtempSync(join(tmpdir(), "mao-desktop-experience-"));
  const path = join(root, "state.db");
  async function open<T>(work: (store: Store) => Promise<T>) {
    const storage =
      mode === "async"
        ? createAsyncStorageProviders({
            root,
            env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", BUSINESS_DB_PATH: path },
          })
        : undefined;
    const store = storage ? await openAsyncBusinessStore(storage) : new SqliteStore(path, path);
    try {
      return await work(store);
    } finally {
      await store.close();
      if (storage) await closeAsyncStorage(storage);
    }
  }
  let granted = true;
  const check = async () => {
    if (!granted) throw new Error("surface access ended");
  };
  const surfaceId = "com.example.design";
  const origin = "https://com.example.design";
  try {
    const owner = await open(async (store) => {
      const system = await store.createBusinessSystem({ name: "Design" });
      const project =
        store instanceof SqliteStore
          ? store.createIntake({ name: "Draft", business_system_id: system.id, skip_default_units: true })
          : await store.createProject({ name: "Draft", businessSystemId: system.id });
      const base = { businessSystemId: system.id, projectId: project.id };
      const unit = await store.createBusinessUnit({
        ...base,
        id: "designer",
        kind: "operator",
        name: "Sketch",
        status: "ready",
        metadata: {},
      });
      const owner = { ...base, unitId: unit.id };
      const scope = { ...owner, surfaceId };
      const desktop = new DesktopExperienceStore(store.db, scope, check, now);
      const browser = new UiExperienceStore(store.db, { ...owner, origin }, check, now);
      // The last asynchronous grant check can coincide with a screen switch.
      let generation = 1;
      let grants = 0;
      const swapping = new DesktopExperienceStore(store.db, scope, async () => {
        if (++grants === 2) generation++;
      }, now);
      await expect(swapping.saveObserved(note, evidence, approve, () => generation === 1))
        .rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
      expect(grants).toBe(2);
      expect(await desktop.candidates()).toEqual([]);
      await expect(desktop.saveObserved(note, evidence, approve, (() => Promise.resolve(true)) as any))
        .rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
      expect(await desktop.candidates()).toEqual([]);
      for (const invalid of ["", " ", origin, "app/device", "x".repeat(129)])
        expect(() => new DesktopExperienceStore(store.db, { ...owner, surfaceId: invalid }, check, now)).toThrow();
      const mixed = { ...scope, origin };
      expect(() => new DesktopExperienceStore(store.db, mixed, check, now)).toThrow();
      for (const invalid of [
        {},
        { prototype: icon.prototype },
        { iconGroup: icon.iconGroup },
        { ...icon, anchor: "b".repeat(64) },
        { ...icon, prototype: new Uint8Array(159) },
        { ...icon, surround: new Uint8Array(143) },
        { ...icon, surround: new Uint8Array(145) },
        { ...icon, iconGroup: "" },
        { ...icon, iconGroup: "not-a-digest" },
      ])
        await expect(desktop.save(note, async () => invalid, approve)).rejects.toThrow();
      const surround = new Uint8Array(144).fill(37);
      const withContext = async () => ({ ...icon, surround });
      const negative = { ...note, kind: "hallucination" };
      for (const invalid of [
        icon,
        { ...icon, surround: new Uint8Array(143) },
        { ...icon, surround, iconGroup: "x".repeat(64) },
        { ...icon, surround, prototype: new Uint8Array(159) },
      ])
        await expect(desktop.save(negative, async () => invalid, approve)).rejects.toThrow();
      await expect(desktop.save(negative, withContext)).rejects.toHaveProperty("code", "UI_EXPERIENCE_INVALID");
      await expect(browser.save(negative, evidence, approve)).rejects.toHaveProperty("code", "UI_EXPERIENCE_INVALID");
      await expect(browser.save(note, withContext, approve)).rejects.toThrow();
      await expect(desktop.save({ ...note, surround }, evidence)).rejects.toThrow();
      await expect(desktop.save(note, async () => ({ ...icon, surround: Array(144) }) as any, approve)).rejects.toThrow();
      await expect(desktop.save({ ...note, status: "verified" }, evidence)).rejects.toThrow();
      await expect(desktop.save({ ...note, prototype: icon.prototype }, evidence)).rejects.toThrow();
      await expect(
        desktop.save(note, evidence, async () => {
          granted = false;
          return true;
        }),
      ).rejects.toThrow("surface access ended");
      await expect(desktop.candidates()).rejects.toThrow("surface access ended");
      expect(await store.db.query("SELECT * FROM ui_experience").all()).toEqual([]);
      granted = true;
      expect(await desktop.save(note, evidence)).toEqual({ id: note.id, revision: 1, status: "candidate" });
      expect(await desktop.candidates()).toEqual([]);
      const review = { ...note, revision: 1 };
      expect(
        await desktop.save(review, withContext, async (binding, entry) => {
          surround.fill(0);
          expect(binding).toEqual(scope);
          expect(Object.isFrozen(binding)).toBe(true);
          expect(entry).toEqual(review);
          return true;
        }),
      ).toEqual({ id: note.id, revision: 2, status: "verified" });
      await expect(desktop.save({ ...note, revision: 2 }, evidence)).rejects.toHaveProperty(
        "code",
        "UI_EXPERIENCE_CONFLICT",
      );
      expect(await browser.candidates()).toEqual([]);
      await browser.save({ ...note, label: "网页属性" }, async () => ({ anchor: "b".repeat(64) }), approve);
      const oldKey = createHash("sha256")
        .update(JSON.stringify([system.id, project.id, unit.id, origin]))
        .digest("hex");
      expect(await store.db.query("SELECT revision FROM ui_experience WHERE scope_digest=?").get(oldKey)).toEqual({
        revision: 1,
      });
      return owner;
    });

    await open(async (store) => {
      const scope = { ...owner, surfaceId };
      const desktop = new DesktopExperienceStore(store.db, scope, check, now);
      const browser = new UiExperienceStore(store.db, { ...owner, origin }, check, now);
      expect(await desktop.candidates()).toEqual([
        {
          ...note,
          status: "verified",
          revision: 2,
          prototype: Array.from(icon.prototype),
          surround: Array(144).fill(37),
          iconGroup: icon.iconGroup,
        },
      ]);
      let reads = 0;
      const expired = new DesktopExperienceStore(
        store.db,
        scope,
        async () => {
          if (++reads > 1) throw new Error("surface access ended");
        },
        now,
      );
      await expect(expired.candidates()).rejects.toThrow("surface access ended");
      for (const other of [
        { surfaceId: "org.other.app" },
        { projectId: "other" },
        { unitId: "other" },
        { businessSystemId: "other" },
      ])
        expect(await new DesktopExperienceStore(store.db, { ...scope, ...other }, check, now).candidates()).toEqual([]);
      const edit = () => desktop.save({ ...note, revision: 2, kind: "situation" }, evidence, approve);
      const edits = await Promise.allSettled([edit(), edit()]);
      expect(edits.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(await desktop.candidates()).toMatchObject([{ kind: "situation", revision: 3 }]);
      await store.db.query("UPDATE business_units SET status='paused' WHERE id=?").run(owner.unitId);
      expect(await desktop.candidates()).toEqual([]);
      await expect(desktop.save({ ...note, revision: 3 }, evidence, approve)).rejects.toHaveProperty(
        "code",
        "UI_EXPERIENCE_CONFLICT",
      );
      await store.db.query("UPDATE business_units SET status='ready' WHERE id=?").run(owner.unitId);
      const revoke = { id: note.id, revision: 3, revoke: true };
      expect(
        await desktop.save(revoke, async () => {
          throw Error("revocation must not capture");
        }),
      ).toEqual({ id: note.id, status: "revoked", revision: 4 });
      expect(await desktop.candidates()).toEqual([]);
      expect(await store.db.query("SELECT payload FROM ui_experience WHERE status='revoked'").all()).toEqual([
        { payload: "{}" },
      ]);
      await expect(desktop.save({ ...note, revision: 4 }, evidence, approve)).rejects.toHaveProperty(
        "code",
        "UI_EXPERIENCE_CONFLICT",
      );
      expect(await browser.candidates()).toMatchObject([{ label: "网页属性", revision: 1 }]);
      const negative = { ...note, id: "background", kind: "hallucination" };
      const sample = async () => ({ ...icon, surround: new Uint8Array(144).fill(29) });
      expect(await desktop.save(negative, sample, async () => false)).toMatchObject({ status: "candidate" });
      expect(await desktop.candidates()).toEqual([]);
      await desktop.save({ ...negative, revision: 1 }, sample, approve);
      expect(await desktop.candidates()).toMatchObject([{ ...negative, revision: 2, surround: Array(144).fill(29) }]);
      expect(await browser.candidates()).toHaveLength(1);
      const cache = {};
      const window = await desktop.matchWindow(cache);
      expect(window.candidates).toHaveLength(1);
      expect((await desktop.matchWindow(cache)).candidates[0]).toBe(window.candidates[0]);
      expect((await window.recheck()).complete).toBe(true);
      const elsewhere = new DesktopExperienceStore(store.db, { ...scope, surfaceId: "different" }, check, now);
      expect((await elsewhere.matchWindow(cache)).candidates).toEqual([]);
      const fresh = await desktop.matchWindow(cache);
      expect(fresh.candidates[0]).not.toBe(window.candidates[0]);
      granted = false;
      await expect(fresh.recheck()).rejects.toThrow("surface access ended");
      await expect(desktop.matchWindow(cache)).rejects.toThrow("surface access ended");
      granted = true;
      // Corrupt legacy evidence must never be used to suppress an object.
      const broken = JSON.stringify({ ...negative, prototype: Array(160).fill(1), iconGroup: icon.iconGroup });
      await store.db.query("UPDATE ui_experience SET payload=? WHERE experience_id=?").run(broken, negative.id);
      expect(await desktop.candidates()).toEqual([]);
      expect((await desktop.matchWindow(cache)).candidates).toEqual([]);
      await desktop.save({ ...note, id: "second" }, evidence, approve);
      expect((await fresh.recheck()).complete).toBe(false);
      const next = await desktop.matchWindow(cache);
      expect(next.candidates.map((c) => c.id)).toEqual(["second"]);
      await desktop.save({ ...note, id: "second", revision: 1, meaning: "new" }, evidence, approve);
      const changed = await next.recheck();
      expect(changed.complete).toBe(false);
      expect(changed.current.get("second")).toBe(2);
      expect((await desktop.matchWindow(cache)).candidates).toMatchObject([{ revision: 2, meaning: "new" }]);
      const corrections = new DesktopExperienceStore(store.db, { ...scope, surfaceId: "v62.panel" }, check, now);
      const record = { source: "mcu.correct", session: "a".repeat(64), application: "b".repeat(64),
        page: "c".repeat(64), window: "d".repeat(64), panel: "a".repeat(64), region: "b".repeat(64),
        operation: "update", frame: 1, before: 0,
        after: 1, verification: "native_and_pixels" } as const;
      const id = "mcu.correct." + "e".repeat(64);
      const proposal = { ...note, id };
      const valid = () => true;
      await expect(corrections.proposeCorrection(proposal, record, evidence, valid)).rejects.toThrow();
      await expect(corrections.proposeCorrection({ ...proposal, status: "verified" }, record, sample, valid)).rejects.toThrow();
      await expect(corrections.proposeCorrection(proposal, { ...record, window: "private" }, sample, valid)).rejects.toThrow();
      await expect(corrections.proposeCorrection(proposal, record, sample, () => false)).rejects.toThrow();
      await expect(corrections.proposeCorrection(proposal, record, sample, valid))
        .resolves.toEqual({ id, revision: 1, status: "candidate" });
      await expect(corrections.reviewCorrection(id, 1, async () => false, valid)).resolves.toHaveProperty("status", "candidate");
      await expect(corrections.save({ ...proposal, revision: 1 }, sample, approve)).rejects.toThrow();
      await expect(elsewhere.reviewCorrection(id, 1, approve, valid)).rejects.toThrow();
      let live = true;
      await expect(corrections.reviewCorrection(id, 1, async () => { live = false; return true; }, () => live)).rejects.toThrow();
      expect(await corrections.candidates()).toEqual([]);
      expect(await corrections.reviewCorrection(id, 1, async (actual, submitted, source) => {
        expect(actual.surfaceId).toBe("v62.panel");
        expect(source).toMatchObject(record);
        expect(Object.isFrozen(source)).toBe(true);
        expect(submitted).toEqual({ ...proposal, revision: 1 });
        return true;
      }, valid)).toEqual({ id, revision: 2, status: "verified" });
      const matched = await corrections.matchWindow({});
      expect(matched.candidates[0]).not.toHaveProperty("correction");
      expect(await corrections.retireCorrection(id, "expired", valid)).toBe(true);
      expect((await matched.recheck()).complete).toBe(false);
      await expect(corrections.proposeCorrection(proposal, record, sample, valid)).rejects.toThrow();
      const nextId = "mcu.correct." + "f".repeat(64);
      await corrections.proposeCorrection({ ...proposal, id: nextId }, { ...record, before: 1, after: 2, replaces: id },
        sample, valid);
      await expect(corrections.reviewCorrection(nextId, 1, async () => {
        expect(await corrections.retireCorrection(nextId, "revoked", valid)).toBe(true);
        return true;
      }, valid)).rejects.toThrow();
      expect(await corrections.candidates()).toEqual([]);
      if (store instanceof SqliteStore)
        store.db.transaction(() => purgeBusinessRows(store.db, owner.businessSystemId)).immediate();
      else await store.db.transaction((tx) => purgeAsyncBusinessRows(tx, owner.businessSystemId));
      expect(await store.db.query("SELECT * FROM ui_experience").all()).toEqual([]);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("sync desktop experience persists approved evidence and isolates surfaces through revocation and purge", () =>
  exercise("sync"));
test("async desktop experience persists approved evidence and isolates surfaces through revocation and purge", () =>
  exercise("async"));
