import type { SecretProvider } from "./providers";
import type { SecretValidationResult } from "./secret-validator";
import { runProjectSecretValidator } from "./secret-validator";

/** Validate a staged value before the caller switches the active vault reference. */
export async function replaceProjectSecret<T>(options: {
  vault: SecretProvider;
  name: string;
  value: string;
  stagedRef: string;
  recordValidation: (validation: SecretValidationResult) => unknown;
  commit: () => T | Promise<T>;
}): Promise<{ status: "saved"; result: NonNullable<T> }
  | { status: "invalid"; validation: SecretValidationResult }
  | { status: "conflict" | "unavailable" }> {
  const { vault, name, value, stagedRef, recordValidation, commit } = options;
  let wroteToVault = false;
  let committed = false;
  try {
    let validation = await runProjectSecretValidator({ name, readSecret: async () => value });
    if (validation.ok) {
      wroteToVault = true;
      await vault.put(stagedRef, value);
      validation = await runProjectSecretValidator({ name, value, readSecret: () => vault.get(stagedRef) });
    }
    await recordValidation(validation);
    if (!validation.ok) return { status: "invalid", validation };
    const result = await commit();
    if (result == null) return { status: "conflict" };
    committed = true;
    return { status: "saved", result };
  } catch {
    return { status: "unavailable" };
  } finally {
    if (wroteToVault && !committed) await vault.delete(stagedRef).catch(() => undefined);
  }
}

export function ownedProjectSecretRef(ref: string): boolean {
  return /^vault:\/\/secret\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ref);
}
