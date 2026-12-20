**English** · [简体中文](../zh-CN/development.md) · [日本語](../ja/development.md) · [한국어](../ko/development.md) · [Français](../fr/development.md) · [Deutsch](../de/development.md) · [Español](../es/development.md) · [Português (BR)](../pt-BR/development.md) · [Русский](../ru/development.md)

# Development and verification

Read the [contribution instructions](../../AGENTS.md), [architecture map](../architecture.md) and [specification index](../../spec/README.md). Run `bun install` at the repository root. Update behavior, specifications, acceptance cases and affected user guides together. Check commands and configuration against the [project scripts](../../package.json) and corresponding entry points.

Running `bun run build:web` includes the project license, notices, frontend dependency terms and font license in `frontend/dist/licenses`. Review the [notices](../legal/NOTICE.md) after dependency changes, rebuild and retain that directory. Prepare the [Corresponding Source](../legal/README.md) when releasing.

## Routine checks

Choose targeted checks for the change. The example uses Foreman plan regression tests. Preserve unrelated work, test each stage and commit locally. Run the last command after all changes and push together after it passes. Rerun full verification if the deliverable changes.

```bash
bun run docs:check
bun test ./backend/tests/foreman-plan-turn.test.ts
bun run check:web
bun run acceptance:bun
bun run verify:bun
```

Active acceptance and full verification use Git and a headless Chrome or Chromium browser. The harness checks installed browsers and the local cache. Run `bun run verify:local --install --chrome` to prepare a browser and verify the driver. Set `MAO_TEST_CHROME` to the executable path to include desktop authorization tests. Normal MAO startup requires none of these test tools.

Documentation checks help detect drift between references and implementation. The [verification entry point](../../tools/harness.ts) organizes active acceptance tests from the specification mapping. Full verification also covers policy regressions, MRL, backend and Web type checks, Web tests and the release build. Follow repository rules on dependencies, test integrity and credential handling. Route model calls through Harnesses.

Development, type checks and release builds use Bun. The scripts run TypeScript and Vite with `--bun` so no Node.js installation is needed. Local Machine tasks that use `bun run` also run package scripts that invoke `node` through Bun. Explicitly selected external programs can have their own requirements.

## Prompt evaluation

Use the [prompt evaluation guide](prompt-evaluation.md) to trace YAML resources to roles, scenarios and code, preview both languages and compare model behavior. By default, `bun run eval:prompt` only prepares a plan. Live calls require an explicit `--live`, may incur charges and are outside acceptance checks.

## Local acceptance

Run `bun run verify:local` with an isolated home and a Bun-only PATH. Add `--install` to run HTTP checks against both control planes in a clean release copy and verify that startup leaves the browser driver uninstalled. The Windows, macOS and Linux workflow uses `bun run verify:local --install --chrome`. This also requires a real browser to pass profile isolation, version and print checks. The browser test installs the driver and Chrome as needed. Verify the external model and login separately.

Only the Linux browser check exposes the system utilities used by the Chrome launcher (`readlink`, `dirname`, `mkdir`, `touch` and `cat`). Both environments check that Node, npm, npx, Git and container tools remain unavailable.

Local acceptance also checks the application and managed Harness manifests and lockfiles for Node runtime packages. The source release builder rejects staged Node executables and missing Harness launchers. Existing releases remain eligible for rollback under their original inventories.

## Optional live checks

With [Podman or Kiri](runtime.md) ready, build the test images and verify the station and Foreman mailbox separately. Building images uses the network. The default base supports region-based mirror selection. Configure `MAO_GEOIP_COUNTRY`, `MAO_GEOIP_URL` or `MAO_DOCKERHUB_MIRRORS`, or specify an image with `--base`.

```bash
bun run build:test-images
bun run tools/verify-runtime.ts
bun run tools/verify-runtime.ts --foreman
```

If Kiri builds time out, run `bun run build:test-images --save-to /tmp/mao-test-images` on a Podman host of the same architecture. Transfer the directory to the Kiri host, set `MAO_CONTAINER_RUNTIME=kiri` and run `bun run build:test-images --load-from /tmp/mao-test-images`.

On a host with official Harnesses installed, the following commands check versions and perform the ACP `initialize` handshake where supported. The default probe sends no model prompt.

```bash
bun run verify:official-harness
bun run verify:official-harness --runtime kimi-code
```

Real sessions need a working model, account and budget. The [verification script](../../tools/verify-official-harness.ts) flags `--prompt-witness`, `--acp-witness`, `--cli-witness` and `--foreman-witness` trigger real requests and may incur charges. Record protocol, model, Foreman receipt and failures separately. A successful handshake proves only protocol connectivity.

[Guides](README.md) · [Runtime](runtime.md)
