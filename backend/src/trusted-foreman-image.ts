import type { ContainerProvider } from "../runtime/podman";
import { harnessControlPlaneRoot } from "./harness";
import { join } from "node:path";

const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

export function defaultTrustedForemanImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.MAO_TRUSTED_FOREMAN_IMAGE?.trim();
  return value && pinnedImagePattern.test(value) ? value : undefined;
}

export function discoverTrustedForemanImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = defaultTrustedForemanImage(env);
  if (configured) return configured;
  if (env.NODE_ENV === "test") return undefined;
  const executable = env.MAO_PODMAN_EXECUTABLE?.trim() || "podman";
  try {
    for (const candidate of ["localhost/mao-test/operator:dev", "mao-test/operator:dev"]) {
      const result = Bun.spawnSync([executable, "image", "inspect", "--format", "{{index .RepoDigests 0}}", candidate], { stdout: "pipe", stderr: "pipe" });
      if (result.exitCode !== 0) continue;
      const value = new TextDecoder().decode(result.stdout).trim();
      if (pinnedImagePattern.test(value)) return value;
    }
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

const managedImages = new Map<string, Promise<string>>();

export function ensureManagedForemanImage(provider: ContainerProvider, runtime: string): Promise<string> {
  const existing = managedImages.get(runtime);
  if (existing) return existing;
  const packageName = managedPackages[runtime];
  if (!packageName) return Promise.reject(new Error(`没有 ${runtime} 的受管 Harness 包清单`));
  if (!provider.buildImage) return Promise.reject(new Error("当前容器运行时不支持自动构建 Harness 镜像"));
  const work = provider.buildImage(
    harnessControlPlaneRoot,
    `localhost/mao-managed/foreman-${runtime}:latest`,
    { HARNESS_RUNTIME: runtime, HARNESS_PACKAGE: packageName },
    join(harnessControlPlaneRoot, "deploy", "mao-foreman.Containerfile"),
  ).catch((error) => {
    managedImages.delete(runtime);
    throw error;
  });
  managedImages.set(runtime, work);
  return work;
}

