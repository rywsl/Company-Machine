# Bun control plane

Start from the [repository root](../README.md) with `bun run backend:dev`. [The process specification](../spec/system/daemon.md) defines the listeners, SQL modes and readiness responses. The default state directory is `.factory`. Set `FACTORY_ROOT` consistently across services and commands. The Web build is served from `frontend/dist` unless `MAO_WEB_DIST` selects another directory.

| Task | Entry point | Contract |
| --- | --- | --- |
| Select a server | [index.ts](src/index.ts), [server.ts](src/server.ts), [async-server.ts](src/async-server.ts) | [Storage](../spec/system/backends.md) |
| Inspect commands | [cli.ts](src/cli.ts), [station-cli.ts](src/station-cli.ts) | [CLI guide](../docs/en/cli.md) |
| Review execution and product ownership | [operator.ts](src/operator.ts), [harness.ts](src/harness.ts) | [Business authority](../spec/system/business-authority.md) |
| Connect external systems | [ingress.ts](src/ingress.ts), [delivery-webhooks.ts](src/delivery-webhooks.ts) | [Inbound](../spec/system/ingress.md) and [outbound](../spec/system/egress.md) |
| Check a Registry | [MRL](mrl/index.ts) | [Factory profile](../spec/mrl/factory-profile.md) |

Run `bun run docs:check` to validate active documentation and `bun run verify:bun` for the full gate. The [testing specification](../spec/system/testing.md) lists the acceptance suites. Runtime setup and external validation are covered in the [operations guide](../docs/en/runtime.md).
