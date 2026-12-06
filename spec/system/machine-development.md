# Machine development and publication

## 1. 目的与范围

Foreman creates a Web Machine in a business system and may attach it to a project. A developer Operator can create a Web Machine in the same system or request access to one Foreman created. The control plane validates the business, project, role, and lease on each agent operation. Browser Machines cannot be adopted or published through this interface.

## 2. 依赖

The control plane stores approval and release records in the business state database. Each Machine uses Git and CAS for versioned source. The Foreman and developer Operator mailboxes pass their verified subject and workspace to the same development service.

## 3. 接口

Foreman uses its own mailbox. Developer Operators use `machine.mjs` in the Operator contract and `MAO_MACHINE_WORKSPACE` for checkout and edits. Calls target `systemId` and `machineId`, with the following fields.

| Operation | Additional inputs |
|---|---|
| `machine.dev.list` | `systemId` only |
| `machine.dev.create` | `name`, optional `projectId`. Foreman can pass an existing authored `machineId` to adopt its pinned source. |
| `machine.dev.invite` | `operatorId`, Foreman only |
| `machine.dev.status` | Current pending request, approval, release, release history, and last error |
| `machine.dev.checkout` | `ref` as a branch or 40-character commit, `workspaceDir` as a new workspace child directory |
| `machine.dev.commit` | `workspaceDir`, `branch` defaulting to `main`, `expectedHead`, `message` |
| `machine.dev.branch` | `branch`, `from` defaulting to `main` |
| `machine.dev.history` | `ref` defaulting to `main` |
| `machine.dev.diff` | `from`, `to` |
| `machine.dev.request` | `scope`, `reason` |
| `machine.dev.decide` | `requestId`, `decision` as `approve`, `reject`, or `revoke`, and `reason`. Foreman only. |
| `machine.dev.publish` | `commit` defaulting to `main` |
| `machine.dev.rollback` | `releaseId` |

## 4. 数据格式

The requested scope contains the optional application `path`, the `onManagementPort` flag, optional `onSharedPort` and independent `port`, `access` as `machine` or `token`, the authorized Operator IDs in `publishers`, and optional `postgres` with `mode` as `managed` or `binding` and a logical `resourceId`. A dedicated port can serve the application at its root with the path omitted and both path mounts off. An existing scope with a path and no explicit `onSharedPort` mounts that path on the configured shared listener.

Foreman reads the shared listener, visible applications and their effective `mappingAddresses.path` and `mappingAddresses.port` through `machine.gateway.settings.get`. A factory-wide execution turn uses `machine.gateway.settings.configure` with `sharedPort` from 1 to 65535, or null to close the shared listener. Application changes use the request and decision operations above. Plan turns may inspect the mappings.

`machine.web.json` declares `internalPort`, optional `healthPath`, optional command argv, and an optional `entrypoint`, `containerfile`, or digest-pinned OCI `image`. A repository without a manifest uses `Containerfile` when present, or `main.ts` with the default Bun image. When PostgreSQL-backed application versions declare `databaseSchema`, changing `version` requires both versions to list each other in `reads` for cutover and rollback. Rollback switches code and retains business data.

## 5. 行为

The platform keeps a separate bare Git repository for each Machine. Checkout copies a branch or commit into a new managed workspace directory. Commit captures regular portable files and advances the selected branch only if its current HEAD equals `expectedHead`. A competing commit remains available by its returned hash. Foreman can initialize an existing authored Bun Machine from its pinned CAS source.

Approvals bind the exact scope. A publisher can change the running commit under that approval. Replacing the scope requires a new decision. The platform records the requesting and deciding subjects, time, and reasons. It prepares a candidate before replacing the live scope and drops a candidate whose approval or lease changed during preparation.

Full business packages selected with `platform/continuity` or `*` can include Git history and active release pins. The archive stores committed Git objects, the source reference, and the image digest. Target installations create an independent repository under the remapped Machine ID. The release is visible as a restore candidate and must receive local scope approval. Operator grants and Git workspaces stay with their source factory. Target runtimes fetch pinned images or rebuild from the included versioned source.

## 6. 错误

Invalid arguments, scopes, and manifests return `MACHINE_DEVELOPMENT_INVALID`, `MACHINE_SCOPE_INVALID`, or `MACHINE_MANIFEST_INVALID`. A changed approval or release record returns `MACHINE_DEVELOPMENT_CONFLICT`. A publisher outside the approved scope receives `MACHINE_PUBLISH_APPROVAL`. An incompatible database version returns `MACHINE_DATABASE_SCHEMA_INCOMPATIBLE`.

## 7. 验收测试

`backend/tests/machine-development.test.ts` verifies competing commits, valid and invalid publisher actions, release rollback, imported Git history, and database version compatibility.

## 8. 错误示范与正确示范

A caller starting a new branch uses `expectedHead: null`. A caller committing a modified checkout uses its returned commit as `expectedHead` and checks whether the result records a conflict before assuming the branch advanced.

## 9. 风险与注意事项

Use an immutable container image digest when rebuilding a release must be avoided. An archive with editable source and a digest depends on that image or the dependencies required to rebuild it at the target.
