import type { StagedMaterialFile } from "./material-files";

type PrintedDocument = { html: string; pdf: string; fields: { input: string; selector: string }[] };
type OutputGate = { kind: string; required_files: string[]; printed_document?: PrintedDocument };
type PrintReceipt = { html: string; pdf: string; htmlDigest: string; pdfDigest: string; checks: readonly { selector?: string; text: string }[] };

function printContract(value: unknown): PrintedDocument {
  if (!value || typeof value !== "object") throw new Error("operator-output-gate-print-invalid");
  const { html, pdf, fields } = value as Record<string, unknown>;
  if (typeof html !== "string" || !/^[\w.-]+\.html?$/i.test(html) || typeof pdf !== "string" || !/^[\w.-]+\.pdf$/i.test(pdf) ||
      !Array.isArray(fields) || !fields.length || fields.some(field => !field || typeof field.input !== "string" ||
        !/^[\w.-]+$/.test(field.input) || typeof field.selector !== "string" || !field.selector.trim())) {
    throw new Error("operator-output-gate-print-invalid");
  }
  return { html, pdf, fields: fields.map(({ input, selector }) => ({ input, selector })) };
}

export function operatorOutputGate(value: unknown): OutputGate | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("operator-output-gate-invalid");
  const { kind, required_files = [] } = value as Record<string, unknown>;
  if (typeof kind !== "string" || !kind.trim() || !Array.isArray(required_files)
    || required_files.some((path) => typeof path !== "string" || !path.trim())) throw new Error("operator-output-gate-invalid");
  const print = (value as Record<string, unknown>).printed_document;
  const document = print === undefined ? undefined : printContract(print);
  return { kind, required_files: [...new Set([...required_files, ...(document ? [document.html, document.pdf] : [])])],
    ...(document && { printed_document: document }) };
}

/** Verify the CAS bytes collected after the Operator stopped against this attempt's trusted print receipt. */
export function verifyPrintedDocument(gate: OutputGate | undefined, inputs: readonly string[],
  receipts: ReadonlyMap<string, PrintReceipt> | undefined, files: readonly { path: string; digest: string }[]) {
  const document = gate?.printed_document;
  if (!document) return;
  const receipt = receipts?.get(document.pdf);
  if (!receipt || receipt.html !== document.html || receipt.pdf !== document.pdf) throw new Error("operator-output-gate-print-receipt-missing");
  if (!files.some(file => file.path === document.html && file.digest === receipt.htmlDigest) ||
      !files.some(file => file.path === document.pdf && file.digest === receipt.pdfDigest)) throw new Error("operator-output-gate-print-file-changed");
  for (const { input, selector } of document.fields) {
    const prefix = input + "=";
    const values = inputs.filter(item => item.startsWith(prefix));
    if (values.length !== 1 || !receipt.checks.some(check => check.selector === selector && check.text === values[0].slice(prefix.length))) {
      throw new Error("operator-output-gate-print-field-mismatch:" + input);
    }
  }
}

export function verifyOutputRecord(artifact: { kind: string; files?: unknown }, gate: NonNullable<ReturnType<typeof operatorOutputGate>>) {
  if (artifact.kind !== gate.kind) throw new Error("operator-output-gate-kind-mismatch");
  const files = artifact.files as Array<Partial<StagedMaterialFile>> | undefined;
  for (const path of gate.required_files) {
    const matching = files?.filter((file) => (file.path ?? file.staged) === path) ?? [];
    if (matching.length !== 1 || typeof matching[0].staged !== "string") throw new Error("operator-output-gate-file-required");
  }
}
