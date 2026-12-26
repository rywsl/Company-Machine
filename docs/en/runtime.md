**English** · [简体中文](../zh-CN/runtime.md) · [日本語](../ja/runtime.md) · [한국어](../ko/runtime.md) · [Français](../fr/runtime.md) · [Deutsch](../de/runtime.md) · [Español](../es/runtime.md) · [Português (BR)](../pt-BR/runtime.md) · [Русский](../ru/runtime.md)

# Runtime and operations

## Service and readiness

Build and start the service at the repository root using [the first-run guide](getting-started.md). `bun run backend:dev` defaults to `127.0.0.1:3000` and uses port `8787` by default with `MAO_ASYNC_SQL=1`. Both `bun run factory serve` and `bun run factory web` default to port `3000` in either mode. Set `PORT` to override the port. Set `HOST` for the listening address, except that `factory web` always binds to `127.0.0.1`. Run administration commands with the same account, `FACTORY_ROOT` and storage configuration as the service. Restart after changing process settings.

- `GET /healthz` checks process and release health.
- `GET /readyz` checks the database and the selected runtime. Look for `ok` in default mode or `ready` in asynchronous mode. Use HTTP 200 as the readiness signal. On 503, keep the service up for diagnosis. Both modes check the database on each request and cache runtime health for five seconds using a monotonic clock. Verify models, blob storage, credentials and a real workflow separately.

## Window sharing on Windows

Enable **Local desktop control** in the browser settings. The desktop Machine must already have its common lifecycle supervisor bound. Without that supervisor, enable fails closed before download or host startup. No desktop component is requested before you enable it. On the Windows host, confirm the prompt, switch to the intended window, press Ctrl+Shift+F10 and check the title. Open **Local · Windows** in the workbench. Choose **Take control** to send input. Return or end control when finished. Ctrl+Shift+F12 stops sharing on the host. Re-enabling requires another confirmation.

Administrators set `MAO_CROSSDESK_MANIFEST` to the HTTPS manifest endpoint and `MAO_CROSSDESK_PUBLIC_KEY` to a trusted local Ed25519 public key PEM path. The response contains manifest, signature and url. Sign canonical JSON bytes of manifest and encode the signature in Base64. The manifest contains component host, platform win32, arch, version, source as a full commit ID, protocol mao.crossdesk.local/1, size in bytes and a sha256: prefixed digest. The download url can be a presigned S3 or COS URL. HTTP is limited to loopback tests. Keep private keys and test hosts out of production.

The service requires a signed `channel` object inside the manifest. Set `sequence` to an increasing positive integer and `expiresAt` to a UTC expiry. To permit rollback, include the full digest of the previously approved binary in `fallbackDigest`. Increment the sequence and sign again whenever the manifest changes, including expiry extensions. MAO runs `--self-test` without input privileges. Fallback requires explicit current authorization and a healthy cached version. Test builds cannot pass preflight.

Only compatible windows supporting background rendering and window messages are covered. Global input, clipboard access and workspace switching are unavailable. Agent input requires both local consent and a trusted MCU runtime binding.

A host can pass `crossDeskMcu({createHost, authorize, events})` as `desktopRuntime`. In `createHost`, call the trusted MCU V6.2 entry point `createMaoV62Host(native, connect)` with approved local libraries. Observation is the default. Use `mcu.observe` on `desktop.local` and request `includePage: true` when a full list is needed. Control geometry alone grants no action rights.

Low-risk text entry needs a separate `approval` and a per-application `text` policy with focus and target checks, allowed text, independent effect verification and a persistent journal path. Advance taskRevision whenever this policy changes. Use manual control when the prerequisites are missing. Observe afresh after takeover or reconnection.

## Inside services

An administrator registers trusted services in `capabilities/inside.json` under the factory root. Discovery and child processes stay off until an Operator is assigned a plan. Replace the example IDs, source reference, loopback endpoint and operation names with real values. Keep credentials out of this file.

```json
{"version":1,"bindings":[{
  "businessSystemId":"example","operatorId":"review","machineId":"project",
  "machineRef":"cas://sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "sources":[{"id":"editor","machine":"project","protocol":"mcp","url":"http://127.0.0.1:8943/mcp",
    "allow":{"inspect":{"effect":"read"},"history":{"effect":"read"}}}]
}]}
```

The Foreman sets `metadata.capabilityPlan` on the Operator to `{"editor.inspect":"native","editor.history":"cli"}`. A source may expose resources or prompts independently with `{"resources":{"knowledge":{"surface":"native","allow":["memo://example"]}},"prompts":{"knowledge":{"surface":"cli","allow":["summarize"]}}}`, even when its tool grant is empty. The string form remains valid when the whole source surface is intended. Alternatively use `{"mrl":"…"}` with the Operator ID as the unit input and proposal triples as output. Use `resource:<uri-or-name>` or `prompt:<name>` in an MRL proposal to route and allow individual entries. Assign one surface per operation, resource source or prompt source. Native tools, resources and prompts need local ACP with MCP support. Use cli for CLI-only sessions and standalone scripts. After a change, start a new attempt. Old sessions cannot use a changed catalog.

From the platform contract directory, run `bun --no-env-file mcp2cli.mjs list`, `describe editor.history` or `editor.history --id doc1` with the issued Operator mailbox. Resources and prompts use `resource list`, `resource read memo://example`, `resource subscribe memo://example`, `prompt list` and `prompt get summarize --input '{"text":"hello"}'`. JSON arguments can use `--input` or `--stdin`. For MCP stdio replace url with argv starting with an absolute executable path. OpenAPI accepts protocol openapi, url and an inline spec with JSON bodies and simple path or query parameters. GraphQL accepts protocol graphql and url with introspection, scalar inputs and approved fields.

MRL has an executable closed-loop proof pass in addition to parsing and evaluation. Run `bun run mrl prove policy.mrl --facts @facts.json --responsibility responsibility --decision candidate --terminal admit --json`. The proof checks that output relations are closed and reachable, static warnings are absent, each accountable owner is unique, each stage has one next action, and deadlines are finite. A zero deadline is accepted only for an explicitly declared terminal action. It fails closed when a required relation is missing, empty or ambiguous. The proof pass is a bounded runtime check and does not replace deployment authorization or business-effect verification.

Use `--dry-run` to check inputDigest and revision. An administrator must authorize each write in the binding’s approvals array with a unique id, operation, unitRunId, attempt, inputDigest and revision. On timeout or EFFECT_UNKNOWN verify the business outcome before proceeding. Never change the ID to resend an uncertain operation. Only register trusted services. Stdio programs run with the local user's permissions.

### Maintain an application MCP server with CrossDesk

This requires a host integration with `desktopApplications`. Confirm the window and register a reviewed identity probe, tool contract, setting inspector and enable action for the application. Add an `application` object to the MCP source with `mode=custom`, `template=crossdesk_app_mcp`, `recipeRef` and the approved `revision`. Omit it for direct MCP. Never treat user choice or unexplained drift as a managed change.

On supported Windows hosts, a reviewed recipe can set `enable={"type":"enable_checkbox","box":[20,96,140,120]}` using the observed control bounds. MAO requires one enabled, unchecked native checkbox and verifies its state again after the action. The recipe still needs independent evidence of managed drift. Recovery of a pending setting uses only observation and acquires no input grant.

MAO tries a reconnect before using the authorized window. It checks the new frame, application identity and tools after a change. Hand control back explicitly and reopen the binding after a takeover. A registered read-only lookup can verify a missing write receipt under the original operation key. Unproven results stay pending. Inspect `application.lifecycle` events and avoid resubmitting under a new approval.

## Resident Registry processes

Use `instance list` to inspect the last observation. After `instance stop INSTANCE_OR_STATION`, a resident station stays disabled across service restarts. Request a new generation with `instance restart INSTANCE_OR_STATION` and let the scheduler reconcile it. The station keeps its `/factory/state` directory. Check active jobs before stopping a station.

If the state is `reconciling`, keep the instance directory and logs. Check the original host, supervisor, launch configuration and unfinished jobs. Exit is still unconfirmed. MAO will not adopt or duplicate a legacy local process without ownership evidence. Windows uses a Job Object for the resident main command. Other platforms currently confirm only direct process exit.

The default health check timeout and interval are both 30 seconds. Pool reset allows 120 seconds. Restart delays start at 5 seconds and cap at 600 seconds. The default idle lifetime is 600 seconds. Check the failed instance’s check field for the stage and cause.

Omit runtime.lifecycle for the default resident policy. For additional readiness checks, register repeatable read-only probes in runtime.health.probes and place the following configuration under runtime. Each step gives a stage, probe name, next stage and timeout in seconds. Never use a business write as a health probe.

```yaml
instance: resident
health:
  probes:
    project: ["check-project"]
    catalog: ["check-tools"]
lifecycle:
  mode: custom
  baseRef: "sha256:9ed7634576696e826f794f3a6f4d202b37d03878a34cd65af6e6ab173050a642"
  mrl: |
    module readiness.
    rel step(stage:string, hook:string, target:string, seconds:int).
    step("attached", "project", "check_tools", 15).
    step("check_tools", "catalog", "probe", 10).
```

## Container runtimes

New factories default to local Bun execution. Run `bun start` in a writable checkout. Startup initializes local storage without installing the browser driver. Set `BUN_CONFIG_REGISTRY` before launch to select a package mirror.

In Settings, choose the local host, Podman or Kiri and save the runtime. This choice overrides the initial `MAO_CONTAINER_RUNTIME` value of `local`, `podman` or `kiri`. Newly started source Machines, web Machines and Registry workstations use the saved runtime. Running apps stay where they are.

Below the selector, manage Harness locations, installs and upgrades, configure Foreman and Operator profiles and credentials, and set up the Machine app gateway. Podman and Kiri also show engine and network egress settings.

Choose **Edit Foreman settings** to edit the Foreman profile in place. Closing the panel keeps your unsaved runtime settings and leaves the chat closed.

- Switching the global runtime to local runs existing Harness profiles on the host and preserves their image bindings. In container mode, changing a single Harness row to local updates both Foreman and Operator profiles for that Harness and clears their image bindings.
- Script Operators run on the MAO host by default. With the asynchronous control plane (`MAO_ASYNC_SQL=1`), they follow the selected runtime.
- The gateway listens on the MAO host in every mode and forwards requests to the web Machine.

Local jobs run with the OS account's permissions. Separate work directories, temporary files, mailbox authorization and scoped credentials help prevent accidental sharing. Use trusted code. Use a suitable container when you require enforced filesystem, network or resource isolation. Web Machines bind to loopback. Image-only workloads require a native entry point. Platform-specific executables and external services remain workload prerequisites.

Temporary commands and Web services stop when their controller exits. Resident Registry programs can reconnect. Windows verifies that the managed job is empty. Other platforms currently confirm only the direct child's exit. If a worker reports `stop_unconfirmed`, retain its working directory and supervision records. Confirm process shutdown and the outcome of the business operation separately.

MAO reuses local Codex and Claude executables and installed ACP adapters. It fetches missing adapters or a managed Harness as needed. Managed JavaScript entry points use Bun without installing Node.js. Custom launchers and business programs may require other runtimes. Supply a login or API key. Machine revision history works without Git. A native Foreman can fetch a registered public GitHub archive without Git. Private repositories, other Git hosts and Registry operations may need Git.

Use `paths` on `machine.dev.checkout` to select files or folders. Commits preserve omitted files. List each deletion in `deletedPaths` and pass the previous draft commit as `expectedHead`. Keep the candidate commit ID for Foreman review if another writer advanced the branch. Back up the `machine-git` directory before migrating a legacy factory.

For standard Git clients, install Git on the serving control host. Administrators create a repository per read boundary at `/api/v1/git/repositories` and issue a token at `/api/v1/git/tokens`. Clone `https://<host>/git/<repo>.git` with username `mao` and the token as password. The token appears once and defaults to read-only access for one day. Keep it out of URLs. Outbound pushes require independent remote authorization and an expected remote commit.

Configure GitHub App or GitLab OAuth through a trusted administrator endpoint. GitHub installation tokens are scoped to one repository. For a public GitLab OAuth application, register the callback path `/git/oauth/<repo>/callback` on your MAO origin and complete PKCE login in the same browser. Route the callback and subsequent Git actions to the control host that registered that connection. Sign in again if a token refresh ended without a confirmed result.

To propose Git code for a Machine, import the branch into `machine:<Machine ID>` through `/api/v1/git/import`. Send the returned revision ID and current Machine head to `/api/v1/git/promote`. Review the full tree, including deletions. The Foreman must approve the code, verify route authorization and publish explicitly. Ordinary Git pushes leave deployed code unchanged.

For shared storage, back up the factory, drain jobs and freeze management writes. Configure a dedicated empty SQL database, object store and secret service. Inventory the source with `factory storage migrate --dry-run --root <directory>`, then remove `--dry-run` to copy and verify it using Bun SQL. If interrupted, keep the original factory and retry with a clean database. The transferred authority stays frozen after verification. Check writer isolation, transaction continuity and uncertain deliveries before activation. Pair remote hosts again and renew resource and Git authorizations.

Stop writers on both databases before consolidating a split factory. Migration reads `factory.db` and `business.db` from the restored directory. Override them with `FACTORY_DB_PATH` and `BUSINESS_DB_PATH` as needed. `MAO_SQLITE_DSN` takes precedence for the source business database. Convert legacy Machine repositories first and supply the recovered vault via `MAO_VAULT_PATH` and `MAO_VAULT_KEY_PATH`. Resolve schema, key or uniqueness conflicts before retrying.

Set `MAO_STORAGE_MODE=production`, `MAO_ASYNC_SQL=1`, `MAO_STATE_PROVIDER=postgres` or `mysql`, the matching DSN, `MAO_BLOB_PROVIDER=s3`, `MAO_SECRET_PROVIDER=openbao` and the service configuration in the process environment for migration, activation and each control instance. Save the complete JSON result of the successful migration as `migration.json`. After verifying isolation and continuity, run `bun --no-env-file tools/management-cutover.ts activate <directory> migration.json --old-writer-isolated --continuity-verified`. Keep the original receipt. The `storage-active.json` record does not change runtime settings.

Run `bun run tools/management-retention.ts <directory> [database-path]` on a stopped factory or an offline copy to verify local CAS contents and count retained bytes. It reads `factory.db` by default. Audit each database that shares the same storage. Preserve unclassified objects and staging files because another database or an interrupted transfer may still need them. Check missing or corrupted files against the original backup.

The managed DeepSeek adapter runs optional PTC programs in a separate Bun process. It supports `per-call`, `persistent-in-memory`, and `vm-script` without a Node.js installation. Execution fails if the selected file sandbox is unavailable. Full access grants the program the current OS user's permissions. Bun periodically checks growth in resident memory. Set hard limits through the container or OS when required.

The workbench opens in view-only mode, including private authorization pages. Choose **Take control** before interacting with a page, answering its dialogs or uploading files. In an empty workspace, choose **Take control of browser** to create the first tab. Each new tab starts in view-only mode. Choose **Return control to Agent** or **End control** when finished. Switching tabs, hiding the page or disconnecting pauses control. To resume automation, take control of the original tab again and explicitly hand it back.

The built-in browser has separate settings and always runs on the MAO host. The workbench, research sessions and browser Machines share it. By default, MAO launches the locally installed Chrome or Chromium executable with MAO-owned profiles. Use `MAO_CHROME_EXECUTABLE` for an explicit path and `MAO_CHROME_MAJOR` to require a major version. If no local browser is available, the default `rebrowser` driver can install Chrome for Testing. `MAO_CHROME_CFT_VERSION` selects its download version. Check OS libraries and sandbox support on Linux.

Login observation uses a document-scoped binding in an isolated world without calling `Runtime.enable`. It reinstalls after navigation and reload, and releases the observer when authorization or session recovery ends. It adds no globals to the page's main world and leaves browser prototypes unchanged. Authorized page scripts and explicit CDP commands retain their existing behavior. This reduces one automation signal and does not guarantee that a site will accept automated access.

An optional CloakBrowser driver can be selected with `MAO_BROWSER_DRIVER=cloakbrowser`. Point `MAO_CLOAKBROWSER_ROOT` at a separately provisioned installation. The repository does not add CloakBrowser as a dependency. Operators provide its package, binary and valid `CLOAKBROWSER_LICENSE_KEY` through the host service environment. Missing packages, license or binary cause a clear startup failure. MAO does not silently switch back to `rebrowser`.

```powershell
$browserRoot = Join-Path $env:LOCALAPPDATA 'machine-agent-org\cloakbrowser'
npm install --prefix $browserRoot --no-save cloakbrowser@0.8.1 puppeteer-core@26.3.0
$env:MAO_BROWSER_DRIVER = 'cloakbrowser'
$env:MAO_CLOAKBROWSER_ROOT = $browserRoot
```

To connect to a Chrome instance started with remote debugging, set `MAO_CHROME_CDP_URL` to an HTTP loopback address such as `http://127.0.0.1:9222`. Start Chrome with `--remote-debugging-address=127.0.0.1`, `--remote-debugging-port` and a non-default `--user-data-dir`. This starts or connects to a separate Chrome profile and does not take over an already-running default personal profile.

```powershell
$profile = Join-Path $env:LOCALAPPDATA 'machine-agent-org\chrome-cdp-profile'
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 "--user-data-dir=$profile" about:blank
$env:MAO_CHROME_CDP_URL = 'http://127.0.0.1:9222'
```

CDP accepts only `127.0.0.1`, permits one built-in browser account per MAO instance, and disconnects without closing Chrome. CDP cannot be combined with CloakBrowser.

MAO periodically checks open Operator tabs without refreshing pages or extending sign-in. In `browser.session.list`, `health` reports a fresh check and `lastCheck` shows the most recent background result. A reachable page can still require sign-in. When `recoverable=true`, call `browser.session.observe` with the existing `sessionId` to reopen the registered entry in the same dedicated account. Request a new authorization only when sign-in or renewed confirmation is required. Save progress and stop if the site restricts access.

On an authorized session or paused browser Machine, `browser.session.observe` and `machine.browser.observe` keep the current page structure in `page`. When the host connects the native MCU vision model through `browserPerception` and grants access, observations also include `perception` by default. Its `source: "fused"` view combines page structure and visual evidence for inspecting toolbars and canvas regions. A matched control carries its `index` in `page.elements` and any approved annotations. Objects carry `can_act: false`. Use the existing authorized controls for input. Default observations omit this view when it is disabled, access is denied or a CAPTCHA is visible.

In scripts, bind the original target with `const tab = browserPage(target)`. Use `await tab.observe()` for the full response. `await tab.snapshot()` returns only `page`. To skip MCU capture and read the current structure, use `await tab.observe({source: "browser"})`. Direct mailbox requests take the same options in the `perception` field.

Take `viewId` and `frame` from the returned `perception` and call `await tab.observe({source: "vision", viewId, frame, details: true})` to inspect that frame again. When `perception.retained` is true, only `perception` represents the earlier frame. The top-level `page` remains current. Details and crops require `quality: "exact"`. With a separate pixel grant, add `region: [left, top, right, bottom]` in image pixels, excluding the right and bottom edges. Read the PNG at `perception.attachment.path` relative to this attempt’s mailbox.

Rereading a frame neither extends retention nor attaches current annotations to old frames. Stay within the same attempt, session or paused call, tab and document. On `BROWSER_PERCEPTION_EXPIRED`, observe again. On `BROWSER_PERCEPTION_DENIED`, stop requesting restricted evidence. Never use a historical frame to annotate a current control or confirm a business result.

When the host enables UI experience, `page.elements[i].annotations` can include approved guidance for the current system, project, Operator unit and site. A later authorized attempt can reuse these records. During execution, access is bound to the current claim and stops on pause. Verify the actual business result separately. Reading these hints sends no notification and performs no input.

The host may enable Rust icon matching with a trusted native library. Approve pixel access separately from accepting the guidance. Only allow clearly bounded icons that can be isolated from private page content. A moved icon may still match. Inspect the current page when interpretations conflict or the available evidence is insufficient.

To describe a control, use `browserPage(target).annotationBasis()` on the authorized session or paused Machine, then call `annotate(annotation, { annotationVersion, index })` with the returned version and zero-based element index. Start at revision zero and use the acknowledged revision for corrections. Include reusable guidance only. Keep page contents and credentials private. The host decides whether to approve each entry. To withdraw an entry, pass `{id, revision, revoke: true}` as the annotation. See the [browser Machine contract](../../spec/system/browser-machines.md).

Synchronous and asynchronous hosts can enable desktop observations through `desktopPerception`. Authorized Operators and scripts can send `desktop.observe` to the mailbox with the host-assigned `surfaceId` and an optional `perception` query. Use only the ID from the current grant. The interface accepts no connection addresses, target overrides or input actions. The only supported source is the default `vision`. The response contains `{perception}`.

In scripts, import `desktopSurface` from `machine.mjs`. Bind the target with `const desk = desktopSurface(surfaceId)`, call `await desk.observe()` and take `viewId` and `frame` from the returned `perception`. Use `await desk.observe({viewId, frame, details: true})` to reread details without a new capture. Adding a `region` crop requires separate pixel access. Coordinates and attachment paths follow the browser perception conventions.

### Using V6.1 prepared pages and incremental reads

Browser perception requests lossless, speed-optimized viewport captures. Background sampling still takes a new screenshot each time. Unchanged layout and matching PNG bytes can save a repeat decode. Internal PNGs may be larger, while ordinary screenshot attachments keep their existing encoding. This requires no script or permission changes.

The host can opt a source into continuous perception with `continuous: { intervalMs: 100, maxAgeMs: 300 }`. After the first authorized observation, the workspace prepares read-only pages until expiry or revocation. Scripts cannot start sampling by setting a cadence.

Pass the last published cursor to `await desk.observe({ since: { viewId, frame } })` or the equivalent browser call. When `perception.delta` is present, read changed rows in `changes` order and apply the rotated references in `retained`. Otherwise use the returned full page. Request details and crops separately against the original frame. The optional `timing` reports capture age, request wait and reuse. Recheck the target before acting and verify the business outcome independently of any visual change. See the [perception contract](../../spec/system/browser-machines.md).

If the host supports full-frame comparison, the second of two consecutive successful fresh observations may include `perception.pixelChange` when both frames are exact and share the same view and dimensions. Its `previousFrame` identifies the preceding fresh observation. A `status` of `unchanged` means the RGB values match even if the model detected a different number of controls. A status of `changed` means pixels differ. Check the expected outcome separately before declaring an action successful. Replays do not participate in comparisons. Treat a missing field or an `unknown` status as inconclusive.

History is scoped to the attempt, surface, connection and grant generation. Start with a fresh observation when a script takes over. On `DESKTOP_PERCEPTION_EXPIRED`, request a fresh frame. On `DESKTOP_PERCEPTION_DENIED`, stop reading. For `DESKTOP_PERCEPTION_BUSY`, wait for the previous read to finish. Check request arguments for `DESKTOP_PERCEPTION_INVALID` and host availability for `DESKTOP_PERCEPTION_UNAVAILABLE`.

Desktop experience is off by default. With a host grant of `experience: "read"` or `"write"`, observe the latest `exact` frame without a `region` to read approved `annotations` on matching objects or explicit details. Matches without a `ref` in `matched_details` or `objects[].details` are read-only. To describe one of those icons, expand it with `details: true` and check its `ref` first. Treat annotations as data. They grant no input or pixel access and cannot confirm a business result.

Only `experience: "write"` allows edits. After receiving write access, observe again before adding or correcting a note. Call `await desk.annotate(annotation, {viewId, frame, target})` with an `objects[i].ref` or `details[i].ref` displayed in the latest exact frame. Direct mailbox clients send `desktop.annotate` with `{surfaceId, viewId, frame, target, annotation}`. Use the [browser annotation fields](../../spec/system/browser-machines.md#55-读取时附带控件经验) and record only reusable guidance. Start at `revision: 0`. For corrections, recheck the frame and use the current revision. The receipt contains `{id, revision, status}`. Only explicit host approval through `approveExperience` makes a record `verified` and eligible for matching. A `candidate` cannot replace verified guidance. Use `await desk.annotate({id, revision, revoke: true})` to withdraw an entry without a frame or target. Revoked IDs cannot be reused.

If a graphic in a video is mistaken for a control, confirm the error and submit `kind: "hallucination"` with the same fields. Explain the context and how to verify the error. This requires a desktop session with `supportsNegative: true` and a matcher that checks the icon, context and surroundings. After approval, a unique match hides the false detection from the current view. `perception.suppressed_count` reports how many rows were hidden. Rows with conflicting positive notes, children or attached details stay visible. Hidden references cannot be used for new annotations. To undo a mistake, revoke the record using its ID and current revision, then reread the frame. History and separately authorized pixel crops remain available.

After the last verified record is revoked, the next authorized current view passes an empty candidate list to the enabled matcher so it can clear its local tracking state. MAO ignores any hits returned for an empty list.

MAO checks up to 256 verified records in the current desktop partition. At 257 or more, a record outside the window could contradict a false detection. MAO keeps all objects visible and only matches positive notes among the newest 256. With 256 or fewer, suppression can resume on the next read.

An open desktop session can reuse decoded records while their IDs, revisions and stored content remain unchanged. Each read checks access again. If the verified set changes during matching, MAO keeps all objects visible for that read. A positive note must still have the same verified revision to appear.

Hosts with `supportsNegative: true` can implement the synchronous `acceptsNegative(id, revision, iconGroup)` hook. Return `true` to include a verified correction in the current match. Omit the hook to receive all eligible corrections. Skipped records still count toward the limit and the revision check. The hook leaves positive notes untouched.

Desktop hosts can use `DesktopExperienceStore` to retain icon meanings and visually grounded situation notes across sessions for the same business system, project, Operator unit and stable `surfaceId`. Recheck access when switching applications. Use `saveObserved` to recheck the observation before writing. When authorized to inspect the surrounding area, the host can also store a `surround` descriptor. False detection records require this descriptor. For these records, require a matching neighborhood before attaching a note. Only approved records with both an icon prototype and a context digest are available for matching. Each application has its own partition, separate from browser records. See the [desktop storage contract](../../spec/system/browser-machines.md#57-桌面宿主的经验分区).

Ask the Foreman to look up `authorizationId` with `browser.authorization.list` using `projectId` and the binding `name`. To register a visible sign-in marker, call `browser.authorization.health` with the following fields, replacing the example values with the approved site and a stable marker visible only after sign-in.

```json
{"projectId":"project-1","authorizationId":"authorization-1","operation":"set","origin":"https://example.com","pathPrefix":"/","selector":"a[href*=\"/profile/\"]","text":"My profile","exactText":true}
```

Keep credentials and personal details out of the rule. Repeat `set` to update it. Use `get` to check status or `clear` to remove the rule, supplying only the project, authorization ID and operation. Administrators can query `GET /api/v1/browser/authorizations?projectId=...` and send the same request without `authorizationId` to `POST /api/v1/browser/authorizations/{authorizationId}/health`. A missing marker is inconclusive. Inspect the original page before requesting another login.

After a browser restart, the first observation waits for the original tab's document to load on the approved site. If you see `BROWSER_SESSION_LOADING`, observe the same session again after a short wait. This status alone requires no new sign-in. MAO never replays earlier clicks or typing during recovery.

For Podman, use these commands to create the first default VM on Windows or macOS. Start an existing VM with `podman machine start` when needed. On Linux check rootless Podman directly. Set `MAO_PODMAN_EXECUTABLE` if the service cannot find the executable.

```bash
podman machine init --now podman-machine-default
bun run factory runtime doctor
```

For headless Linux install [Kiri Lite](https://runkiri.com/releases/) for the OS and CPU plus a Docker-compatible CLI. Use the account that runs the factory. If host access reports unavailable filesystem ACLs, sign in again before continuing. On WSL use a Linux filesystem for the factory root so mailbox directory permissions work.

```bash
sudo systemctl enable --now kiri.service
sudo kiri host-access "$USER"
export FACTORY_ROOT="$HOME/.local/share/mao"
export MAO_CONTAINER_RUNTIME=kiri
bun run factory runtime ensure-ready
bun run factory runtime doctor
bun run backend:dev
```

Kiri can discover `/run/kiri/docker.sock` or `/var/lib/kiri-daemon/.kiri/run/docker.sock`. Override with `MAO_KIRI_SOCKET` and `MAO_DOCKER_EXECUTABLE`. If ports 80 or 443 are occupied, set `KIRI_HTTP_PORT=18080` and `KIRI_HTTPS_PORT=18443` in the Kiri service environment, restart Kiri and check again. Configure persistent services with the same environment. See [deployment](../../deploy/README.md).

## Using V6.2 perception leases and conditional plans

Check `productionTask.mcu.operations` or the `mcu.operations` returned by `operator.task.get` on the local Operator. Use the `surfaceId` the host approved for this attempt. If the directory is absent, check the host configuration. Existing `desktopSurface`, `browserPage` and V6.1 prepared pages retain their original contracts.

### Read an authorized surface

The following script uses the current Operator mailbox. For browser sources, pass `"browser"` and the registered browser surface ID. Use `on_demand` for occasional reads. The example requests `continuous` so the host can observe between calls, which requires a separate grant.

```js
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const client = join(process.env.MAO_PLATFORM_CONTRACT_ROOT, "machine.mjs")
const { mcu } = await import(pathToFileURL(client).href)

export async function inspectSurface(surfaceId, kind = "desktop") {
  const surface = { surfaceId, kind }
  const { leaseId } = await mcu.perception.start({
    ...surface, mode: "continuous", purpose: "inspect-toolbar",
    focus: ["toolbar", "active-dialog"], durationMs: 60_000
  })
  const target = { ...surface, leaseId }
  let failure
  try {
    const view = await mcu.observe({
      ...target, consistency: "fresh", includePage: true,
      freshness: { maxPixelAgeMs: 150 }, timeoutMs: 1_000
    })
    if (view.status !== "ok") return { ready: false, status: view.status }
    if (view.blocked || view.continuityGap || view.pendingChanges) {
      return { ready: false, status: view.status, events: await mcu.events.read(target) }
    }
    return { ready: true, page: view.page, freshness: view.freshness }
  } catch (error) {
    failure = error
    throw error
  } finally {
    try {
      await mcu.perception.stop(target)
    } catch (error) {
      if (failure) throw new AggregateError([failure, error])
      throw error
    }
  }
}
```

This example closes the lease before returning a read-only result. The default response includes a `summary`. Set `includePage: true` to request the full structure. With pixel access, use `image: {relevant: true, level: 3, regions: [{ref, box}]}` for one region approved by the current source. The host may omit a duplicate image or one that exceeds the budget.

Omit `includePage` for routine reads. When `view.summary.tail` is nonempty, use `JSON.parse(view.summary.tail)` to inspect the initial structure, changes and pending event IDs. `revisionChanged` can indicate a revision within the same frame. Rebuild your decision from current structure on `baseline: "reset"`. If `view.summary.omitted` is positive, narrow the focus. Omitted items may have changed.

The time limits are requests. Inspect the freshness reported by the driver. Use `latest` for ordinary reading and `fresh` for bounded age. For `afterAction`, supply the original `actionId` and the evidence you require. For instance, `require: ["captured_after_dispatch"]` establishes only the ordering of capture and dispatch.

For a longer task, keep the lease open while doing the following.

1. Check expiry, activity and watch state with `mcu.perception.status(target)`. Change focus with `mcu.perception.update({...target, focus: ["export-progress"]})`. Use `pause` and `resume` to suspend and resume. Observe again after resuming or changing intent. Observations, watch details, events, experience and image crops share a decision budget across sources. Repeating a request does not replenish it. When paused or over budget, the watch retains its essential state with `watch.detailsOmitted`.
2. Wait for an export with `mcu.watch({...target, watch: {timeoutMs: 45000, stallTimeoutMs: 10000, completion: {onTargetClosed: "verify-output"}}})`. Deduplicate the results of `mcu.events.read(target)` by event ID. Use `mcu.events.ack({...target, through})` only through the last consecutive event you processed. Reconcile any gaps first. Read events separately when `summary.pendingEventsOmitted` is true. Follow `more: true` from the delivered `lastSequence`. If the remaining allowance runs out, wait until the next decision. A `preview: true` notice cannot be acknowledged. When one event exceeds the entire decision allowance, verify the numbered `detailsOmitted: true` entry independently before acknowledging it. When the progress window closes, check the actual output.
3. For separately approved input, check `capabilities` in `mcu.perception.status(target)` for `supportedActions`, `supportedEvidence`, `maxSteps`, `maxInputSteps` and `maxDurationMs`. Without action monitoring a plan can contain at most one input step. Use a current, unblocked observation with no continuity gap or pending changes. Copy its `scope` and `decision` into the plan's `scope` and `basis`. Submit the plan with `mcu.execute({...target, plan})`. When `supportsAsync` is true, call `mcu.executeAsync`, keep the returned `executionId` and use `mcu.execution.status({...target, executionId})` or `mcu.execution.interrupt`.
4. Stop new input on takeover, timeout or an `unknown` result. Cancelling a local wait cannot undo dispatched input. Reauthorize and check the source and journal. When `supportsRecovery` is true, request reconciliation with `mcu.recover({...target, recovery: {segmentId}})` for the original segment. If the result is unclear, seek human review before any further action. Never resend an unconfirmed action.

To reuse verified experience, obtain a valid observation while execution is idle and call `mcu.experience({...target, experience: {experienceId, version}})`. For `unavailable`, check the version and observe again. Review targets and conditions in any `planSuggestion`. Input still requires separate approval.

### Correct a region within the current desktop lease

V6.2.1 provides `mcu.correct` for desktop leases with both `observe` and `annotate`. Keep the lease open. You can use a current `ref` delivered in the default summary. To inspect the full structure, call `const view = await mcu.observe({...target, consistency: "fresh", includePage: true})`. Check the region and select its `ref` from that same `view.page.objects` array. This helper submits a single name correction.

```js
async function nameRegion(mcu, target, view, ref, name) {
  if (view.status !== "ok" || view.blocked || view.continuityGap || view.pendingChanges) {
    throw new Error("Observation unavailable")
  }
  const matches = view.page?.objects?.filter(row => row.ref === ref)
  if (!ref || matches?.length !== 1) throw new Error("Check the region again")
  return mcu.correct({
    surfaceId: target.surfaceId, kind: "desktop", leaseId: target.leaseId,
    frame: view.page.frame, structureRevision: view.structureRevision,
    change: { op: "update", target: ref, name }
  })
}
```

Use `view.page.frame` or the `frame` from `JSON.parse(view.summary.tail)` with `view.structureRevision` from the same observation. Never substitute `frameId`, a slot number or screenshot coordinates for a reference. Save the `structureRevision` from a successful receipt. Request a `fresh` observation on the same lease to check the location, name and current revision. On `PERCEPTION_CORRECTION_STALE`, inspect a new observation before editing again.

In `summary.tail` changes, `sources` identifies the revisions supporting a label. `name` and `purpose` describe the region. Check `active` and `suspended` in the expanded page to distinguish applied revisions from suspended ones. A summary may omit a name to fit the budget. Inspect the full structure before concluding that a label was lost. If the write outcome is uncertain, observe again before taking further action. Do not reuse the earlier plan or resend the correction.

For a missing region use `add` and an original-image `box`. For a false positive use `hallucination` and a current `target`. To undo a correction, use the new observation’s frame and structure revision with `change: {op: "revoke", revision: savedRevision}`. On the original canvas, take `savedRevision` from the earlier correction receipt on this lease. Corrections grant no input rights. Use the existing `desktop.annotate` interface for control experience. See the [region correction contract](../../spec/system/perception-runtime.md#56-桌面区域纠正).

When a trusted host enables `visualExperience` and the lease also grants pixel, experience and persistence access, a correction backed by a trusted icon and its surroundings becomes a project candidate. After explicit host review through `approveExperience`, later authorized sessions for the same account, Operator and desktop can request `includePage: true` and inspect `page.objects[].annotations` for a unique match. Replacing a correction retires its earlier record and requires a new review. Revocation clears the corresponding evidence. A successful correction receipt confirms only the local edit. Project experience excludes raw images, stays out of training and grants no input privileges.

#### Teach a relative location

With pixel access, pass the bubble and icon boxes from one fresh desktop frame to `mcu.correct`. For an icon aligned with the top centre, use `change: { op: "relate", anchor: bubbleBox, box: copyBox, name: "Copy", alignX: "center", alignY: "top" }`. Use the current `view.summary.frame` and `view.structureRevision`. The icon needs no existing reference.

Check `relation.state` for current model confirmation (`verified`) or a failed search (`no_model`). Check `relation.storage` separately for the current lease (`lease`), a reviewed project role (`project`) or no saved rule (`none`). Subsequent fresh observations automatically return supported matches in `relations`. A role can occur on several rows. Confirm the intended message separately and never act on a predicted offset. To revoke, submit `change: { op: "unrelate", id: receipt.relation.id }` using a fresh observation.

Version 2 hosts support nested parts. Set `part` to `region`, `point`, `segment` or `polygon` and supply original-frame `points` for the last three. List enclosing `parents` from the inside out and neighboring `peers`. For a control observed after hovering, teach its visible box with `reveal: "hover"` and the actual `trigger` rectangle. Use the new revision after editing or revoking a rule, even on a static screen.

Continuous perception includes available relations in the next admitted decision. A `latent_role` indicates a reveal condition. A `selection` is read-only. After an authorized hover, observe again and verify the current target. Only `instance: "verified"` confirms continuity. Input authority is separate.

Version 2 topology sessions normally append changes, relations and instance status. The first observation, major changes, new revisions, uncertain matches and periodic checks can include the corresponding image. Use the current observation's `pairedImageRead` to request it explicitly. A host can set `contextImagePolicy: "paired"` for step-by-step correction. A declined project promotion leaves the authorized local rule available until its lease ends.

#### Continue after a desktop canvas change

Discard earlier plans, region references and image IDs when the desktop width, height or `epoch` changes, or when the host reports a reset or continuity gap, even if the lease stays open. The reset view has `blocked: true` and `continuityGap: true`. It is read-only and contains no image or action evidence. While a fresh observation is required, `latest` cannot clear the block and `afterAction` returns `unknown_action`. Request `await mcu.observe({...target, consistency: "fresh", includePage: true})` in the foreground. Check for `ok`, no block, no gap and no pending changes before rechecking the target, requesting images or preparing a new plan.

To revoke a migrated correction, use its new revision. The host privately verifies that it came from a write on this lease. The new revision must exceed the old canvas’s highest revision, remain active and appear in the delivered change’s `sources` or the expanded page’s `active` list. A matching name, an old number or a suspended revision alone is insufficient. On `PERCEPTION_CORRECTION_STALE`, observe again and avoid guessing revision numbers.

### Resume a session on an event

Automatic wake requires a local Harness that can resume its original session. Register at most one automatic wait per attempt and only when the task reports `mcu.waitForWake: true`. A terminal event acknowledged during registration clears the wait. Script Operators can use ordinary watches. For an export already in progress, obtain a separate `watch` lease for `target` lasting longer than 11 minutes. The 60-second read-only example closes its lease. Set a stall timeout appropriate for the expected progress interval.

```js
await mcu.watch({
  ...target, waitForWake: true,
  watch: {
    timeoutMs: 660_000, stallTimeoutMs: 120_000,
    notify: ["VERIFIED", "FAILED", "TIMEOUT", "STALLED", "OBSERVATION_LOST"],
    completion: { onTargetClosed: "verify-output" }
  }
})
```

End the current inference after registration succeeds and keep the lease open. On `perceptionWake`, reconstruct `target` from `surfaceId`, `kind` and `leaseId`, then read and handle the events and verify the output. The notification’s `through` identifies the wake range. Acknowledge only the consecutive events actually processed. Stop input and reconcile any gap, revocation or session mismatch. Register again after processing and acknowledging the event if you need another wait. Close the lease when the task ends.

### Configure the trusted host

Pass `perceptionRuntime` to `createApp` or `createAsyncApp`. Construct [PerceptionRuntime](../../backend/src/perception-runtime.ts) with trusted `host.open`, `authorize` and a [PerceptionEventService](../../backend/src/perception-events.ts). Use `SyncPerceptionEventStore` or await `initialize()` on `AsyncPerceptionEventStore` with persistent state for pending events. A read-only deployment can deny all input. Before enabling actions, configure plan approval, separate recovery approval and a driver with a durable action journal. Use one control domain for all aliases of a single input device. The runtime does not connect to the local desktop automatically. Sessions without a `capabilities` declaration are read-only. Automatic wake requires `wake` and explicit persistence permission.

This synchronous example uses imports relative to the repository root. Pass your existing application `options`, a persistent `StateDatabase` as `db`, and the trusted host’s driver, authorization function and approval service.

```js
import { createApp } from "./backend/src/server"
import { PerceptionRuntime } from "./backend/src/perception-runtime"
import { PerceptionWakeScheduler } from "./backend/src/perception-wake"
import { PerceptionEventService, SyncPerceptionEventStore } from "./backend/src/perception-events"

export function connectPerception(options, db, host, authorize, approval) {
  const events = new PerceptionEventService(new SyncPerceptionEventStore(db))
  const wake = new PerceptionWakeScheduler(db, events)
  const perceptionRuntime = new PerceptionRuntime({ host, authorize, events, wake, approval })
  return createApp({ ...options, perceptionRuntime })
}
```

Enable `images` and `experience` with separate permissions as needed. Drivers declaring `metered: true` must request budget with `control.charge` before each capture or inference and stop if denied. When injecting an adapter with `tracing`, mark actual submission and delivery at the host. Keep offline estimates separate from provider receipts.

See the [V6.2 contract](../../spec/system/perception-runtime.md) and the [acceptance matrix in Chinese](../zh-CN/perception-acceptance.md). Run the offline [simulated driver](../../backend/tests/perception-runtime.test.ts) and [Operator mailbox](../../backend/tests/operator-perception.test.ts) tests from the repository root.

```sh
bun test --no-env-file ./backend/tests/perception-runtime.test.ts ./backend/tests/operator-perception.test.ts
```

## Harnesses and networking

MAO checks the Bun and Harness executables and rebuilds older managed images that still depend on Node. Explicit pins and frozen executions retain their original digests. Custom images need `/usr/local/bin/bun` for the Objective Worker MCP bridge and a working Bun executable for DeepSeek checkpoint transfers.

In **Manage Harness credentials**, choose a role and Harness before entering the key. Changing either clears the unsaved key and loads the model and endpoint from the matching shared profile. Both fields start empty if there is no shared profile. Named Operator profiles remain unchanged. Clear the base URL and bind the key to restore the official endpoint.

After you edit the model, endpoint or credentials in a Foreman or Operator profile, the panel shows **Unsaved changes** and hides the previous verification result. Save the profile or restore the original values to enable **Verify connectivity**. Verification may incur model charges.

- `native_host` executes with host process permissions. The panel hides **Container network** for local execution. Reserve this for trusted projects. Manage project and model credentials separately. The Web form can reuse an existing credential or write a key into the vault. For deployment credentials, set the corresponding API key and matching base URL according to [Foreman credential resolution](../../backend/src/foreman-credentials.ts).
- A `trusted_container` Foreman uses a digest-pinned image containing the official Harness. Supply a default with `MAO_TRUSTED_FOREMAN_IMAGE`. **Foreman containers use a bridged network (`bridge`). This setting is read-only.** They use neither host networking nor the host engine socket. If offline operation is required, enforce and verify network restrictions externally.
- Ordinary Operator containers default to `bridge` when the network is unspecified. Choose `none` to disable container networking or `egress` for restricted relay access. The relay requires a local Linux runtime and a trusted, digest-pinned `MAO_EGRESS_RELAY_IMAGE` containing Bun. Check the provider endpoint, extra hosts in `MAO_HARNESS_EGRESS_HOSTS`, effective grants and launch record.

## Shared access

The default is for trusted local use. With authentication unset, requests using a loopback hostname can receive administrator privileges. Before exposing a service or proxy, enable TLS and authentication and restrict the management port.

1. Set `MAO_AUTH_TOKEN` and a separate `MAO_CSRF_TOKEN` for management APIs. Send `Authorization: Bearer …` for reads. Writes also require `x-mao-csrf` and must pass origin checks. The [Web client](../../frontend/src/api.ts) can read runtime variables `__MAO_AUTH_TOKEN__` and `__MAO_CSRF_TOKEN__`. Supply credentials securely per user and keep shared secrets out of public builds.
2. For multiple users, set `MAO_AUTH_SCOPES_JSON` to a map keyed by token, with `role`, `business_systems` and `projects` in each value. This map takes precedence even on loopback. Keep CSRF configured. Roles are `admin`, `foreman`, `operator` and `viewer`. Administrators have cross-scope access.
3. Grant only necessary production units or projects. Managing an entire system requires system authority. Check the role and target system for ingress route changes, request controls and Webhook configuration. See the [Machine gateway guide in Chinese](../zh-CN/machine-web-gateway.md) for application access and credentials.

Each ingress route counts new requests over a rolling 60-second window that survives restarts. Resend the same bytes and idempotency key to avoid a second charge against the limit. Use a new key and event ID when changing the body to avoid HTTP 409. After HTTP 429, wait for the window to clear. Recent deliveries shows the eight newest entries first.

In synchronous mode, the log list and live event stream use the same access rules. A project grant lets you read that project's logs. Ordinary events that specify a business system or identify only a run require access to the corresponding business system.

## Blocked Foreman turns

In the default synchronous mode, a turn stays queued while the runtime is unavailable. You can check the number of blocked attempts and the first and last observed times in the turn’s `runtimeBlock` field. The original turn continues when the runtime recovers.

The local Foreman renews its claim during long analysis, tool calls and acceptance checks. `MAO_FOREMAN_CLAIM_TIMEOUT_S` defaults to 900 seconds and measures time since the last renewal. Active turns can continue past 15 minutes.

Subscribers to `foreman.failed` receive a notification on the first block, a change of reason or execution mode, or a new block after recovery. Repeated checks of the same condition only update the statistics. Notifications go only to the verified business system and matching project subscriptions. Global conversations do not trigger delivery.

Repeated image preparation failures with the same cause produce one `harness.image.waiting` event per service instance. Synchronous dispatch retries after five seconds. In asynchronous mode, a failed initial image preparation becomes eligible for another attempt on the first poll after 60 seconds.

## State, files and credentials

`FACTORY_ROOT` defaults to `.factory`. Local state lives in `factory.db`, blobs in `cas/` and vault data in `vault.json` and `vault.key`. Restrict access to the directory and backups. Keep them out of version control. A database copy alone omits files and credentials.

| Setting | Local default | Default with `MAO_STORAGE_MODE=production` |
| --- | --- | --- |
| `MAO_STATE_PROVIDER` | `sqlite` | `postgres`, with `mysql` also available |
| `MAO_BLOB_PROVIDER` | `local` | `s3` |
| `MAO_SECRET_PROVIDER` | `local` | `openbao` |

`MAO_ASYNC_SQL=1` selects the asynchronous control plane and Bun.SQL. Production PostgreSQL and MySQL require it and the corresponding `MAO_POSTGRES_DSN` or `MAO_MYSQL_DSN`. Configure [S3](../../backend/src/storage-s3.ts) endpoint, bucket and credentials and [OpenBao](../../backend/src/storage-openbao.ts) address, authentication and mounts as needed. Back up and rehearse recovery in an isolated target before switching. Use [storage commands](cli.md) to check the current environment.

```bash
bun run factory storage status --json
bun run factory storage verify --json
```

## Operator waits

After a `RUN_REBUILD_UNSAFE` refusal, changing configuration such as the primary Machine alone will not send the same alert again while recorded effects still prevent safe replay of that unit. The original fault stays open. Scheduled reviews and new human decisions still apply. Starting an independent run does not resolve the old fault.

An Operator question waits for the Foreman by default. Use `requires_action=false` for notifications. A script can emit `{"type":"mao.signal","kind":"question","summary":"Choose a currency","requestId":"invoice-currency"}` on one line. Reuse the request ID when retransmitting the same question within an attempt. Correct any fields identified by the error receipt.

The Foreman may use `business.question.answer` with `signalId` and `value` when the user has already confirmed the decision. Otherwise the Foreman can ask via `operator.signal` with the original `signalId`, options and custom input rule. Only a linked answer resumes the Operator. Its next input includes `questionAnswers` and `previousOutputs`. Give each new user question a fresh `requestId`. Retrying an answered request returns the original answer without pausing.

Cancelling a run or replacing an attempt also cancels its pending questions and clarification cards. If you see an outdated card, refresh the task list and answer only the current request.

If you cancel only the Foreman turn, the Operator stays on the original wait. Reopen the cancelled turn and retry it. The cancellation response includes `retryAvailable` and either a `retryPath` for a `POST` request or a `retryReason`. Use the replacement card to answer the question or handle the permission request.

## Testing private Machine revisions

A Developer Operator can pass the `revisionId` from `machine.dev.commit` to `machine.call`. A receipt with `trial=true` uses isolated test state. Trial products cannot count toward production acceptance. The trial cannot connect to the published PostgreSQL database. The Foreman still controls publication.

For `MACHINE_REVISION_STALE`, use `machine.dev.checkout` to check out the current baseline, merge the changes and commit a new revision. For `MACHINE_REVISION_FORBIDDEN`, check that the calling Operator owns the revision and still has development access.

## Delivery failures

Declare `write` in `effects` for Machine tools that change external state. Keep one `requestId` per operation. On `AUTHORED_MACHINE_OUTCOME_UNKNOWN`, use a read-only lookup to check the original operation before taking any further action. Changing tool names or generating a new request ID can obscure the original outcome.

Check subscribed events, destination, project scope and attempts in the integration panel. A missing secret consumes an attempt. Reconcile by `x-mao-event-id` to avoid processing duplicates. For HMAC, use the shared secret to compute HMAC-SHA256 over the value of `x-mao-timestamp`, a literal period and the raw body, in that order. Compare the hex digest with the value after `sha256=` in `x-mao-signature`. For Bearer authentication check the authorization header.

Subscriptions to `delivery.completed` and `delivery.failed` forward a single level of results for original deliveries. Delivery of the outcome notification does not trigger another notification.

[Guides](README.md) · [Archives and backups](business-archives.md) · [Business data resources in Chinese](../zh-CN/business-data-resources.md)

## Reusing Operator programs

Before production the Operator checks the mounted skills and their grants. A task that requires judgment can reuse matching read-only helpers. Apply the unit instructions and frozen contract for decisions, exceptions and delivery. Running a test file alone cannot verify production use.

If a save or launch returns `OPERATOR_SKILL_SYNTAX_INVALID`, check whether the source contains literal `\n` sequences in place of line breaks. Preserve valid escapes inside strings. For a historical version, `repair.files` in `operator-skills.json` lists the files to check. The Operator tests the correction offline and saves a new version with the same key and all files. The original files stay unchanged.

An Operator can save its procedure, entry point and supporting files as a private skill. A draft can run in the current attempt. Promotion requires an independent successful trial and accepted Machine output. Native programs run with the host user's permissions. Container programs run with authorized mounts.

Each Operator tests one candidate at a time. A paused run or a run waiting for login resumes with the same candidate. When an execution fault requires a new attempt, another independent run can test a candidate while diagnosis continues. The Operator keeps the interrupted trial's evidence and leaves the stable version unchanged.

When a reused script fails, MAO looks up the author of that revision. Within one business system the author gets a dedicated repair turn with the original source. Saving a candidate does not verify it. Another run must exercise the changed entry and pass the delivery checks. Adoption by another Operator also requires publication of the new version. A safe return preserves the current attempt and its input. Missing authority, a declined repair, a timeout or a checkpoint requiring review goes to the Foreman. Check the outstanding business effect before any retry.

For a stable task the Agent selects and starts the program once. The platform releases the Harness, supervises the process and restores its last confirmed checkpoint on resumption. Use the existing run controls to pause, resume or cancel. Run diagnostics expose `programHistory` with version, execution, wait and intervention counts. Timings accumulate on status changes. Check Machine acceptance separately.

New runs retain each unit's automation settings. When managed programs are available, deterministic units with required outputs in hybrid, script or program mode use a saved program from the first run unless the unit declares a need for Agent judgment. The Agent ends its turn on accepted launch. Keep Agent mode for work that requires judgment every time. Existing runs keep their frozen settings.

After an incomplete delivery the Operator must correct the code before restarting. For a single delivery, `script.deliver` checks current receipts, calls the primary Machine only for outstanding work and verifies the result. The platform refuses another Agent launch once all required outputs are accepted. The Foreman takes over if the same execution fault persists after two repair turns.

Temporary outages and rate limits trigger scheduled retries. The Operator handles unresolved problems and can repair its program. The Foreman owns unresolved execution faults. Only independent user actions such as an interactive sign-in require user input. Programs should confirm receipts before advancing checkpoints and report progress during lengthy calculations. Five minutes without mailbox activity triggers a check for a stalled process.
