import { expect, test } from "bun:test";
import { createApp } from "../src/server";

test("sanitizes credentials before persisting business records and conversions", async () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const system = app.store.createBusinessSystem({ name: "Secret boundary" });
    const project = app.store.createIntake({ business_system_id: system.id, name: "Project", repo_url: "https://example.test/project.git" });
    const secret = "credential-value-should-not-persist";
    const artifactResponse = await app.fetch(new Request(`http://localhost/api/v1/projects/${project.id}/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "report", ref: "material://safe", summary: `token=${secret}`,
        metadata: { api_key: secret, nested: { authorization: secret }, note: `secret=${secret}` },
      }),
    }));
    expect(artifactResponse.status).toBe(400);
    const artifact = app.store.addArtifact({
      projectId: project.id, kind: "report", ref: "material://safe", summary: `token=${secret}`,
      metadata: { api_key: secret, nested: { authorization: secret }, note: `secret=${secret}` },
    });
    expect(app.store.listBusinessConversions(system.id)).toHaveLength(0);
    expect(JSON.stringify(artifact)).not.toContain(secret);
    expect(artifact.metadata).toMatchObject({ api_key: "[REDACTED]", nested: { authorization: "[REDACTED]" }, note: "secret=[REDACTED]" });

    app.store.createBusinessConversion({
      businessSystemId: system.id, kind: "record-production", summary: `authorization=${secret}`,
      status: "completed", inputs: [artifact.ref], outputs: [artifact.ref], metadata: { token: secret },
    });
    expect(JSON.stringify(app.store.listBusinessConversions(system.id))).not.toContain(secret);
    expect(app.store.listBusinessConversions(system.id)[0]).toMatchObject({ summary: "authorization=[REDACTED]", metadata: { token: "[REDACTED]" } });
  } finally {
    app.stop();
  }
});

test("sanitizes secret request metadata and audit details at the storage boundary", () => {
  const app = createApp({ dbPath: ":memory:", legacyPath: ":memory:", dispatchWork: false });
  try {
    const project = app.store.createIntake({ name: "Secret metadata", skip_default_units: true });
    const secret = "request-secret-value";
    const request = app.store.createSecretRequest({
      projectId: project.id,
      name: "PROJECT_TOKEN",
      vaultRef: "vault://request-secret",
      metadata: { api_key: secret, note: `token=${secret}` },
    });
    app.store.recordSecretAudit(request.id, "checked", "operator", undefined, { authorization: secret, note: `secret=${secret}` });
    expect(JSON.stringify(app.store.db.query("SELECT metadata FROM secret_requests").all())).not.toContain(secret);
    expect(JSON.stringify(app.store.db.query("SELECT detail FROM secret_audit").all())).not.toContain(secret);
    expect(app.store.getSecretRequest(request.id)?.metadata).toMatchObject({ api_key: "[REDACTED]", note: "token=[REDACTED]" });
    expect(app.store.listSecretAudit(request.id).find((entry) => Object.hasOwn(entry.detail, "authorization"))?.detail).toMatchObject({ authorization: "[REDACTED]", note: "secret=[REDACTED]" });
  } finally { app.stop(); }
});
