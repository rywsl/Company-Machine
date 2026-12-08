import { expect, test } from "bun:test";
import { describeBusinessResource } from "../src/business-resource-grants";

test("normalizes external resource metadata without exposing secret values", () => {
  expect(describeBusinessResource({
    id: "github-token",
    kind: "secret",
    metadata: {
      provider: "github",
      auth_kind: "api_key",
      capabilities: ["git.clone", "git.clone", "unsafe value"],
      value: "must-never-be-read",
    },
    binding: { projectId: "project-1" },
  })).toEqual({
    id: "github-token",
    kind: "secret",
    provider: "github",
    authKind: "api_key",
    capabilities: ["git.clone"],
    binding: { projectId: "project-1" },
  });
});

test("uses generic defaults for browser accounts and machines", () => {
  expect(describeBusinessResource({ id: "account-1", kind: "browser_account" })).toMatchObject({
    provider: "browser", authKind: "browser", capabilities: [],
  });
  expect(describeBusinessResource({ id: "machine-1", kind: "machine" })).toMatchObject({
    provider: "machine", authKind: "machine", capabilities: [],
  });
});
