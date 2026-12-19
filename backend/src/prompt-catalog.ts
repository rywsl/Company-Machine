import type { PlatformLocale } from "./platform-settings";
import { isLocale } from "../../shared/locales";
import type { ConstitutionDraftRecord } from "./constitution-draft";
import { renderPrompt } from "./prompt-library";

export type PromptKey =
  | "foreman.contract"
  | "foreman.diagnosis"
  | "foreman.readOnlyContract"
  | "foreman.diagnosticsContract"
  | "foreman.experience"
  | "foreman.planContract"
  | "foreman.history"
  | "foreman.currentMessage"
  | "foreman.constitutionDraft"
  | "foreman.constitutionChange"
  | "foreman.staleConstitutionDraft"
  | "foreman.projectContext"
  | "foreman.referenceContext"
  | "foreman.sourceTask"
  | "foreman.uploadTask"
  | "foreman.attachments"
  | "foreman.systemSummary"
  | "foreman.decisionState"
  | "foreman.trustedContainer"
  | "foreman.platformContract"
  | "foreman.mailboxContract"
  | "foreman.businessSequence"
  | "foreman.nativeBusinessContract"
  | "foreman.nativeRegistrationContract"
  | "operator.contract"
  | "operator.task"
  | "operator.developerTask"
  | "operator.developerContract"
  | "operator.requirements"
  | "operator.inputs"
  | "operator.complete"
  | "operator.experience"
  | "operator.skillTrial"
  | "operator.resume"
  | "operator.permissionFeedback"
  | "operator.stage"
  | "operator.outputGate"
  | "operator.kernelBound"
  | "operator.kernelUnbound";

type PromptValues = Record<string, string | number>;

export function promptText(locale: PlatformLocale | undefined, key: PromptKey, values: PromptValues = {}): string {
  return renderPrompt(key, locale ?? "zh-CN", values);
}

export function promptLocale(value: unknown): PlatformLocale {
  return isLocale(value) ? value : "zh-CN";
}

export function foremanConstitutionPrompt(locale: PlatformLocale, inboxId: string, message: string, record?: Record<string, unknown>): string {
  const draft = record?.draft as ConstitutionDraftRecord | undefined;
  if (record?.inboxId === inboxId && typeof record.initiator === "string" && draft?.naturalText && typeof draft.compiledMrl === "string") {
    const change = typeof record.changeRequest === "string" && record.changeRequest.trim() ? record.changeRequest : undefined;
    const original = change ?? draft.naturalText;
    if (message === original) return promptText(locale, change ? "foreman.constitutionChange" : "foreman.constitutionDraft", {
      message, currentText: draft.naturalText, mrl: draft.compiledMrl,
    });
    // A follow-up in the same inbox is conversation, not a resubmission.
    if (message.startsWith(original + "\n\n")) return promptText(locale, "foreman.currentMessage", { message });
  }
  return promptText(locale, "foreman.staleConstitutionDraft");
}
