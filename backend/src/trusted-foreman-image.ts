import { resolveDockerHubImage, mirrorImageReference } from "../runtime/dockerhub-mirror";
import { packageSources } from "./harness-adapters";
import type { ContainerProvider } from "../runtime/podman";
import { harnessControlPlaneRoot, officialHarness } from "./harness";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { SystemClock } from "./legacy/foundation";
import type { PlatformSettings } from "./platform-settings";

const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

type ImageProfile = {
  runtime: string;
  image?: string;
  imageOrigin?: "managed" | "pinned";
  verification?: unknown;
};

export function isManagedHarnessImageReference(image: string | undefined): boolean {
  return Boolean(image && /^localhost\/mao-managed\/foreman-[a-z0-9-]+(?::[a-z0-9._-]+)?@sha256:[0-9a-f]{64}$/i.test(image));
}

export function isManagedHarnessImageProfile(profile: ImageProfile): boolean {
  if (profile.imageOrigin) return profile.imageOrigin === "managed";
  if (!profile.image) return true;
  const tag = managedForemanImageCandidate(profile.runtime);
  return Boolean(tag && profile.image.startsWith(tag + "@"))
    || needsManagedImageUpgrade(profile.runtime, profile.image, profile.verification);
}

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

type BuildAttempt = { pending: Promise<string> } | { retryAt: number; error: unknown };
const builds = new WeakMap<ContainerProvider, Map<string, BuildAttempt>>();
const buildClock = new SystemClock();

export async function ensureManagedForemanImage(provider: ContainerProvider, runtime: string, requiredExecutable?: string): Promise<string> {
  const definition = officialHarness(runtime);
  if (!definition) throw new Error("当前运行时无法准备所选 Harness");
  const executable = definition.acpExecutable ?? definition.executable;
  const required = requiredExecutable ?? executable;
  const tag = managedForemanImageCandidate(runtime)!;
  const installed = await provider.findLocalImageWithExecutable?.(tag, required, { managedBun: true });
  if (installed) return installed;
  if (!provider.buildImage) throw new Error("当前运行时无法构建所选 Harness 镜像");
  let active = builds.get(provider);
  if (!active) builds.set(provider, active = new Map());
  const existing = active.get(runtime);
  if (existing && "pending" in existing) return verifyBuiltImage(provider, await existing.pending, required);
  if (existing && "retryAt" in existing && existing.retryAt > buildClock.monotonic()) throw existing.error;
  const deploy = join(harnessControlPlaneRoot, "deploy");
  const sources = packageSources();
  const buildImage = provider.buildImage.bind(provider);
  const base = "docker.io/oven/bun@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18";
  const build = (async () => {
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
  })().then((image) => verifyBuiltImage(provider, image, required));
  active.set(runtime, { pending: build });
  try {
    const image = await build;
    active.delete(runtime);
    return image;
  } catch (error) {
    active.set(runtime, { retryAt: buildClock.monotonic() + 60, error });
    throw error;
  }
}

async function verifyBuiltImage(provider: ContainerProvider, image: string, executable: string): Promise<string> {
  if (!provider.findLocalImageWithExecutable) return image;
  const verified = await provider.findLocalImageWithExecutable(image, executable, { managedBun: true });
  if (!verified) throw new Error(`构建的 Harness 镜像无法运行 ${executable}`);
  return verified;
}

/** Share an in-flight preflight, but recheck the local engine for each new dispatch. */
export class ManagedHarnessImageResolver {
  private readonly pending = new Map<string, Promise<string | undefined>>();

  constructor(private readonly provider: ContainerProvider) {}

  resolve(profile: ImageProfile, executable: string, options?: { frozen?: boolean }): Promise<string | undefined> {
    const managed = isManagedHarnessImageProfile(profile) && !options?.frozen;
    const key = JSON.stringify([profile.runtime, profile.image, executable, managed]);
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const work = this.prepare(profile, executable, managed).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  private async prepare(profile: ImageProfile, executable: string, managed: boolean): Promise<string | undefined> {
    const image = profile.image;
    if (image && !managed && !isManagedHarnessImageReference(image)) return image;
    if (image && !(managed && needsManagedImageUpgrade(profile.runtime, image, profile.verification))) {
      if (this.provider.findLocalImageWithExecutable) {
        const exact = await this.provider.findLocalImageWithExecutable(image, executable, { managedBun: managed });
        if (exact) return managed ? exact : image;
      } else {
        try { await this.provider.resolveImage(image); return image; }
        catch (error) { if (!managed) throw error; }
      }
    }
    if (!managed) throw new Error(`固定的 Harness 镜像尚未就绪: ${image ?? profile.runtime}`);
    return ensureManagedForemanImage(this.provider, profile.runtime, executable);
  }
}

// Per service and profile. Retain only a digest, since runtime errors can contain credentials.
export class HarnessImageWaits {
  private readonly pending = new Map<string, string>();

  constructor(private runtime: PlatformSettings["runtime"]) {}

  refresh(runtime: PlatformSettings["runtime"]) {
    const previous = this.runtime;
    this.runtime = runtime;
    if (previous.provider !== runtime.provider
      || runtime.provider !== "local" && previous.dockerhubMirror !== runtime.dockerhubMirror
      || runtime.provider === "podman" && previous.podmanExecutable !== runtime.podmanExecutable
      || runtime.provider === "kiri" && (previous.kiriMode !== runtime.kiriMode || previous.kiriSocket !== runtime.kiriSocket)) {
      this.pending.clear();
    }
  }

  changed(profile: { id: string; runtime: string; role: string; image?: string }, error: unknown, preferred?: string, candidate = false) {
    const key = JSON.stringify([profile.id, candidate]);
    const reason = error instanceof Error ? error.message : String(error);
    const signature = createHash("sha256").update(JSON.stringify([profile.runtime, profile.role, preferred ?? profile.image, reason])).digest("hex");
    if (this.pending.get(key) === signature) return false;
    this.pending.set(key, signature);
    return true;
  }

  ready(id: string, candidate = false) { this.pending.delete(JSON.stringify([id, candidate])); }
}

// Recovery polls call this for profiles awaiting their first image. Coalesce
// concurrent work and leave a failed preparation eligible for a later retry.
export class HarnessImagePreparation {
  private readonly pending = new Map<string, number>();

  schedule(id: string, nowSeconds: () => number, prepare: () => Promise<void>, failed: (error: unknown) => void) {
    if ((this.pending.get(id) ?? -Infinity) > nowSeconds()) return;
    this.pending.set(id, Infinity);
    void prepare().then(() => this.pending.delete(id), error => {
      this.pending.set(id, nowSeconds() + 60);
      failed(error);
    });
  }
}
