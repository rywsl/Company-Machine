# MAO Podman deployment

The control plane is a Bun process and launches official Harnesses through the embedded rootless Podman or headless Kiri provider. The supported production topology runs Bun as the same user that owns the local container runtime. This keeps project and material bind mounts in one host path namespace.

For a pinned DeepSeek container image using `dsh-acp` 0.4.41, warm the vendor runtime during the image build and set `DSH_ACP_CACHE_DIR` in the image to that cache. Cold expansion of the bundled runtime can exhaust the Operator's 256 MiB `/tmp`. Keep the runtime cache in the image and let the control plane mount the separate UnitRun session directory at launch.

Build the production image with Bun 1.4.5 and the repository's `bun.lock` frontend lockfile.

Set `MAO_TRUSTED_FOREMAN_IMAGE` to the platform-owned digest-pinned Foreman image in the control-plane environment. The Harness form consumes this value as the default trusted image and only accepts a user override with the same digest format.

```bash
podman build -f deploy/mao-control-plane.Containerfile -t localhost/mao-control-plane:latest .
```

Install Bun 1.4.5 and the repository under `~/mao`, then enable the user service. The service keeps SQLite, CAS and the encrypted vault under `~/.local/share/mao`. Runtime readiness is checked by the Bun control plane, so the same unit supports either rootless Podman or headless Kiri.

```bash
mkdir -p ~/.config/systemd/user
cp deploy/mao-control-plane.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now mao-control-plane.service
curl --fail http://127.0.0.1:3000/healthz
```

`/healthz` checks process liveness. `/readyz` checks SQLite and the configured Podman or Kiri runtime. A failed readiness response keeps the service running for recovery while preventing a process manager from treating the control plane as ready.

For Linux Podman, enable the rootless socket for the same user. The control plane and Podman CLI intentionally share the user and filesystem namespace so local project sources, material files and Foreman mailbox mounts remain usable.

```bash
systemctl --user enable --now podman.socket
curl --fail http://127.0.0.1:3000/readyz
```

The service unit does not run a Podman preflight and does not force a runtime provider. When Podman is selected, enable `podman.socket` before or alongside the control plane. `/readyz` reports the runtime state while the process remains available for recovery.

For Linux headless Kiri, create `~/.config/mao/control-plane.env` with `MAO_CONTAINER_RUNTIME=kiri`, then reload and restart the same Bun service. Do not enable `podman.socket` for a Kiri-only host. Set `MAO_KIRI_SOCKET` when the socket is outside the standard locations. On WSL or hosts where ports 80 and 443 are already occupied, add `KIRI_HTTP_PORT=18080` and `KIRI_HTTPS_PORT=18443` to the Kiri systemd service environment before restarting `kiri.service`. The runtime provider can request `kiri.service` through `ensure-ready` when the socket is temporarily absent.

```bash
mkdir -p ~/.config/mao
cat ~/.config/mao/control-plane.env
# Ensure the file contains: MAO_CONTAINER_RUNTIME=kiri
systemctl --user daemon-reload
systemctl --user restart mao-control-plane.service
curl --fail http://127.0.0.1:3000/readyz
```

`mao-control-plane.Containerfile` remains available for building a portable Web image. Running the full control plane inside a container requires an explicit host-path mapping design for Podman and local project mounts. The service unit above is the production path for the complete business workflow.

## Browser runtime

The built-in browser prefers an installed, pinned **Google Chrome** and never downloads a browser at process startup. Downloads happen only after an administrator enables the built-in browser feature and no usable installation exists.

- Set `MAO_CHROME_EXECUTABLE` to a fixed Google Chrome binary in the image or a bind-mounted host installation, and `MAO_CHROME_MAJOR` to the expected major version (default `158`). The control plane validates the actual version and reports a clear error when it differs.
- Without a configured installation, the existing installer downloads Chrome for Testing and keeps the install progress in the browser settings. The GeoIP lookup selects `https://cdn.npmmirror.com/binaries/chrome-for-testing` for mainland China and `https://storage.googleapis.com/chrome-for-testing-public` elsewhere. Override with `MAO_CHROME_DOWNLOAD_MIRROR`; pin a version with `MAO_CHROME_CFT_VERSION`, or force the region with `MAO_GEOIP_COUNTRY`.
- `rebrowser-puppeteer-core` is a browser-control dependency only; it does not download a browser. The browser host runs on Bun, not Node.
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
