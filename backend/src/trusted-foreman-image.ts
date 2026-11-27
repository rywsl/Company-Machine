const pinnedImagePattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/i;

export function defaultTrustedForemanImage(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.MAO_TRUSTED_FOREMAN_IMAGE?.trim();
  return value && pinnedImagePattern.test(value) ? value : undefined;
}

export function trustedForemanImageProjection(env: NodeJS.ProcessEnv = process.env) {
  const image = defaultTrustedForemanImage(env);
  const architectures = (env.MAO_TRUSTED_FOREMAN_ARCHITECTURES ?? "")
    .split(",").map((item) => item.trim()).filter(Boolean);
  return {
    image: image ?? null,
    source: "platform_default" as const,
    architectures,
    verifiedAt: env.MAO_TRUSTED_FOREMAN_VERIFIED_AT?.trim() || null,
    version: env.MAO_TRUSTED_FOREMAN_VERSION?.trim() || null,
    status: image ? "ready" as const : "pending_installation" as const,
  };
}

