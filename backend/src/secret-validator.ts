import { createHash } from "node:crypto";

/**
 * Deterministic baseline validator for project credentials.
 *
 * The validator deliberately performs only provider-independent checks. It
 * reads the value back through the SecretProvider so the control plane never
 * treats a failed write as a valid credential. Provider-specific reachability
 * checks can be registered later without changing the card protocol.
 */
export interface SecretValidationResult {
  ok: boolean;
  validatorId: "project-secret-structure@1";
  verificationDigest?: string;
  code?: "SECRET_MISSING" | "SECRET_EMPTY" | "SECRET_CONTROL_CHARACTER" | "SECRET_TOO_LARGE" | "SECRET_READBACK_MISMATCH";
}

export async function runProjectSecretValidator(input: {
  name: string;
  value?: string;
  readSecret: () => Promise<string | undefined>;
  maxLength?: number;
}): Promise<SecretValidationResult> {
  const validatorId = "project-secret-structure@1" as const;
  const value = input.value ?? await input.readSecret();
  if (typeof value !== "string") return { ok: false, validatorId, code: "SECRET_MISSING" };
  const maxLength = input.maxLength ?? 16 * 1024;
  if (!value.trim()) return { ok: false, validatorId, code: "SECRET_EMPTY" };
  if (value.length > maxLength) return { ok: false, validatorId, code: "SECRET_TOO_LARGE" };
  if (/[\u0000-\u001f\u007f]/.test(value)) return { ok: false, validatorId, code: "SECRET_CONTROL_CHARACTER" };
  if (input.value !== undefined) {
    const readBack = await input.readSecret();
    if (readBack !== value) return { ok: false, validatorId, code: "SECRET_READBACK_MISMATCH" };
  }
  return {
    ok: true,
    validatorId,
    verificationDigest: `sha256:${createHash("sha256").update(value).digest("hex")}`,
  };
}
