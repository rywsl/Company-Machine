import { randomUuid } from "./legacy/foundation";
import { launchEgressRelay } from "../runtime/egress-relay";
import { resolveKiriClient } from "../runtime/kiri";
import { resolvePodmanExecutable, runCommand } from "../runtime/podman";
import { selectedContainerProvider } from "../runtime/selected";
import { getActivePlatformSettings } from "./platform-settings";
import type { EgressPlan } from "./legacy/egress";
import type { startEgressForwarder } from "./legacy/egress-forwarder";
import type { OperatorSandboxGrant } from "./runtime-revisions";

const domain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export class HarnessEgressUnavailable extends Error {
  constructor() {
    super("Harness egress requires a local Linux runtime and a pinned MAO_EGRESS_RELAY_IMAGE");
  }
}

export function operatorStartupPermission(error: unknown, context: {
  image?: string;
  network?: string;
  baseUrl?: string;
  grant?: OperatorSandboxGrant;
}) {
  if (!(error instanceof HarnessEgressUnavailable) || !context.image || !context.baseUrl
      || (context.grant?.network ?? context.network) !== "egress") return;
  let modelHost: string;
  try { modelHost = harnessEgressPlan(context.baseUrl, "").allow[0].host; }
  catch { return; }
  return {
    kind: "permission_request",
    severity: "blocking",
    summary: "Operator 请求模型连接所需的容器出网权限",
    detail: `${error.message}。当前配置的模型端点主机为 ${modelHost}。bridge 允许访问该端点及容器网络中的其他目的地。`,
    requiredResource: "sandbox-network",
    requestedAction: "核对运行环境和模型连接方式。若当前部署只能使用桥接网络，请评估是否通过现有权限操作为此 Operator 授予 bridge 并恢复当前工位。",
    permissionRequest: { network: "bridge" },
    requiresAction: true,
  } as const;
}

export function harnessEgressPlan(baseUrl: string, configured: string, scope?: "base-url"): EgressPlan {
  if (scope === "base-url" && !/^https:\/\//i.test(baseUrl)) throw new Error("Fixed Harness egress requires an HTTPS Base URL");
  const allowed = new Set<string>();
  if (baseUrl) {
    const base = new URL(baseUrl);
    if ((base.protocol !== "https:" && base.protocol !== "http:") || base.username || base.password || base.port) {
      throw new Error("Harness egress Base URL must use a standard HTTP(S) port without user information");
    }
    allowed.add(base.hostname.replace(/\.$/, ""));
  }
  for (const value of (scope === "base-url" ? "" : configured).split(",")) {
    const host = value.trim().toLowerCase().replace(/\.$/, "");
    if (host) allowed.add(host);
  }
  if (allowed.size === 0 || [...allowed].some((host) => host.length > 253 || !domain.test(host))) {
    throw new Error("Harness egress requires an exact Base URL host or MAO_HARNESS_EGRESS_HOSTS");
  }
  return {
    station: "harness", policy: "harness", network: "egress", monitored: false, onUnlisted: "deny",
    allow: [...allowed].sort().map((host) => ({ tier: "providers", host, methods: ["*"] })),
    ...(scope === "base-url" ? { httpsOnly: true as const } : {}),
  };
}

export async function prepareHarnessEgress(image: string, baseUrl = "", startForwarder?: typeof startEgressForwarder, scope?: "base-url") {
  const env = process.env;
  const active = getActivePlatformSettings(env);
  const kind = (env.MAO_CONTAINER_RUNTIME?.toLowerCase() ?? active.runtime.provider ?? "podman") as "podman" | "kiri";
  const kiriMode = active.runtime.kiriMode === "linux-socket"
    ? "linux-socket"
    : active.runtime.kiriMode === "wsl"
      ? "kiri"
      : undefined;
  const kiri = kind === "kiri" ? resolveKiriClient({
    ...(kiriMode ? { mode: kiriMode } : {}),
    ...(active.runtime.kiriSocket ? { socket: active.runtime.kiriSocket } : {}),
  }) : undefined;
  const relayImage = env.MAO_EGRESS_RELAY_IMAGE ?? active.sandbox.egressRelayImage;
  if (process.platform !== "linux" || !relayImage
      || (kiri ? kiri.mode !== "linux-socket" : kind !== "podman" || env.CONTAINER_HOST || env.CONTAINER_CONNECTION)) {
    if (scope === "base-url") throw new Error("Harness egress requires a local Linux runtime and a pinned MAO_EGRESS_RELAY_IMAGE");
    throw new HarnessEgressUnavailable();
  }
  if (scope === "base-url" && !/@sha256:[0-9a-f]{64}$/.test(relayImage)) {
    throw new Error("Fixed Harness egress requires a relay pinned by digest");
  }
  const configuredHosts = [env.MAO_HARNESS_EGRESS_HOSTS ?? "", ...active.sandbox.egressAllowedHosts].filter(Boolean).join(",");
  const plan = harnessEgressPlan(baseUrl, configuredHosts, scope);
  const provider = selectedContainerProvider(kind);
  const ready = await provider.ensureReady();
  if (!ready.available) throw new Error(ready.reason ?? "Harness container runtime unavailable");
  const ensureImage = (value: string) => scope !== "base-url" && provider.ensureImage ? provider.ensureImage(value) : provider.resolveImage(value);
  const [resolved, resolvedRelay] = await Promise.all([ensureImage(image), ensureImage(relayImage)]);
  const prefix = kiri?.argv ?? [resolvePodmanExecutable()];
  const command = (...args: string[]) => [...prefix, ...args];
  const run = (argv: string[], options?: Parameters<typeof runCommand>[1]) =>
    runCommand(argv, { ...options, env: { ...options?.env, ...kiri?.env } });
  const name = "mao-harness-" + randomUuid();
  const relay = await launchEgressRelay({ name, image: resolvedRelay, plan, command, run, startForwarder });
  let closing: Promise<void> | undefined;
  return {
    ...relay, name, image: resolved,
    close: () => closing ??= (async () => {
      try { await run(command("rm", "-f", name), { timeoutMs: 15_000 }); }
      finally { await relay.close(); }
    })(),
  };
}
