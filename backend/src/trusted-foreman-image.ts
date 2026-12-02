import { resolveDockerHubImage, mirrorImageReference } from "../runtime/dockerhub-mirror";
import { packageSources } from "./harness-adapters";
import type { ContainerProvider } from "../runtime/podman";
import { harnessControlPlaneRoot, officialHarness } from "./harness";
import { join } from "node:path";

const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

export function isTestFixtureForemanImage(image: string | undefined): boolean {
  const normalized = image?.trim().toLowerCase();
  return normalized?.startsWith("localhost/mao-test/operator@") === true
    || normalized?.startsWith("mao-test/operator@") === true;
}

export function needsManagedImageUpgrade(runtime: string, image?: string, verification?: unknown) {
  const reason = (verification as { reason?: unknown } | undefined)?.reason;
  if (image) {
    const repository = `localhost/mao-managed/foreman-${runtime}`;
    return isTestFixtureForemanImage(image) || image.startsWith(`${repository}:latest@`)
      || (image.startsWith(`${repository}@`) && reason === "平台自动选择本机已安装的固定摘要镜像");
  }
  return typeof reason === "string" && /平台自动(?:回退到|使用)本机官方 Harness/.test(reason);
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
    ? `localhost/mao-managed/foreman-${normalized}:acp`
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

const builds = new WeakMap<ContainerProvider, Map<string, Promise<string>>>();

export function ensureManagedForemanImage(provider: ContainerProvider, runtime: string): Promise<string> {
  const definition = officialHarness(runtime);
  if (!definition || !provider.buildImage) throw new Error("当前运行时无法准备所选 Harness");
  let active = builds.get(provider);
  if (!active) builds.set(provider, active = new Map());
  const existing = active.get(runtime);
  if (existing) return existing;
  const deploy = join(harnessControlPlaneRoot, "deploy");
  const sources = packageSources();
  const buildImage = provider.buildImage.bind(provider);
  const tag = managedForemanImageCandidate(runtime)!;
  const executable = definition.acpExecutable ?? definition.executable;
  const base = "docker.io/oven/bun@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18";
  const build = (async () => {
    const installed = await provider.findLocalImageWithExecutable?.(tag, executable);
    if (installed) return installed;
    const preferred = await resolveDockerHubImage(base);
    const candidates = new Set([preferred, base, mirrorImageReference(base, "docker.1panel.live")!]);
    let lastError: unknown;
    for (const image of candidates) {
      try {
        return await buildImage(deploy, tag, {
          BASE_IMAGE: image,
          HARNESS_RUNTIME: runtime,
          HARNESS_EXECUTABLE: executable,
          HARNESS_NPM_REGISTRY: sources[0],
        }, join(deploy, "mao-foreman.Containerfile"));
      } catch (error) { lastError = error; }
    }
    throw lastError;
  })().finally(() => active.delete(runtime));
  active.set(runtime, build);
  return build;
}

// Recovery polls call this for profiles awaiting their first image. Coalesce
// concurrent work and leave a failed preparation eligible for a later retry.
export class HarnessImagePreparation {
  private readonly pending = new Map<string, number>();

  schedule(id: string, now: () => number, prepare: () => Promise<void>, failed: () => void) {
    if ((this.pending.get(id) ?? -Infinity) > now()) return;
    this.pending.set(id, Infinity);
    void prepare().then(() => this.pending.delete(id), () => {
      this.pending.set(id, now() + 60_000);
      failed();
    });
  }
}
