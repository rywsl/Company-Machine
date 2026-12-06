import type { StagedMaterialFile } from "./material-files";

export function operatorOutputGate(value: unknown): { kind: string; required_files: string[] } | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("operator-output-gate-invalid");
  const { kind, required_files = [] } = value as Record<string, unknown>;
  if (typeof kind !== "string" || !kind.trim() || !Array.isArray(required_files)
    || required_files.some((path) => typeof path !== "string" || !path.trim())) throw new Error("operator-output-gate-invalid");
  return { kind, required_files: [...new Set(required_files)] };
}

export function verifyOutputRecord(artifact: { kind: string; files?: unknown }, gate: NonNullable<ReturnType<typeof operatorOutputGate>>) {
  if (artifact.kind !== gate.kind) throw new Error("operator-output-gate-kind-mismatch");
  const files = artifact.files as Array<Partial<StagedMaterialFile>> | undefined;
  for (const path of gate.required_files) {
    const matching = files?.filter((file) => (file.path ?? file.staged) === path) ?? [];
    if (matching.length !== 1 || typeof matching[0].staged !== "string") throw new Error("operator-output-gate-file-required");
  }
}
