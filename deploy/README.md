# MAO Podman deployment

The Bun control plane defaults to trusted local execution. For the container deployment below, select Podman or Kiri in Settings or set `MAO_CONTAINER_RUNTIME=podman` or `MAO_CONTAINER_RUNTIME=kiri` before first launch. The supported production topology runs Bun as the same user that owns the local container runtime. This keeps project and material bind mounts in one host path namespace. In this guide, `factory` is shorthand for `bun run factory` from the repository root.

Managed Foreman images run JavaScript adapters with Bun and keep native CLI binaries. Each adapter has its own launcher under `/opt/mao-harness/bin`. A managed image must expose `/usr/local/bin/bun` and the selected command, with no `node` on its PATH. Rebuild custom images separately if you want the same runtime.

The managed DeepSeek image prefetches the vendor runtime for the [pinned `dsh-acp` adapter](harness/deepseek-harness/package.json) during the build. Its launchers set `DSH_ACP_CACHE_DIR` and `NODE_PATH` for the verified runtime. For custom images, make this cache readable by the unprivileged Operator and keep UnitRun sessions on their separate mount. Cold expansion can exhaust the Operator's 256 MiB `/tmp`.

The PTC adapter runs the bundled `@deepseek-ai/dsh-ptc-runtime-node` provider on Bun. Keep the three DeepSeek preload and helper files together. The adapter checks the expected launch code in memory and preserves the provider's sandbox policy and private control pipe. Rebuild existing images to pick up these files. A requested sandbox must be available inside the image. Configure a container memory limit for a hard ceiling because the Bun worker samples resident memory growth.

After a provider upgrade, set `NODE_PATH` to the absolute `node_modules` directory of the verified DeepSeek runtime. From the repository root, run the offline check below on a host that supports the provider's read-only sandbox. It exercises fixed programs in a temporary directory, including full-access cases and a denied file write, without model requests. Omit `--read-only` to skip the OS-specific write check.

```sh
bun --no-env-file --no-install --config=/dev/null --preload ./deploy/harness/deepseek-bun.mjs tools/verify-deepseek-ptc.ts "$NODE_PATH" --read-only
```

Build the production image with Bun 1.5.0 and the repository's `bun.lock` frontend lockfile.

Set `MAO_TRUSTED_FOREMAN_IMAGE` to the platform-owned digest-pinned Foreman image in the control-plane environment. The Harness form consumes this value as the default trusted image and only accepts a user override with the same digest format.

```bash
podman build -f deploy/mao-control-plane.Containerfile -t localhost/mao-control-plane:latest .
```

For the user service, install Bun 1.5.0 and check out the repository under `~/mao`. The service runs the host checkout and uses its Web build. By default SQLite, CAS and the encrypted vault live under `~/.local/share/mao`. The same unit supports rootless Podman and headless Kiri.

```bash
cd ~/mao
bun install --frozen-lockfile
bun run build:web
mkdir -p ~/.config/systemd/user
cp deploy/mao-control-plane.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mao-control-plane.service
curl --fail http://127.0.0.1:3000/healthz
```

`/healthz` reports liveness and release identity. `/readyz` queries the state database on every request and checks the selected local or container runtime with a five-second cache. Expect 200 when ready and 503 on failure. The full service returns `ok` and runtime health details. The async service returns `ready` and the runtime name. Set `PORT=3000` in the service environment to use the examples below in both modes. The service starts `backend/src/index.ts`, which defaults to 3000 in full mode and 8787 with `MAO_ASYNC_SQL=1`.

For Linux Podman, enable the rootless socket for the same user. The control plane and Podman CLI intentionally share the user and filesystem namespace so local project sources, material files and Foreman mailbox mounts remain usable.

```bash
systemctl --user enable --now podman.socket
curl --fail http://127.0.0.1:3000/readyz
```

The service unit does not run a Podman preflight and does not force a runtime provider. When Podman is selected, enable `podman.socket` before or alongside the control plane. `/readyz` reports the runtime state while the process remains available for recovery.

For Linux headless Kiri, create `~/.config/mao/control-plane.env` with `MAO_CONTAINER_RUNTIME=kiri`, then reload and restart the same Bun service. Do not enable `podman.socket` for a Kiri-only host. Set `MAO_KIRI_SOCKET` when the socket is outside the standard locations. On WSL or hosts where ports 80 and 443 are already occupied, add `KIRI_HTTP_PORT=18080` and `KIRI_HTTPS_PORT=18443` to the Kiri systemd service environment before restarting `kiri.service`. The runtime provider can request `kiri.service` through `ensure-ready` when the socket is temporarily absent.

```bash
mkdir -p ~/.config/mao
grep -qx 'MAO_CONTAINER_RUNTIME=kiri' ~/.config/mao/control-plane.env
systemctl --user daemon-reload
systemctl --user restart mao-control-plane.service
curl --fail http://127.0.0.1:3000/readyz
```

`mao-control-plane.Containerfile` remains available for building a portable Web image. Running the full control plane inside a container requires an explicit host-path mapping design for Podman and local project mounts. The service unit above is the production path for the complete business workflow.

## Host-managed control-plane releases

Install the maintenance launcher from a trusted checkout outside the directories used for candidate builds. Give the maintenance service permission to restart the enrolled control-plane service. Give the control-plane service read access to sealed build slots and the release journal. Keep the maintenance configuration, source reference, validation inventory, checkpoints, and Constitution authority under separate host or CI ownership. Configure the rootless verification image with the pinned Bun version, Git, tar with XZ support, and the lockfile's package cache at `/opt/mao-release-cache`. The acceptance launcher initializes a temporary local Git repository and maps the test repository URLs for its child processes.

Set `MAO_MAINTENANCE_DIR` to the absolute directory containing `resources.json`. Register the control-plane service and its local health endpoints. Under `release`, set the matching `resource`, the first validated Git SHA in `initial`, a protected CI-managed Git reference in `sourceRef`, and the digest-pinned rootless validation `image`. Set the absolute executable paths in `git` and `podman`. Set separate absolute directories for `repository`, `slots`, `inventory`, `checkpoints`, `factoryRoot`, and `authority`. An optional `approvals` directory lets trusted CI record per-revision exceptions or refusals. Protect the enrolled source reference from direct writes by the control plane and Foreman.

Configure `revisionProbe` to use the deployed `/healthz` endpoint. It must report the current `buildRevision` and `constitutionVersion`. Configure `readinessProbe` to use `/readyz`. Configure `businessProbe` to use a local, read-only representative business endpoint. Set `businessField` and `businessValue` to the expected JSON result. The host checks all three after starting a candidate or a rollback target.

Initialize the separately managed Constitution authority with the human administrator's public key. Keep the signing private key outside the service accounts. Configure the enrolled control-plane service to invoke the stable launcher and the independent maintenance service to invoke the supervisor.

```bash
bun run tools/constitution-authority.ts init /srv/mao-authority /secure/constitution-public.pem
bun run backend/src/cli.ts maintenance enroll
bun run backend/src/cli.ts maintenance serve
```

Run `factory maintenance launch` as the registered runtime service account. The launcher checks the selected build against the protected inventory, passes the signed Constitution version floor and starts the sealed `backend/src/index.ts`. The slot contains the CLI, worker bridges, MRL specifications, Harness build assets, browser dependency and compiled frontend. The process manager should stop the launcher and its child together.

Update the trusted maintenance checkout and restart its supervisor before building the first candidate that imports shared language resources. The supervisor packages the complete `shared/`, `prompts/` and `skills/` directories. The isolated build checks the prompt index and skill files and loads the CLI help from the packaged output with automatic installation disabled. Previously registered slots remain eligible for rollback under their original inventories.

After independent CI moves the protected source reference to an eligible candidate, request and observe a rollout.

```bash
bun run backend/src/cli.ts maintenance release "$candidate_sha" "$current_sha" "$request_id"
bun run backend/src/cli.ts maintenance releases
curl --fail http://127.0.0.1:3000/healthz
curl --fail http://127.0.0.1:3000/readyz
```

If the deployment grants routine release requests to Foreman, set `release.allowForeman: true` in the host registration. A writable factory-scope Foreman turn can discover and use `maintenance.releases`, `maintenance.release`, and `maintenance.rollback` through its mailbox. It supplies full commit IDs for the requested and expected active revisions. The host still controls source eligibility, sealed artifacts, rollback targets, and the signed Constitution floor.

To enable source repair, register a separate absolute `candidateRepository` directory and the source file or directory prefixes in `candidatePaths`. A factory-scope Foreman turn calls `maintenance.source.begin` with the current active SHA in `expected`. It reads files in the returned workspace through `maintenance.source.read`, then calls `maintenance.source.commit` with the same SHA, a message and the edited files. Each edit supplies the relative `path`, the expected prior SHA-256 digest and the new text in `content`. A null digest identifies a new file and null content deletes an existing file. The supervisor keeps the resulting commit under its own candidate ref. Separate turns have separate workspaces.

The host can verify and publish candidates affecting paths registered in `candidateNonDataPaths` with its existing isolated build and recovery checks. For changes outside those paths or involving storage and migrations, enroll independent CI to validate the candidate and exact rollback compatibility, then write the matching `REVISION.json` receipt under `approvals`. The receipt contains `revision`, `allowed` and `rollbackCompatible`. Source repair cannot edit the supervisor, deployment registration, protected refs or signed Constitution. 

Verify the business probe returns the registered value. For a rollback drill with a disposable factory, submit an independently validated candidate whose business result differs. Confirm the release journal reaches `rolled_back`, the three probes return results from the prior revision, and `bun run tools/constitution-authority.ts status /srv/mao-authority MIN_VERSION` still meets the pre-release signed version. For a planned rollback, use `factory maintenance rollback PREVIOUS_SHA CURRENT_SHA REQUEST_ID`. The supervisor creates and actually restores a SQLite checkpoint in a separate directory before switching slots. Release switches rely on database-compatible schema changes.

## Browser runtime

The built-in browser prefers installed **Google Chrome or Chromium** and never downloads a browser at process startup. Downloads happen only after an administrator enables the built-in browser feature and no usable installation exists.

- Optionally set `MAO_CHROME_EXECUTABLE` to the browser executable and `MAO_CHROME_MAJOR` to require a specific major version. By default MAO detects the actual browser version. The control plane validates the actual version and reports a clear error when it differs.
- Without a configured installation, the existing installer downloads Chrome for Testing and keeps the install progress in the browser settings. The GeoIP lookup selects `https://cdn.npmmirror.com/binaries/chrome-for-testing` for mainland China and `https://storage.googleapis.com/chrome-for-testing-public` elsewhere. Override with `MAO_CHROME_DOWNLOAD_MIRROR`; pin a version with `MAO_CHROME_CFT_VERSION`, or force the region with `MAO_GEOIP_COUNTRY`.
- Control-plane startup skips browser driver installation. On first browser launch, MAO reuses a working copy of the pinned `rebrowser-puppeteer-core` package if available, including one supplied by the deployment. Otherwise, Bun installs the driver on demand. The browser host runs on Bun. Chrome installation remains separate.
- Ordinary browser tabs run headless with a normal desktop User-Agent and virtual screen, so the workbench does not open a visible Chrome window. Only an explicit authorization handoff opens a headed Chrome window when a display is available. A container without a display keeps the headless path for authorization too.

## Registry rollout continuation

Enable the timer on one host per factory, where `factory governance tick` can already use the configured Registry, state database and blob storage. Run it as the same user as the control plane. The timer uses the deployed `FACTORY_ROOT` and reads its Registry location from `factory.json`. SQLite uses `FACTORY_ROOT/factory.db`. PostgreSQL and MySQL use the existing governance CLI database clients and the connection configuration in `control-plane.env`.

The timer runs `factory governance continue` after each inactive interval. It advances accepted shadows, applies canary SLO decisions, and completes or rolls back releases during observation. Administrators use the existing proposal, review and shadow commands to enter that flow. The per-ChangeSet lease coordinates the timer with manual commands. After an interruption, the next invocation reconciles Git refs with the database and can continue once the old lease expires.

```bash
cp deploy/mao-governance-continuation.service deploy/mao-governance-continuation.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mao-governance-continuation.timer
systemctl --user list-timers mao-governance-continuation.timer
```

To stop scheduling while the current invocation finishes, run `systemctl --user disable --now mao-governance-continuation.timer`. Read stage transitions with `factory changeset show ID` and timer execution with `journalctl --user -u mao-governance-continuation.service`.

## Independent Registry reviews

Configure `governance.reviewers` in `FACTORY_ROOT/factory.json` on the Registry host. Each reviewer uses an independent runtime, a digest-pinned official Harness image, an allowed model and an HTTPS provider endpoint. Use the local Linux runtime and set its pinned `MAO_EGRESS_RELAY_IMAGE` in `control-plane.env`. The review relay allows the configured provider host. Put the referenced `MAO_REVIEWER_*` bindings in an owner-readable `~/.config/mao/registry-review.env` file. The review service loads that file alongside the control plane's provider configuration. [Reviewer configuration](../spec/system/supervisor.md)

Enable the review timer on one Registry host per factory. Each invocation claims at most one eligible review and releases the service before the timer can start it again. The worker stores review attempts and retry timing in the state database. The control plane and rollout continuation timer can run while a review is in progress.

```bash
cp deploy/mao-governance-review.service deploy/mao-governance-review.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mao-governance-review.timer
systemctl --user list-timers mao-governance-review.timer
```

Use `journalctl --user -u mao-governance-review.service` to inspect review attempts. To suspend scheduling and let the current review finish, run `systemctl --user disable --now mao-governance-review.timer`.

## Supervised Registry progression

To schedule the full Registry stage loop, configure the independent review timer, install the rollout continuation units, and add the supervised service drop-in. The same rollout timer will invoke `factory governance tick`, which can verify drafts, run contracts, start authorized shadows, route canaries and observe active releases. The independent review timer supplies review votes through its own session and credentials. For a ChangeSet waiting on human signoff, use `factory changeset signoff ID approve --by human:NAME` or `factory changeset signoff ID deny --by human:NAME` on the Registry host. The next tick applies the recorded decision.

Install the drop-in on the Registry host. Use the same runtime, state and Registry configuration as the manual `factory governance tick` command.

```bash
install -D -m 0644 deploy/mao-governance-continuation.service.d/supervised.conf \
  ~/.config/systemd/user/mao-governance-continuation.service.d/supervised.conf
systemctl --user daemon-reload
systemctl --user enable --now mao-governance-continuation.timer mao-governance-review.timer
```

To return the rollout timer to accepted-only continuation, remove the `supervised.conf` drop-in and reload the user manager. The review timer has its own enable and disable controls.
