# Deploy a Web Machine gateway

[Guides](README.md) · [Management access and authentication](runtime.md) · [Gateway implementation](../../backend/src/machine-web-gateway.ts)

## Publish an application

Open **Settings → Runtime environment → Machine app gateway**. Bun listens on the MAO host and forwards requests. Newly started Web Machines use the saved runtime. Changing it leaves running applications in place.

If MAO cannot confirm that a previous instance stopped, it keeps the working directory, pauses new launches for that Machine and asks Foreman to investigate. Restore access to the original host or container engine and keep the records under `machine-web-instances` intact. MAO rechecks cleanup automatically before restoring the approved release. Other applications can continue running.

1. Bind the HTTP service inside the container to `0.0.0.0` and set `internalPort` in `machine.web.json`.
2. Choose **Port mapping** for a dedicated port serving the app at `/`. Under **Path mapping**, configure a shared port and assign a path such as `/orders` to the management port, shared port or both. The views show the corresponding addresses. Switching views preserves both mappings.
3. Submit the change for approval by Foreman or an administrator. Published applications switch once the candidate configuration is ready. In an execution turn, Foreman can use `machine.dev.request` and `machine.dev.decide`. Changing the shared port with `machine.gateway.settings.configure` requires a factory-wide execution turn. Use `machine.gateway.settings.get` to confirm the active addresses and status.

With management port 3000, shared port 8080 and dedicated port 9101, the three local addresses are

~~~text
http://127.0.0.1:3000/orders/
http://127.0.0.1:8080/orders/
http://127.0.0.1:9101/
~~~

## Control a published instance

As Foreman, read `generation`, `desired` and `observed` through `machine.instance.inspect`. Call `machine.instance.stop`, `machine.instance.start` or `machine.instance.restart` with the same system and Machine IDs, a unique `requestId` and the last generation as `expectedGeneration`. Reuse those values if the reply is lost. Check `observed` to confirm completion.

After a manual stop, the approved address stays reserved and returns 503 across MAO restarts. Explicitly start or restart the instance before publishing again. Keep the original host's exit records intact while the status is `reconciling`.

## Custom readiness checks

Use `healthPath` for the final health check. If a document and its tools must be ready first, add `"healthProbes":{"document":"/ready/document","tools":"/ready/tools"}` to `machine.web.json`. Each path should be read-only and return 2xx when ready.

1. As Foreman, call `machine.policy.validate` with `systemId`, `machineId` and `commit` to read `lifecycle.baseRef` and `available`.
2. Set `lifecycle.mode` to `custom`, copy the returned `baseRef` and put the following source in `lifecycle.mrl`. Use `machine.policy.simulate` with `frame={"stage":"check_tools","outcome":"unknown"}` to preview failure handling without launching the service.
3. Save the approved commit and policy with `machine.policy.draft`. Review `machine.policy.diff` and send the draft's commit and policy revision to `machine.policy.publish`. A current route approval is required. Inspect the release with `machine.policy.explain`. Use `machine.policy.rollback` with `releaseId` to restore code and policy together.

```text
module orders.
rel step(stage:string, hook:string, target:string, seconds:int).
step("attached","document","check_tools",10).
step("check_tools","tools","probe",5).
```

Set `lifecycle={"mode":"default"}` to return to the default check.

## Browser and API access

Each Machine gets a separate browser origin such as `http://m-<digest>.localhost:3000`. Reference scripts, styles and APIs from `/`. Deep links on management and shared ports keep the public path in the address bar. The app receives the path without the prefix and retains the query string. Browser navigation on a dedicated port redirects to the isolated origin.

Direct API requests through a mapped path carry `X-Forwarded-Prefix`, `X-Forwarded-Host` and `X-Forwarded-Proto`. Management and shared paths display only safe response types inline and serve others as attachments. Executable pages and app cookies belong on the isolated origin. HTTP request and response streaming, SSE and WebSocket are supported.

- **Machine-managed access.** Send `X-Machine-Authorization: Bearer <token>` with the Machine’s own credential on management or shared paths. The gateway maps it to `Authorization`. The isolated origin accepts normal `Authorization` and cookies.
- **Platform token.** Generate the visitor token in Settings. The browser prompts for it on first access. API clients use `Authorization: Bearer <token>` or `X-Machine-Token`. Rotating the token immediately invalidates the old token and sessions.

## Production with Nginx

Enable management authentication before exposing the proxy. Bind Bun listeners to loopback. Use separate hostnames for management, the shared endpoint and individual Machines. Place the wildcard application domain on a separate site and configure DNS and TLS. For mutually untrusted apps, use a domain with public suffix isolation to limit cross-site domain cookies and storage.

~~~text
HOST=127.0.0.1
MAO_MACHINE_MANAGEMENT_ORIGIN=https://work.example.com
MAO_MACHINE_APPS_ORIGIN=https://apps.example.net
MAO_MACHINE_ORIGIN_TEMPLATE=https://{machine}.apps.example.net
~~~

Place the following in the Nginx `http` block. Replace the hosts, listen addresses and certificate and key paths. Both servers forward to the Bun management port. Preserve `Host` so Bun can enforce approved routes. To expose a dedicated port, reuse the application server’s domain, TLS and proxy settings, listen on the approved port on the public IP and forward to that same port on loopback.

~~~nginx
map $http_upgrade $machine_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name work.example.com;
    ssl_certificate     /etc/nginx/tls/work.pem;
    ssl_certificate_key /etc/nginx/tls/work.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}

server {
    listen 443 ssl;
    server_name apps.example.net *.apps.example.net;
    ssl_certificate     /etc/nginx/tls/apps.pem;
    ssl_certificate_key /etc/nginx/tls/apps.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $machine_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
    }
}
~~~

Run `nginx -t` before reloading Nginx. Enable, change or disable the shared port in Settings. Conflicts leave the current listener intact. Disabling the port stops shared routes and browser origins that rely solely on them. Origins mounted on the management port remain available.

If the saved port is occupied at startup, Settings still shows the pending port and failure reason. The gateway retries at intervals of up to 60 seconds. Approved paths return HTTP 503 until the application recovers.
