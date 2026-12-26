// @external-acceptance-file
import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { createUiIconExperience, type UiIconEngine } from "../src/ui-experience-icons";
import { decodeChromeViewport } from "../src/ui-experience-png";
import { SqliteStore } from "../src/db";
import { openAsyncBusinessStore } from "../src/async-db";
import { closeAsyncStorage, createAsyncStorageProviders } from "../src/storage-factory";
import { BrowserMachineRuntime } from "../src/browser-machine";
import { ManagedBrowser } from "../src/managed-browser";
import { operatorMachines } from "../src/operator-machines";
import { AuthoredMachineRuntime, asyncAuthoredMachineState, syncAuthoredMachineState } from "../src/authored-machine";
import { createUnitRunOwner } from "../src/unit-run-owner";
import { purgeAsyncBusinessRows, purgeBusinessRows } from "../src/business-purge";
import { UiExperienceStore, matchVerifiedStructure, type UiExperienceMatcher } from "../src/ui-experience";

const origin = "https://ui.example";
const record = {
  id: "properties",
  revision: 0,
  kind: "tool",
  semanticKey: "open_properties",
  label: "打开属性",
  context: "标准工具栏",
  meaning: "查看当前选择的属性",
  verify: "核对当前对象和面板标题",
};
const approved = async () => true;
type Store = SqliteStore | Awaited<ReturnType<typeof openAsyncBusinessStore>>;

async function setup(store: Store, origin = "https://ui.example", accountId = "profile") {
  const system = await store.createBusinessSystem({ name: "Design" });
  const project =
    store instanceof SqliteStore
      ? store.createIntake({ name: "Draft", business_system_id: system.id, skip_default_units: true })
      : await store.createProject({ name: "Draft", businessSystemId: system.id });
  const base = { businessSystemId: system.id, projectId: project.id };
  const unit = await store.createBusinessUnit({
    ...base,
    id: "draft-user",
    kind: "operator",
    name: "Sketch",
    status: "ready",
    metadata: {},
  });
  const caller = { ...base, unitId: unit.id, unitRunId: "current-attempt", runId: "current-run" };
  const scope = { ...base, unitId: unit.id, origin };
  const sessionId = "approved";
  const db = store.db;
  await db
    .query(
      `INSERT INTO operator_foreman_signals
    (id,run_id,unit_run_id,unit_id,business_system_id,project_id,kind,severity,summary,source,dedupe_key,status,created_at,updated_at)
    VALUES ('ui-signal','old-run','old-attempt',?,?,?,'secret_request','blocking','Login','resource_dispatch','ui-start','resolved',?,?)`,
    )
    .run(unit.id, system.id, project.id, unit.updatedAt, unit.updatedAt);
  await db
    .query(
      `INSERT INTO browser_authorizations(id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
    VALUES (?,'applied',?,'tab',?,0,5,'')`,
    )
    .run(
      sessionId,
      JSON.stringify({
        mode: "web",
        projectId: project.id,
        signalId: "ui-signal",
        accountId,
        name: "DRAFT",
        match: { origin, pathPrefix: "/business", selector: "#receipt" },
      }),
      unit.updatedAt,
    );
  await db
    .query(
      `INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at)
    VALUES (?,'DRAFT','browser_account',?,?)`,
    )
    .run(unit.id, accountId, unit.updatedAt);
  return { system, project, unit, caller, scope, sessionId };
}

function pageFixture() {
  const state = { label: "", selector: "#properties", document: "doc", captures: 0, inputs: 0, hasBox: true };
  const browser: ConstructorParameters<typeof BrowserMachineRuntime>[1] = {
    hasAccount: () => true,
    openTab: async (_, url, id) => ({ id: id!, url: url ?? origin + "/business", title: "Draft" }),
    tabs: async () => [],
    subscribe: () => () => {},
    watchLogin: async () => {},
    incarnation: async (_, id) => id,
    claim: async (_, __, owner) => ({ owner, token: "lease", expiresAt: Date.now() + 60000 }),
    release: () => true,
    observe: async (_, id) => ({ id, url: origin + "/business", title: "Draft", matches: true }),
    visualSource: async () => ({
      check: async () => {},
      capture: async () => {
        state.captures++;
        return new Uint8Array([1, 2, 3]);
      },
      subscribe: async () => {},
      onAccessChange: () => () => {},
    }),
    perform: async (_, __, ___, action, guard) => {
      if (!["snapshot", "navigate", "captcha"].includes(action.type)) state.inputs++;
      await guard?.({ url: origin + "/business", loaderId: state.document });
      return {
        url: origin + "/business",
        title: "Draft",
        viewport: { width: 800, height: 600 },
        elements: [
          {
            selector: state.selector || undefined,
            tag: "button",
            label: state.label,
            ...(action.type === "snapshot" && action.geometry && state.hasBox ? { box: [32, 16, 64, 48] } : {}),
          },
        ],
      };
    },
  };
  return { browser, state };
}

for (const mode of ["sync", "async"] as const) {
  test(mode + " UI experience uses scoped CAS, explicit approval, revocation and business purge", async () => {
    const root = mkdtempSync(join(tmpdir(), "mao-ui-"));
    const storage =
      mode === "async"
        ? createAsyncStorageProviders({
            root,
            env: { FACTORY_ROOT: root, MAO_STORAGE_MODE: "local", MAO_SQLITE_DSN: "sqlite://:memory:" },
          })
        : undefined;
    const store = storage ? await openAsyncBusinessStore(storage) : new SqliteStore(":memory:", ":memory:");
    try {
      const { scope, caller, sessionId, system } = await setup(store);
      const { browser, state } = pageFixture();
      let grant = true;
      const observations = new BrowserMachineRuntime(store.db, browser, undefined, matchVerifiedStructure, {
        approve: approved,
      });
      const invoke = (op: string, args = {}) =>
        observations.operatorSession("browser.session." + op, { sessionId, ...args }, caller, async () => grant);
      const header = (await invoke("observe", { forAnnotation: true })) as any;
      expect(header.annotationVersion).toBeString();
      expect(header.page.elements[0].box).toBeUndefined();
      const payload = { annotationVersion: header.annotationVersion, index: 0, annotation: record };
      expect(await invoke("annotate", payload)).toEqual({ annotation: { id: record.id, revision: 1, status: "verified" } });
      const first = (await invoke("observe")) as any;
      expect(first.page.elements[0].annotations).toEqual([{ ...record, status: "verified", revision: 1 }]);
      expect(((await invoke("observe")) as any).page).toEqual(first.page);
      const read = (params = scope) =>
        new UiExperienceStore(
          store.db,
          params,
          async () => {},
          () => new Date().toISOString(),
        );
      expect(await read({ ...scope, projectId: "other" }).candidates()).toEqual([]);
      expect(await read({ ...scope, unitId: "other" }).candidates()).toEqual([]);
      expect(await read({ ...scope, businessSystemId: "other" }).candidates()).toEqual([]);
      expect(await read({ ...scope, origin: "https://other.example" }).candidates()).toEqual([]);
      const revision = { ...record, revision: 1, label: "更新属性" };
      const edits = await Promise.allSettled([0, 1].map(() => invoke("annotate", { ...payload, annotation: revision })));
      expect(edits.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect((await read().candidates())[0].revision).toBe(2);
      state.label = "changed";
      expect(((await invoke("observe")) as any).page.elements[0].annotations).toBeUndefined();
      await expect(invoke("annotate", { ...payload, annotation: { ...revision, revision: 2 } })).rejects.toHaveProperty(
        "code",
        "UI_EXPERIENCE_INVALID",
      );
      state.label = "";
      state.document = "new-document";
      await expect(invoke("annotate", payload)).rejects.toHaveProperty("code", "UI_EXPERIENCE_INVALID");
      expect(await invoke("annotate", { annotation: { id: record.id, revision: 2, revoke: true } })).toMatchObject({
        annotation: { status: "revoked", revision: 3 },
      });
      expect(await read().candidates()).toEqual([]);
      expect(await store.db.query("SELECT payload FROM ui_experience").get()).toEqual({ payload: "{}" });
      await expect(
        read().save({ ...record, revision: 3 }, async () => ({ anchor: "a".repeat(64) }), approved),
      ).rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
      grant = false;
      await expect(invoke("observe")).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
      await expect(invoke("annotate", payload)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
      expect(state.inputs).toBe(0);
      expect(state.captures).toBe(0);
      if (store instanceof SqliteStore) store.db.transaction(() => purgeBusinessRows(store.db, system.id)).immediate();
      else await store.db.transaction((tx) => purgeAsyncBusinessRows(tx, system.id));
      expect(await store.db.query("SELECT * FROM ui_experience").all()).toEqual([]);
    } finally {
      await store.close();
      if (storage) await closeAsyncStorage(storage);
      rmSync(root, { recursive: true, force: true });
    }
  });
}

async function draftMachine(store: Store, { scope, unit }: Awaited<ReturnType<typeof setup>>) {
  const machine = await store.createBusinessUnit({
    id: "draft-machine",
    businessSystemId: scope.businessSystemId,
    projectId: scope.projectId,
    name: "Draft",
    kind: "machine",
    status: "ready",
    machineRef: "browser://machine/draft-machine",
    metadata: { browserMachine: { accountId: "profile", entryUrl: origin + "/business", access: "system" } },
  });
  await store.db
    .query(
      `INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at)
      VALUES (?,'DRAFT','browser_account','profile',?)`,
    )
    .run(machine.id, unit.updatedAt);
  return machine;
}

async function exerciseClaim(store: Store) {
  const fixture = await setup(store);
  const { unit, caller, sessionId, system } = fixture;
  const machine = await draftMachine(store, fixture);
  const { browser, state } = pageFixture();
  const runtime = new BrowserMachineRuntime(store.db, browser, undefined, matchVerifiedStructure, {
    approve: approved,
  });
  const session =
    (identity: typeof caller) =>
    (op: string, args = {}): Promise<any> =>
      runtime.operatorSession("browser.session." + op, { sessionId, ...args }, identity, approved);
  const ready = session(caller);
  const header = await ready("observe", { forAnnotation: true });
  const context = { ...record, kind: "situation", id: "selection" };
  const proposal = (annotationVersion: string, annotation = record) => ({ annotationVersion, index: 0, annotation });
  const receipt = (id: string, revision: number) => ({ annotation: { id, revision, status: "verified" } });
  expect(await ready("annotate", proposal(header.annotationVersion, context))).toEqual(receipt(context.id, 1));
  const initial = { ...context, revision: 1, status: "verified" };
  expect((await ready("observe")).page.elements[0].annotations).toEqual([initial]);

  const owner = createUnitRunOwner();
  const run =
    store instanceof SqliteStore
      ? store.createBusinessRun(system.id)!
      : await store.createBusinessRun({ businessSystemId: system.id });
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
  expect(await active()).toBe(true);
  const authored = new AuthoredMachineRuntime({
    provider: () => {
      throw Error("unexpected container");
    },
    prepareSources: async () => undefined,
    state: store instanceof SqliteStore ? syncAuthoredMachineState(store.db) : asyncAuthoredMachineState(store.db),
    browser: runtime,
  });
  const invoke = operatorMachines(authored, store, unit, attempt, owner.token, active, () => {})!;
  const call = (op: string, args: Record<string, unknown>): Promise<any> => invoke(op, args, crypto.randomUUID());
  const observe = () => call("browser.session.observe", { sessionId, forAnnotation: true });
  const live = await observe();
  expect(live.page.elements[0].annotations).toEqual([initial]);
  expect(live.annotationVersion).not.toBe(header.annotationVersion);
  expect(await call("browser.session.annotate", { sessionId, ...proposal(live.annotationVersion) })).toEqual(
    receipt(record.id, 1),
  );
  const verified = { ...record, status: "verified", revision: 1 };
  expect((await observe()).page.elements[0].annotations).toContainEqual(verified);

  const args = { machineId: machine.id, requestId: "running-lesson" };
  expect(await call("machine.call", args)).toMatchObject({ status: "needs_agent" });
  const paused = await call("machine.browser.observe", { ...args, forAnnotation: true });
  expect(paused.status).toBe("needs_agent");
  expect(paused.page.elements[0].annotations).toContainEqual(verified);
  const edit = { ...record, revision: 1, label: "检查属性" };
  expect(
    await call("machine.browser.annotate", { ...args, ...proposal(paused.annotationVersion, edit) }),
  ).toMatchObject(receipt(record.id, 2));
  const retained = (await observe()).page.elements[0].annotations;
  expect(retained).toHaveLength(2);
  expect(retained).toContainEqual(initial);
  expect(retained).toContainEqual({ ...edit, status: "verified", revision: 2 });

  const identity = { ...caller, runId: run.id, unitRunId: attempt.id };
  const revoke = { annotation: { id: record.id, revision: 2, revoke: true } };
  // Even if the outer tab grant stays valid, the SQL fence must still protect
  // every read and write. Each probe gets a fresh version for its own caller.
  async function denied(request: typeof identity) {
    const probe = session(request);
    const view = await probe("observe", { forAnnotation: true });
    expect(view.page.elements[0].annotations).toBeUndefined();
    expect(view.annotationVersion).toBeString();
    for (const input of [
      proposal(view.annotationVersion, { ...record, id: "unbound" }),
      proposal(view.annotationVersion, { ...record, revision: 2 }),
      revoke,
    ])
      await expect(probe("annotate", input)).rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
  }
  await denied({ ...identity, runId: crypto.randomUUID() });
  await denied({ ...identity, unitRunId: crypto.randomUUID() });
  expect((await observe()).page.elements[0].annotations).toEqual(retained);
  expect((await store.pauseBusinessRun(run.id))?.status).toBe("paused");
  expect(await active()).toBe(false);
  await expect(observe()).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");
  await expect(call("browser.session.annotate", { sessionId, ...revoke })).rejects.toHaveProperty(
    "code",
    "AUTHORED_MACHINE_CALL_ENDED",
  );
  await expect(call("machine.browser.observe", args)).rejects.toHaveProperty("code", "AUTHORED_MACHINE_CALL_ENDED");
  await denied(identity);
  expect(state.captures).toBe(0);
  expect(state.inputs).toBe(0);
}

async function runClaim(asyncMode: boolean) {
  const root = mkdtempSync(join(tmpdir(), "mao-browser-claim-"));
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
      await exerciseClaim(store);
    } finally {
      await store.close();
    }
  } finally {
    if (storage) await closeAsyncStorage(storage);
    rmSync(root, { recursive: true, force: true });
  }
}

test("Browser experience follows the exact running Operator and stops on pause on SQLite", () => runClaim(false));
test("Browser experience follows the exact running Operator and stops on pause on async SQLite", () => runClaim(true));

test("Operator session and paused Machine share authorized observations but not write authority from tool arguments", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const fixture = await setup(store);
    const { unit, sessionId, caller } = fixture;
    const machine = await draftMachine(store, fixture);
    const { browser, state } = pageFixture();
    let approve = false;
    const runtime = new BrowserMachineRuntime(store.db, browser, undefined, matchVerifiedStructure, {
      approve: async () => approve,
    });
    const authored = new AuthoredMachineRuntime({
      provider: () => {
        throw Error("unexpected container");
      },
      prepareSources: async () => undefined,
      state: syncAuthoredMachineState(store.db),
      browser: runtime,
    });
    const call = operatorMachines(
      authored,
      store,
      unit,
      {
        id: caller.unitRunId,
        runId: caller.runId,
        unitId: unit.id,
        attempt: 1,
        status: "running",
        inputs: [],
        outputs: [],
        createdAt: unit.createdAt,
        updatedAt: unit.updatedAt,
      },
      "owner",
      () => true,
      () => {},
    )!;
    const args = { machineId: machine.id, requestId: "test" };
    expect(await call("machine.call", args, "start")).toMatchObject({ status: "needs_agent" });
    const receipt = (await call("machine.browser.observe", { ...args, forAnnotation: true }, "observe")) as any;
    const input = { ...args, annotationVersion: receipt.annotationVersion, index: 0 };
    for (const forbidden of [
      { status: "verified" },
      { prototype: [1, 2] },
      { label: "password=private" },
      { selector: "#other" },
    ]) {
      await expect(
        call("machine.browser.annotate", { ...input, annotation: { ...record, ...forbidden } }, "denied"),
      ).rejects.toHaveProperty("code", "UI_EXPERIENCE_INVALID");
    }
    expect(state.captures).toBe(0);
    expect(await call("machine.browser.annotate", { ...input, annotation: record }, "write")).toMatchObject({
      annotation: { status: "candidate" },
    });
    expect(
      ((await call("browser.session.observe", { sessionId }, "waiting")) as any).page.elements[0].annotations,
    ).toBeUndefined();
    approve = true;
    expect(
      await call("machine.browser.annotate", { ...input, annotation: { ...record, revision: 1 } }, "correct"),
    ).toMatchObject({ annotation: { revision: 2, status: "verified" } });
    const page = ((await call("browser.session.observe", { sessionId }, "matched")) as any).page;
    expect(page.elements[0].annotations[0].revision).toBe(2);
    expect(JSON.stringify(page)).not.toContain("prototype");
    expect(((await call("machine.browser.observe", args, "again")) as any).page).toEqual(page);
    approve = false;
    await expect(
      call("machine.browser.annotate", { ...input, annotation: { ...record, revision: 2 } }, "downgrade"),
    ).rejects.toHaveProperty("code", "UI_EXPERIENCE_CONFLICT");
    expect(((await call("machine.browser.observe", args, "retained")) as any).page).toEqual(page);
    expect(state.captures).toBe(0);
    expect(state.inputs).toBe(0);
    store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=?").run(unit.updatedAt, machine.id);
    await expect(call("machine.browser.annotate", { ...input, annotation: record }, "lost")).rejects.toHaveProperty(
      "code",
      "BROWSER_MACHINE_ACCESS_ENDED",
    );
    await expect(call("machine.browser.observe", args, "lost")).rejects.toHaveProperty(
      "code",
      "BROWSER_MACHINE_ACCESS_ENDED",
    );
  } finally {
    store.close();
  }
});

test("read checks revision again after model inference and rejects a different document", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const { caller, scope, sessionId } = await setup(store);
    const { browser, state } = pageFixture();
    let move = false;
    const library = new UiExperienceStore(
      store.db,
      scope,
      async () => {},
      () => new Date().toISOString(),
    );
    const matcher: UiExperienceMatcher = async ({ candidates }) => {
      if (move) state.document = "switched";
      else await library.save({ id: candidates[0].id, revision: 1, revoke: true }, async () => ({}));
      return [{ index: 0, id: candidates[0].id, revision: 1 }];
    };
    const runtime = new BrowserMachineRuntime(store.db, browser, undefined, matcher);
    const observe = () => runtime.operatorSession("browser.session.observe", { sessionId }, caller, async () => true);
    await library.save(record, async () => ({ anchor: "a".repeat(64) }), approved);
    expect(((await observe()) as any).page.elements[0].annotations).toBeUndefined();
    await library.save({ ...record, id: "second" }, async () => ({ anchor: "a".repeat(64) }), approved);
    move = true;
    await expect(observe()).rejects.toHaveProperty("code", "UI_EXPERIENCE_PAGE_CHANGED");
    await expect(
      library.save({ ...record, id: "malformed" }, async () => ({ prototype: new Uint8Array(159) }), approved),
    ).rejects.toHaveProperty("code", "UI_EXPERIENCE_INVALID");
  } finally {
    store.close();
  }
});

test("missing geometry never triggers extraction and lost authorization prevents publication", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const { caller, sessionId } = await setup(store);
    const { browser, state } = pageFixture();
    state.hasBox = false;
    state.selector = "";
    let active = true;
    const runtime = new BrowserMachineRuntime(store.db, browser, undefined, matchVerifiedStructure, {
      sampleIcons: async () => {
        throw Error("no box available");
      },
      approve: async () => {
        active = false;
        return true;
      },
    });
    const call = (op: string, args = {}) =>
      runtime.operatorSession("browser.session." + op, { sessionId, ...args }, caller, async () => active);
    const write = async () => {
      const basis = (await call("observe", { forAnnotation: true })) as any;
      return call("annotate", { annotation: record, annotationVersion: basis.annotationVersion, index: 0 });
    };
    await expect(write()).rejects.toHaveProperty("code", "UI_EXPERIENCE_NO_EVIDENCE");
    state.selector = "#unique";
    await expect(write()).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    expect(state.captures).toBe(0);
    expect(store.db.query("SELECT * FROM ui_experience").all()).toEqual([]);
  } finally {
    store.close();
  }
});

test("conflicting verified tool meanings stay hidden without suppressing independent situation hints", async () => {
  const store = new SqliteStore(":memory:", ":memory:");
  try {
    const { caller, sessionId } = await setup(store);
    const { browser } = pageFixture();
    const runtime = new BrowserMachineRuntime(store.db, browser, undefined, matchVerifiedStructure, { approve: approved });
    const call = (op: string, args = {}) =>
      runtime.operatorSession("browser.session." + op, { sessionId, ...args }, caller, async () => true);
    const { annotationVersion } = (await call("observe", { forAnnotation: true })) as any;
    for (const annotation of [
      record,
      { ...record, id: "rival", meaning: "另一种解释" },
      { ...record, id: "mode", kind: "situation" },
    ]) {
      await call("annotate", { annotationVersion, index: 0, annotation });
    }
    const result = (await call("observe")) as any;
    expect(result.page.elements[0].annotations.map((item: { id: string }) => item.id)).toEqual(["mode"]);
  } finally {
    store.close();
  }
});

test("Chrome PNG decoding verifies checksums, row filters and complete RGB or RGBA data", () => {
  // Three pixels per row. Five rows use PNG filters 0 through 4.
  for (const [channels, encoded] of [
    [
      3,
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAFCAIAAAAPE8H1AAAAKUlEQVR4nGNgF1HUs/YITcpnrOmcpg4GTKUwwPzuS7UfGLCUlpaqgwEAb4YPOmDn0boAAAAASUVORK5CYII=",
    ],
    [
      4,
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAAFCAYAAACAcVaiAAAAMklEQVR4nGNgF1HUs/YITcqv6ZzGuHjD3lMmUMA0Bwkw7zl08nxGRsYLEGCZAwEmIAAAZWUdoUQo3sgAAAAASUVORK5CYII=",
    ],
  ] as const) {
    const png = Buffer.from(encoded, "base64");
    const pixels = decodeChromeViewport(png);
    expect(pixels.channels).toBe(channels);
    expect([...pixels.bytes]).toEqual(Array.from({ length: 15 * channels }, (_, i) => (i * 13 + 7) % 256));
    expect(() => decodeChromeViewport(png.subarray(0, png.length - 1))).toThrow();
    png[45] ^= 4;
    expect(() => decodeChromeViewport(png)).toThrow();
  }
});

test("Chrome Up rows preserve first-row bytes, modulo overflow and split IDAT boundaries", () => {
  const word = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0);
    return b;
  };
  function chunk(name: string, payload: Buffer) {
    const b = Buffer.concat([Buffer.from(name), payload]);
    return Buffer.concat([word(payload.length), b, word(crc32(b))]);
  }
  for (const channels of [3, 4]) {
    for (const width of [1, 2, 3, 7, 241]) {
      const stride = width * channels, height = 9;
      const raw = Buffer.alloc((stride + 1) * height);
      const expected = Buffer.alloc(stride * height);
      for (let y = 0; y < height; y++) {
        raw[y * (stride + 1)] = 2;
        for (let x = 0; x < stride; x++) {
          const i = y * stride + x;
          expected[i] = (i * 173 + 255) & 255;
          raw[i + y + 1] = (expected[i] - (y ? expected[i - stride] : 0)) & 255;
        }
      }
      const data = deflateSync(raw);
      for (const blocks of [[data], [data.subarray(0, 1), data.subarray(1)]]) {
        const png = Buffer.concat([
          Buffer.from("89504e470d0a1a0a", "hex"),
          chunk("IHDR", Buffer.concat([word(width), word(height), Buffer.from([8, channels === 3 ? 2 : 6, 0, 0, 0])])),
          ...blocks.map(block => chunk("IDAT", block)),
          chunk("IEND", Buffer.alloc(0)),
        ]);
        expect(expected.equals(decodeChromeViewport(png).bytes)).toBe(true);
      }
    }
  }
});

const chrome = process.env.MAO_TEST_UI_CHROME;
async function removeBrowserFixture(root: string) {
  const parent = realpathSync(process.env.MAO_TEST_UI_TEMP ?? tmpdir());
  const deadline = Date.now() + 10000;
  while (existsSync(root)) {
    const actual = realpathSync(root);
    if (
      dirname(actual) !== parent ||
      basename(actual) !== basename(root) ||
      !/^mao-ui-(chrome|native|rust)-[A-Za-z0-9]{6}$/.test(basename(root))
    )
      throw Error("Unexpected fixture directory");
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (Date.now() >= deadline || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes((error as { code: string }).code))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
if (chrome)
  test(
    "authorized Chrome uses one real page for private geometry and PNG, retaining only approved metadata across reopen",
    { timeout: 30000 },
    async () => {
      const root = mkdtempSync(join(process.env.MAO_TEST_UI_TEMP ?? tmpdir(), "mao-ui-chrome-"));
      const site = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () =>
          new Response(
            "<!doctype html><style>button{position:absolute;left:80px;top:60px;width:50px;height:40px;background:blue}</style>" +
              '<button id="properties"></button><span id="receipt">Ready</span>',
            { headers: { "content-type": "text/html" } },
          ),
      });
      const browser = new ManagedBrowser({ root: join(root, "browser"), executable: chrome, allowLoopback: true });
      const dbPath = join(root, "state.sqlite");
      let store = new SqliteStore(dbPath, ":memory:");
      try {
        browser.setEnabled(true);
        const until = Date.now() + 16000;
        while (browser.status().state === "starting" && Date.now() < until)
          await new Promise((resolve) => setTimeout(resolve, 50));
        expect(browser.status().state).toBe("ready");
        const account = browser.createAccount({ name: "Local experience" }).id;
        const { caller, sessionId } = await setup(store, site.url.origin, account);
        await browser.openTab(account, site.url.origin + "/business", "tab");
        const lease = await browser.claim(account, "tab", { kind: "agent", id: "ready", origins: [site.url.origin] });
        try {
          await browser.perform(account, "tab", lease.token, { type: "waitFor", selector: "#properties" });
        } finally {
          browser.release(account, "tab", lease.token);
        }
        let captures = 0;
        const match: UiExperienceMatcher = async (input) => {
          expect(input.page.elements![0].box).toEqual([80, 60, 130, 100]);
          const png = await input.capture!();
          expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
          captures++;
          return matchVerifiedStructure(input);
        };
        const call = (op: string, args = {}) =>
          new BrowserMachineRuntime(store.db, browser, undefined, match, { approve: approved }).operatorSession(
            "browser.session." + op,
            { sessionId, ...args },
            caller,
            async () => true,
          );
        const baseline = (await call("observe", { forAnnotation: true })) as any;
        expect(baseline.page.elements[0].box).toBeUndefined();
        expect(captures).toBe(0);
        await call("annotate", { index: 0, annotationVersion: baseline.annotationVersion, annotation: record });
        store.close();
        store = new SqliteStore(dbPath, ":memory:");
        const result = (await call("observe")) as any;
        expect(result.page.elements[0].annotations[0].label).toBe(record.label);
        expect(captures).toBe(1);
        expect(result.page.elements[0].box).toBeUndefined();
        await call("annotate", { annotation: { id: record.id, revision: 1, revoke: true } });
        expect(((await call("observe")) as any).page).toEqual(baseline.page);
        expect(captures).toBe(1);
      } finally {
        await browser.close();
        site.stop(true);
        store.close();
        await removeBrowserFixture(root);
      }
    },
  );

const library = process.env.MAO_TEST_UI_LIBRARY;
const nativeHost = process.env.MAO_TEST_UI_NATIVE_HOST;
const isolated = process.env.MAO_TEST_RUST_COPY;
if (chrome && library && nativeHost && !isolated)
  test(
    "Rust matches an authorized icon in real Chrome after a move and abstains on conflict or changed pixels",
    { timeout: 60000 },
    async () => {
      // Bun can retain a loaded DLL mapping until process exit on Windows.
      // The parent owns the copy and removes it after the isolated worker exits.
      const root = mkdtempSync(join(process.env.MAO_TEST_UI_TEMP ?? tmpdir(), "mao-ui-rust-"));
      const copy = join(root, basename(library));
      try {
        copyFileSync(library, copy);
        const result = Bun.spawnSync(
          [
            process.execPath,
            "--no-env-file",
            "test",
            join(import.meta.dir, "ui-experience.test.ts"),
            "-t",
            "isolated visual prototype checks",
          ],
          {
            env: { ...process.env, MAO_TEST_RUST_COPY: copy },
            timeout: 52000,
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const output = new TextDecoder().decode(result.stderr);
        if (result.exitCode !== 0 || !output.includes("1 pass")) throw Error(output);
        expect(result.exitCode).toBe(0);
      } finally {
        await removeBrowserFixture(root);
      }
    },
  );
if (chrome && library && nativeHost && isolated)
  test("isolated visual prototype checks", { timeout: 45000 }, async () => {
    if (!isAbsolute(nativeHost)) throw Error("MAO_TEST_UI_NATIVE_HOST must be an absolute path");
    const { openNativeIconEngine } = await import(pathToFileURL(nativeHost).href);
    const engine: UiIconEngine & { close(): void } = openNativeIconEngine(isolated);
    const root = mkdtempSync(join(process.env.MAO_TEST_UI_TEMP ?? tmpdir(), "mao-ui-native-"));
    let context = "toolbar",
      allow = true,
      decoded = 0;
    const rust = createUiIconExperience({
      engine,
      approve: approved,
      iconContext: async ({ page, index, scope }) => {
        if (!allow || page.elements?.[index].tag !== "button" || new URL(page.url).origin !== scope.origin) return;
        return context;
      },
      decode: (png) => {
        const pixels = decodeChromeViewport(png);
        decoded++;
        return pixels;
      },
    });
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        const mode = new URL(req.url).searchParams.get("mode") ?? "base";
        const shape =
          mode === "other"
            ? "width:7px;height:30px;left:16px;top:5px;background:#bd2000"
            : mode === "blank"
              ? "display:none"
              : "width:23px;height:23px;left:8px;top:8px;border:5px solid #0050ab;border-radius:50%";
        const name = mode === "base" ? "old" : "new";
        const html =
          "<!doctype html><style>button{position:absolute;top:40px;left:" +
          (name === "old" ? 50 : 230) +
          "px;width:40px;height:40px;border:0;padding:0;background:white}button::after{box-sizing:border-box;content:'';position:absolute;" +
          shape +
          "}</style><button id='" +
          name +
          "'></button><p id='receipt'>Ready</p><span id='mode-" +
          mode +
          "'>test</span>";
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      },
    });
    const browser = new ManagedBrowser({ root: join(root, "browser"), executable: chrome, allowLoopback: true });
    const db = join(root, "lab.sqlite");
    let store = new SqliteStore(db, ":memory:");
    try {
      browser.setEnabled(true);
      const until = Date.now() + 16000;
      while (browser.status().state === "starting" && Date.now() < until)
        await new Promise((resolve) => setTimeout(resolve, 50));
      expect(browser.status().state).toBe("ready");
      const account = browser.createAccount({ name: "Local Rust experience" }).id;
      const { caller, sessionId } = await setup(store, site.url.origin, account);
      await browser.openTab(account, site.url.origin + "/business", "tab");
      async function navigate(mode: string) {
        const lease = await browser.claim(account, "tab", { kind: "agent", id: "ready", origins: [site.url.origin] });
        try {
          if (mode !== "base")
            await browser.perform(account, "tab", lease.token, {
              type: "navigate",
              url: site.url.origin + "/business?mode=" + mode,
            });
          await browser.perform(account, "tab", lease.token, { type: "waitFor", selector: "#mode-" + mode });
        } finally {
          browser.release(account, "tab", lease.token);
        }
      }
      await navigate("base");
      const call = (op: string, args = {}) =>
        new BrowserMachineRuntime(store.db, browser, undefined, rust.matcher, rust).operatorSession(
          "browser.session." + op,
          { sessionId, ...args },
          caller,
          async () => true,
        ) as Promise<any>;
      const basis = async () => (await call("observe", { forAnnotation: true })).annotationVersion;
      const first = await basis();
      expect(decoded).toBe(1);
      const changeShape = async (clear: boolean) => {
        const lease = await browser.claim(account, "tab", { kind: "agent", id: "shape", origins: [site.url.origin] });
        try {
          await browser.perform(account, "tab", lease.token, {
            type: "script",
            context: "isolated",
            expression: clear
              ? "document.querySelector('#change').remove()"
              : "(() => { const s=document.createElement('style');s.id='change';s.textContent='button::after { border-radius:0 !important; border-color:red !important }';document.head.append(s); })()",
          });
        } finally {
          browser.release(account, "tab", lease.token);
        }
      };
      await changeShape(false);
      await expect(call("annotate", { annotationVersion: first, index: 0, annotation: record })).rejects.toHaveProperty(
        "code",
        "UI_EXPERIENCE_INVALID",
      );
      expect(store.db.query("SELECT * FROM ui_experience").all()).toEqual([]);
      await changeShape(true);
      expect((await call("annotate", { annotationVersion: first, index: 0, annotation: record })).annotation.status).toBe(
        "verified",
      );
      const raw = JSON.parse(store.db.query("SELECT payload FROM ui_experience").get().payload);
      expect(raw.prototype).toHaveLength(160);
      expect(raw.prototype[0]).toBe(1);
      expect(raw.iconGroup).toHaveLength(64);
      store.close();
      store = new SqliteStore(db, ":memory:");
      await navigate("moved");
      const moved = await call("observe");
      expect(moved.page.elements[0].selector).toBe("#new");
      expect(moved.page.elements[0].annotations?.[0]?.label).toBe(record.label);
      expect(JSON.stringify(moved)).not.toMatch(/prototype|iconGroup|anchor/);
      const count = decoded;
      context = "canvas";
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      allow = false;
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      expect(decoded).toBe(count);
      context = "toolbar";
      allow = true;
      const rival = { ...record, id: "rival", semanticKey: "different", meaning: "打开文件" };
      await call("annotate", { annotationVersion: await basis(), index: 0, annotation: rival });
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      await call("annotate", { annotation: { id: rival.id, revision: 1, revoke: true } });
      expect((await call("observe")).page.elements[0].annotations?.[0]?.id).toBe(record.id);
      await navigate("other");
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      await navigate("blank");
      await expect(
        call("annotate", { annotationVersion: await basis(), index: 0, annotation: { ...record, id: "empty" } }),
      ).rejects.toHaveProperty("code", "UI_EXPERIENCE_NO_EVIDENCE");
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      await call("annotate", { annotation: { id: record.id, revision: 1, revoke: true } });
      const after = decoded;
      await navigate("restored");
      expect((await call("observe")).page.elements[0].annotations).toBeUndefined();
      expect(decoded).toBe(after);
      expect(store.db.query("SELECT payload FROM ui_experience WHERE status='revoked'").all()).toEqual([
        { payload: "{}" },
        { payload: "{}" },
      ]);
    } finally {
      await browser.close();
      site.stop(true);
      store.close();
      engine.close();
      await removeBrowserFixture(root);
    }
  });

// A 100x75 CSS viewport captured at 2x. The single gray rectangle occupies
// [64,32,128,96] in PNG pixels and the original pageFixture box in CSS pixels.
const perceptionPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAMgAAACWCAIAAAAUvlBOAAAA6klEQVR4nO3SAQ0AMAgDMJxjHRMj4U+roQUAAAAAAAAAAAAAAAAAAAAAAADk9OPEEkssscRCLMQSSyyxEAuxxBJLLMRCLLHEEguxEEusT4mFWGKJJRZiIZZYYomFWIglllhiIRZiiSWWWGKJhVjHYiEWYokllliIhVhiiSUWYiGWWGKJhViIJZZYYiEW68RCLLHEEksssRBLLLHEEkssxBJLLLHEEguxxBJLLLHEQiyxNoglllhiiSUWYoklllhiiYVYYoklllhiAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEDSANUJ0VrZrxEZAAAAAElFTkSuQmCC",
  "base64",
);

function perceptionHost(access: {
  observe: boolean;
  pixels: boolean;
}): import("../src/browser-perception").BrowserPerceptionHost {
  return {
    authorize: async (_, mode) => access[mode],
    open() {
      // Every workspace starts at frame 1. A valid frame number on its own
      // must never authorize a read from a different workspace.
      const frames = new Map<number, number[]>();
      return {
        observe({ rgb, width, height, elements }) {
          expect([width, height, rgb.byteLength]).toEqual([200, 150, 90000]);
          expect(rgb[3 * (200 * 32 + 64)]).toBe(127);
          expect(elements[0].box).toEqual([64, 32, 128, 96]);
          const frame = frames.size + 1;
          frames.set(frame, [64, 32, 128, 96]);
          return frame;
        },
        inspect(frame, source, details) {
          const box = frames.get(frame);
          if (!box) throw Error("missing frame");
          const visual = { ref: "r1", box, score: 0.9 };
          return {
            frame,
            width: 200,
            height: 150,
            epoch: 1,
            quality: "exact",
            keyframes: [],
            objects:
              source === "vision"
                ? [{ ...visual, source, peer: "b1_0", agreement: "spatial" }]
                : [{ ref: "b1_0", box, source, role: "button", index: 0, agreement: "spatial", visual }],
            ...(details && { details: [{ ref: "g1_1", box, score: 0.8 }] }),
          };
        },
        read(frame, [x, y, r, b]) {
          if (!frames.has(frame)) throw Error("missing frame");
          return new Uint8Array((r - x) * (b - y) * 3).fill(127);
        },
        close() {
          frames.clear();
        },
      };
    },
  };
}

async function perceptionFixture(store: SqliteStore, root: string) {
  const { AttemptBrowserVision } = await import("../src/browser-vision");
  const { scope, unit, sessionId, caller } = await setup(store);
  const { browser, state } = pageFixture();
  const vision = new AttemptBrowserVision(join(root, "first"));
  const other = new AttemptBrowserVision(join(root, "second"));
  const perform = browser.perform;
  const access = { observe: true, pixels: true, onCapture: () => {}, scrollY: 0, incarnation: "first", sampleTwice: false };
  browser.incarnation = async (_, tab) => tab + ":" + access.incarnation;
  browser.perform = async (...args) => ({
    ...(await perform(...args)),
    viewport: { width: 100, height: 75 },
    ...(args[3].type === "snapshot" && args[3].layout && { layout: [0, access.scrollY, 2, 1] }),
  });
  browser.visualSource = async (_, __, ___, allowed) => ({
    check: async () => {
      if (!(await allowed())) throw Error("access lost");
    },
    capture: async () => {
      state.captures++;
      access.onCapture();
      return perceptionPng;
    },
    onAccessChange: () => () => {},
    subscribe: async () => {},
  });
  const machine = store.createBusinessUnit({
    id: "perception-machine",
    businessSystemId: scope.businessSystemId,
    projectId: scope.projectId,
    name: "Draft",
    kind: "machine",
    status: "ready",
    machineRef: "browser://machine/perception-machine",
    metadata: { browserMachine: { accountId: "profile", entryUrl: origin + "/business", access: "system" } },
  });
  store.db
    .query(
      "INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,updated_at) VALUES (?,'DRAFT','browser_account','profile',?)",
    )
    .run(machine.id, unit.updatedAt);
  const runtime = new BrowserMachineRuntime(
    store.db,
    browser,
    undefined,
    async (input) => {
      if (access.sampleTwice) {
        await input.capture!();
        await input.capture!();
      }
      return matchVerifiedStructure(input);
    },
    { approve: approved },
    perceptionHost(access),
  );
  const authored = new AuthoredMachineRuntime({
    provider: () => {
      throw Error("unexpected container");
    },
    prepareSources: async () => undefined,
    state: syncAuthoredMachineState(store.db),
    browser: runtime,
  });
  const call = operatorMachines(
    authored,
    store,
    unit,
    {
      id: caller.unitRunId,
      runId: caller.runId,
      unitId: unit.id,
      attempt: 1,
      status: "running",
      inputs: [],
      outputs: [],
      createdAt: unit.createdAt,
      updatedAt: unit.updatedAt,
    },
    "owner",
    () => true,
    () => {},
  )!;
  let seq = 0;
  const invoke = (op: string, args: Record<string, unknown>, attempt = vision): Promise<any> =>
    call(op, args, "perception-" + ++seq, attempt);
  const observe = (args = {}, attempt = vision) => invoke("browser.session.observe", { sessionId, ...args }, attempt);
  const revoke = (id: string) =>
    store.db.query("UPDATE business_resource_grants SET revoked_at=? WHERE unit_id=?").run(unit.updatedAt, id);
  const plain = new BrowserMachineRuntime(store.db, browser);
  return {
    state,
    access,
    observe,
    invoke,
    vision,
    other,
    unit,
    machine,
    sessionId,
    revoke,
    db: store.db,
    load: (path: string) => Bun.file(join(root, "first", path)).arrayBuffer(),
    withoutMatcher: () =>
      new BrowserMachineRuntime(
        store.db,
        browser,
        undefined,
        undefined,
        undefined,
        perceptionHost(access),
      ).operatorSession("browser.session.observe", { sessionId }, caller, approved, other),
    baseline: () => plain.operatorSession("browser.session.observe", { sessionId }, caller, approved, vision),
  };
}

async function withPerception(run: (fixture: Awaited<ReturnType<typeof perceptionFixture>>) => Promise<void>) {
  const store = new SqliteStore(":memory:", ":memory:");
  const root = mkdtempSync(join(tmpdir(), "mao-ui-perception-"));
  try {
    const fixture = await perceptionFixture(store, root);
    try {
      await run(fixture);
      expect(fixture.state.inputs).toBe(0);
    } finally {
      fixture.vision.close();
      fixture.other.close();
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function replay({ viewId, frame }: { viewId: string; frame: number }) {
  return { perception: { source: "vision", viewId, frame, details: true } };
}

test("browser observation preserves the original page and attaches verified experience only to authorized perception", () =>
  withPerception(async ({ observe, invoke, sessionId, state, access, baseline, withoutMatcher }) => {
    const original = await baseline();
    expect(await observe({ perception: { source: "browser" } })).toEqual(original);
    access.observe = false;
    expect(await observe()).toEqual(original);
    expect(state.captures).toBe(0);
    access.observe = true;
    expect(await withoutMatcher()).toMatchObject({ ...original, perception: { source: "fused" } });
    const basis = await observe({ forAnnotation: true });
    expect(basis.page.elements[0].box).toBeUndefined();
    expect(
      await invoke("browser.session.annotate", {
        sessionId,
        annotation: record,
        annotationVersion: basis.annotationVersion,
        index: 0,
      }),
    ).toMatchObject({ annotation: { id: record.id, status: "verified" } });
    const before = state.captures;
    const pageOnly = await observe({ perception: { source: "browser" } });
    expect(state.captures).toBe(before);
    const result = await observe();
    expect(state.captures).toBe(before + 1);
    expect(result.page).toEqual(pageOnly.page);
    const annotations = [{ ...record, revision: 1, status: "verified" }];
    expect(result.page.elements[0].annotations).toEqual(annotations);
    expect(result.perception.source).toBe("fused");
    expect(result.perception.viewId).toBeString();
    expect(result.perception.objects[0]).toMatchObject({ index: 0, can_act: false, annotations });
    const again = await observe(replay(result.perception));
    expect(again.perception).toMatchObject({
      source: "vision",
      viewId: result.perception.viewId,
      frame: result.perception.frame,
    });
    expect(state.captures).toBe(before + 1);
    access.sampleTwice = true;
    const sampled = await observe();
    expect(sampled.perception.objects[0].annotations).toEqual(annotations);
    expect(state.captures).toBe(before + 3);
  }));

test("perception history cannot cross an authorization, attempt, tab incarnation or document", () =>
  withPerception(async ({ db, observe, sessionId, other, state, access, revoke, unit }) => {
    const first = await observe();
    const old = replay(first.perception);
    // Same account, origin, caller, grant and tab. Only the authorization ID differs.
    db.query(
      `INSERT INTO browser_authorizations(id,status,config,tab_id,expires,next_poll,poll_seconds,detail)
      SELECT 'other-ticket',status,config,tab_id,expires,next_poll,poll_seconds,detail FROM browser_authorizations WHERE id=?`,
    ).run(sessionId);
    const expired = (result: Promise<unknown>) =>
      expect(result).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    await expired(observe({ ...old, sessionId: "other-ticket" }));
    await expired(observe(old, other));
    state.document = "other-document";
    await expired(observe(old));
    const current = replay((await observe()).perception);
    access.incarnation = "replaced";
    await expired(observe(current));
    const restored = replay((await observe()).perception);
    const captures = state.captures;
    revoke(unit.id);
    await expect(observe(restored)).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    expect(state.captures).toBe(captures);
    db.query("UPDATE business_resource_grants SET revoked_at=NULL WHERE unit_id=?").run(unit.id);
    await expired(observe(restored));
    const rebound = replay((await observe()).perception);
    db.query("UPDATE business_resource_grants SET updated_at=? WHERE unit_id=?").run("2026-01-01T00:00:00Z", unit.id);
    await expired(observe(rebound));
  }));

test("paused Machine observations isolate each call and reject retained pixels after account revocation", () =>
  withPerception(async ({ invoke, observe, machine, revoke, state, db }) => {
    const session = await observe();
    const args = { machineId: machine.id, requestId: "one" };
    const second = { ...args, requestId: "two" };
    for (const request of [args, second])
      expect(await invoke("machine.call", request)).toMatchObject({ status: "needs_agent" });
    const read = (params = {}) => invoke("machine.browser.observe", { ...args, ...params });
    const paused = await read();
    expect(paused).toMatchObject({ status: "needs_agent", page: session.page, perception: { source: "fused" } });
    expect(paused.perception.viewId).not.toBe(session.perception.viewId);
    const current = replay(paused.perception);
    await expect(read(replay(session.perception))).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    await expect(read({ ...second, ...current })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    expect((await read(current)).perception.frame).toBe(paused.perception.frame);
    const captures = state.captures;
    revoke(machine.id);
    await expect(read(current)).rejects.toHaveProperty("code", "BROWSER_MACHINE_ACCESS_ENDED");
    expect(state.captures).toBe(captures);
    db.query("UPDATE business_resource_grants SET revoked_at=NULL WHERE unit_id=?").run(machine.id);
    await expect(read(current)).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
    const rebound = replay((await read()).perception);
    db.query("UPDATE business_resource_grants SET updated_at=? WHERE unit_id=?").run("2026-01-01T00:00:00Z", machine.id);
    await expect(read(rebound)).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_EXPIRED");
  }));

test("perception frame reads require current visual and independent pixel grants", () =>
  withPerception(async ({ observe, state, access, load }) => {
    const { perception } = await observe();
    const old = replay(perception);
    const captures = state.captures;
    for (const incomplete of [{ viewId: perception.viewId }, { frame: perception.frame }]) {
      await expect(observe({ perception: incomplete })).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_INVALID");
    }
    const crop = await observe({ perception: { ...old.perception, region: [64, 32, 128, 96] } });
    const shot = crop.perception.attachment;
    expect(shot).toMatchObject({ width: 64, height: 64, mediaType: "image/png" });
    expect(shot.path).toMatch(/^responses\/visual\/[-a-f0-9]+\.png$/);
    const png = decodeChromeViewport(new Uint8Array(await load(shot.path)));
    expect(png.bytes.every((v) => v === 127)).toBe(true);
    access.pixels = false;
    await expect(observe({ perception: { ...old.perception, region: [64, 32, 128, 96] } })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_DENIED",
    );
    access.observe = false;
    await expect(observe(old)).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_DENIED");
    expect((await observe()).perception).toBeUndefined();
    expect(state.captures).toBe(captures);
  }));

test("perception and full screenshot requests cannot be mixed on either browser route", () =>
  withPerception(async ({ invoke, observe, machine, state }) => {
    const args = { machineId: machine.id, requestId: "mixed" };
    expect(await invoke("machine.call", args)).toMatchObject({ status: "needs_agent" });
    const mixed = { screenshot: true, perception: { source: "vision", region: [0, 0, 1, 1] } };
    await expect(observe(mixed)).rejects.toHaveProperty("code", "BROWSER_PERCEPTION_INVALID");
    await expect(invoke("machine.browser.observe", { ...args, ...mixed })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_INVALID",
    );
    expect(state.captures).toBe(0);
  }));

test("session grant revoked during screenshot prevents publishing the observation", () =>
  withPerception(async ({ observe, state, access, revoke, unit }) => {
    access.onCapture = () => {
      revoke(unit.id);
    };
    await expect(observe()).rejects.toHaveProperty("code", "BROWSER_SESSION_UNAVAILABLE");
    expect(state.captures).toBe(1);
  }));

test("perception keeps earlier frames in one document and rejects a scroll during capture", () =>
  withPerception(async ({ observe, state, access }) => {
    const first = await observe();
    expect(first.page.layout).toBeUndefined();
    const second = await observe({ perception: { source: "vision" } });
    expect(second.perception.viewId).toBe(first.perception.viewId);
    expect(second.perception.frame).toBeGreaterThan(first.perception.frame);
    const historical = await observe(replay(first.perception));
    expect(historical.perception.frame).toBe(first.perception.frame);
    expect(historical.perception.details[0]).toMatchObject({ ref: "g1_1", can_act: false });
    expect(state.captures).toBe(2);
    // A sticky toolbar may occupy exactly the same rectangle while the
    // underlying document scrolls between snapshot and screenshot.
    access.onCapture = () => {
      access.scrollY += 20;
    };
    await expect(observe({ perception: { source: "fused" } })).rejects.toHaveProperty(
      "code",
      "BROWSER_PERCEPTION_EXPIRED",
    );
    expect(state.captures).toBe(3);
  }));
