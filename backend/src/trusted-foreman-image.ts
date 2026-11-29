import type { ContainerProvider } from "../runtime/podman";
import { harnessControlPlaneRoot } from "./harness";
import { join } from "node:path";

const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

export function isTestFixtureForemanImage(image: string | undefined): boolean {
  const normalized = image?.trim().toLowerCase();
  return normalized?.startsWith("localhost/mao-test/operator@") === true
    || normalized?.startsWith("mao-test/operator@") === true;
}

export function defaultTrustedForemanImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.MAO_TRUSTED_FOREMAN_IMAGE?.trim();
  return value && pinnedImagePattern.test(value) && !isTestFixtureForemanImage(value) ? value : undefined;
}

/**
 * Return the only image names that the platform may discover automatically.
 * Test fixtures intentionally use the mao-test/operator repository and must
 * never be promoted to a trusted Foreman image. A managed image is built per
 * Harness runtime, so the selected runtime is part of the image name.
 */
export function managedForemanImageCandidate(runtime: string | undefined): string | undefined {
  const normalized = runtime?.trim();
  return normalized && /^[a-z0-9][a-z0-9-]{0,63}$/.test(normalized)
    ? `localhost/mao-managed/foreman-${normalized}:latest`
    : undefined;
}

export function discoverTrustedForemanImage(env: NodeJS.ProcessEnv = process.env, runtime?: string): string | undefined {
  const configured = defaultTrustedForemanImage(env);
  if (configured) return configured;
  if (env.NODE_ENV === "test") return undefined;
  const candidate = managedForemanImageCandidate(runtime);
  if (!candidate) return undefined;
  const executable = env.MAO_PODMAN_EXECUTABLE?.trim() || "podman";
  try {
    const result = Bun.spawnSync([executable, "image", "inspect", "--format", "{{index .RepoDigests 0}}", candidate], { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) return undefined;
    const value = new TextDecoder().decode(result.stdout).trim();
    if (pinnedImagePattern.test(value)) return value;
    return undefined;
  } catch {
    return undefined;
  }
}

/** Select an installed official Harness for the native-host fallback. */
export function discoverNativeForemanRuntime(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.MAO_FOREMAN_RUNTIME?.trim();
  if (configured) return configured;
  const candidates: Array<[string, string]> = [
    ["codex", "codex"],
    ["claude-code", "claude"],
    ["kimi-code", "kimi"],
    ["deepseek-harness", "dsh"],
    ["antigravity-cli", "agy"],
    ["pi", "pi"],
    ["qwen-code", "qwen"],
  ];
  return candidates.find(([, executable]) => Boolean(Bun.which(executable)))?.[0] ?? "codex";
}

export function trustedForemanImageProjection(env: NodeJS.ProcessEnv = process.env) {
  const image = discoverTrustedForemanImage(env);
  const architectures = (env.MAO_TRUSTED_FOREMAN_ARCHITECTURES ?? "")
    .split(",").map((item) => item.trim()).filter(Boolean);
  return {
    image: image ?? null,
    source: env.MAO_TRUSTED_FOREMAN_IMAGE?.trim() ? "platform_default" as const : "runtime_discovered" as const,
    architectures,
    verifiedAt: env.MAO_TRUSTED_FOREMAN_VERIFIED_AT?.trim() || null,
    version: env.MAO_TRUSTED_FOREMAN_VERSION?.trim() || null,
    status: image ? "ready" as const : "pending_installation" as const,
  };
}

const managedPackages: Record<string, string> = {
  "claude-code": "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  "deepseek-harness": "deepseek-harness",
  "kimi-code": "@moonshot-ai/kimi-cli",
  zcode: "zcode",
  pi: "@mariozechner/pi-coding-agent",
  "qwen-code": "@qwen-code/qwen-code",
  "antigravity-cli": "@google/gemini-cli",
};

const managedExecutables: Record<string, string> = {
  "claude-code": "claude",
  codex: "codex",
  "deepseek-harness": "dsh",
  "kimi-code": "kimi",
  zcode: "zcode",
  pi: "pi",
  "qwen-code": "qwen",
  "antigravity-cli": "agy",
};

const managedImages = new Map<string, Promise<string>>();

export function ensureManagedForemanImage(provider: ContainerProvider, runtime: string): Promise<string> {
  const existing = managedImages.get(runtime);
  if (existing) return existing;
  const packageName = managedPackages[runtime];
  const executable = managedExecutables[runtime];
  if (!packageName) return Promise.reject(new Error(`没有 ${runtime} 的受管 Harness 包清单`));
  if (!executable) return Promise.reject(new Error(`没有 ${runtime} 的受管 Harness 可执行入口清单`));
  if (!provider.buildImage) return Promise.reject(new Error("当前容器运行时不支持自动构建 Harness 镜像"));
  const work = provider.buildImage(
    harnessControlPlaneRoot,
    `localhost/mao-managed/foreman-${runtime}:latest`,
    { HARNESS_RUNTIME: runtime, HARNESS_PACKAGE: packageName, HARNESS_EXECUTABLE: executable },
    join(harnessControlPlaneRoot, "deploy", "mao-foreman.Containerfile"),
  ).catch((error) => {
    managedImages.delete(runtime);
    throw error;
  });
  managedImages.set(runtime, work);
  return work;
}

