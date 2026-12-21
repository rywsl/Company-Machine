import { test, expect } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SqliteStore } from "../src/db";
import { AuthoredMachineRuntime, syncAuthoredMachineState } from "../src/authored-machine";
import { operatorMachines } from "../src/operator-machines";
import { openOperatorMailbox } from "../src/platform-contract";
import { request } from "../src/legacy/factoryctl";
import type { DesktopPerceptionHost } from "../src/desktop-perception";
import { decodeChromeViewport } from "../src/ui-experience-png";

test(
  "desktop mailbox hands a script a fresh workspace and never forwards a client supplied endpoint",
  { timeout: 15000 },
  async () => {
    const store = new SqliteStore(":memory:", ":memory:");
    try {
      const system = store.createBusinessSystem({ name: "Inspector" });
      const project = store.createIntake({ name: "Review", business_system_id: system.id, skip_default_units: true });
      const unit = store.createBusinessUnit({
        businessSystemId: system.id,
        projectId: project.id,
        id: "review",
        name: "Review",
        kind: "operator",
        status: "ready",
        metadata: {},
      });
      const attempt = {
        id: "work-1",
        runId: "run",
        unitId: unit.id,
        attempt: 1,
        status: "running" as const,
        inputs: [],
        outputs: [],
        createdAt: unit.createdAt,
        updatedAt: unit.updatedAt,
      };
      let active = true,
        captures = 0,
        closed = 0,
        pixels = false;
      const scopes: unknown[] = [];
      const host: DesktopPerceptionHost = {
        authorize: async (scope) => {
          scopes.push(scope);
          if (scope.surfaceId === "draft") return { generation: "private-generation", pixels };
        },
        capture: async () => ({ rgb: new Uint8Array([1, 2, 3]), width: 1, height: 1, sequence: ++captures }),
        open: () => ({
          observe: () => 1,
          inspect: (frame) => ({
            frame,
            width: 1,
            height: 1,
            epoch: 1,
            quality: "exact",
            keyframes: ["sample"],
            objects: [{ ref: "r2", box: [0, 0, 1, 1], agreement: "vision_only", source: "vision", role: "unknown" }],
          }),
          read: () => new Uint8Array([1, 2, 3]),
          close: () => {
            closed++;
          },
        }),
      };
      const setup = (desktopPerception?: DesktopPerceptionHost) => {
        const runtime = new AuthoredMachineRuntime({
          provider: () => {
            throw Error("unexpected container");
          },
          prepareSources: async () => undefined,
          state: syncAuthoredMachineState(store.db),
          desktopPerception,
        });
        return openOperatorMailbox(
          undefined,
          operatorMachines(
            runtime,
            store,
            unit,
            attempt,
            "private-owner",
            () => active,
            () => {},
          ),
        );
      };
      const disabled = setup();
      try {
        expect(await request("desktop.observe", { surfaceId: "draft" }, { ctl: disabled.root })).toMatchObject({
          ok: false,
          error: { code: "DESKTOP_PERCEPTION_DENIED" },
        });
      } finally {
        await disabled.stop();
        disabled.remove();
      }
      const box = setup(host);
      let ctl = box.root;
      const read = (args: Record<string, unknown> = {}) =>
        request("desktop.observe", { surfaceId: "draft", ...args }, { ctl });
      try {
        expect(await read({ address: "127.0.0.1" })).toMatchObject({
          ok: false,
          error: { code: "DESKTOP_PERCEPTION_INVALID" },
        });
        expect(await read({ surfaceId: "other" })).toMatchObject({
          ok: false,
          error: { code: "DESKTOP_PERCEPTION_DENIED" },
        });
        expect(captures).toBe(0);
        const first = await read();
        expect(first).toMatchObject({
          ok: true,
          result: {
            perception: { source: "vision", frame: 1, retained: false, objects: [{ ref: "r2", can_act: false }] },
          },
        });
        expect(JSON.stringify(first)).not.toMatch(/private-|surfaceId|rgb|unitRunId/);
        expect(scopes.at(-1)).toEqual({
          businessSystemId: system.id,
          projectId: project.id,
          unitId: unit.id,
          runId: attempt.runId,
          unitRunId: attempt.id,
          surfaceId: "draft",
        });
        const { frame, viewId } = (first.result as { perception: { viewId: string; frame: number } }).perception;
        const crop = { perception: { frame, viewId, region: [0, 0, 1, 1] } };
        expect(await read(crop)).toMatchObject({ ok: false, error: { code: "DESKTOP_PERCEPTION_DENIED" } });
        pixels = true;
        const result = await read(crop);
        const { path } = (result.result as { perception: { attachment: { path: string } } }).perception.attachment;
        expect(path).toMatch(/^responses\/visual\/[-a-f0-9]+\.png$/);
        expect([...decodeChromeViewport(readFileSync(join(ctl, path))).bytes]).toEqual([1, 2, 3]);
        expect(captures).toBe(1);
        ctl = await box.handoff();
        expect(closed).toBe(1);
        expect(existsSync(join(ctl, path))).toBe(false);
        expect(await read(crop)).toMatchObject({ ok: false, error: { code: "DESKTOP_PERCEPTION_EXPIRED" } });
        const script = await read();
        expect(script).toMatchObject({ ok: true, result: { perception: { frame: 1, retained: false } } });
        expect(JSON.stringify(script)).not.toContain(viewId);
        expect(captures).toBe(2);
        active = false;
        expect(await read()).toMatchObject({ ok: false, error: { code: "AUTHORED_MACHINE_CALL_ENDED" } });
        expect(closed).toBe(2);
      } finally {
        await box.stop();
        box.remove();
      }
      expect(existsSync(ctl)).toBe(false);
      expect(existsSync(box.root)).toBe(false);
    } finally {
      store.close();
    }
  },
);
