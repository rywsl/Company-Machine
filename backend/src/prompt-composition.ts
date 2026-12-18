import type { PlatformLocale } from "./platform-settings";
import { prompts, type PromptLibrary } from "./prompt-library";
import { operatorSkillManifest } from "./operator-skills";

type Facts = Record<string, unknown>;

// Only facts from the coordinator choose instructions. No task or source text is evaluated as configuration.
export function foremanContract(locale: PlatformLocale, facts: {
  mode: "result" | "plan" | "execute"; mailbox: boolean; mounted: boolean; container: boolean;
  intake: boolean; authored: boolean; development: boolean;
}, library: PromptLibrary = prompts) {
  return library.contract("foreman", locale, facts);
}

export function operatorContract(locale: PlatformLocale, facts: {
  mode: "production" | "developer"; mailbox: boolean; machines: boolean; skills: boolean;
  pinned: boolean; trial: boolean; feedback: boolean; resuming: boolean; execution?: unknown;
}, library: PromptLibrary = prompts) {
  return library.contract("operator", locale, facts, { manifest: operatorSkillManifest });
}

export function composeForemanTask(locale: PlatformLocale, input: {
  history?: readonly unknown[]; appended?: string; current: string; project?: string; reference?: string;
  source?: string; summary?: string; decision?: string; question?: unknown;
}, library: PromptLibrary = prompts) {
  return library.render(library.manifest.roles.foreman.task, locale, {
    history: input.history?.length ? library.render("foreman.history", locale, { history: JSON.stringify(input.history) }) : "",
    appended: input.appended ? library.render("foreman.appended", locale, { message: input.appended }) : "",
    current: input.current, project: input.project ?? "", reference: input.reference ?? "", source: input.source ?? "",
    summary: input.summary === undefined ? "" : library.render("foreman.systemSummary", locale, { summary: input.summary }),
    decision: input.decision ?? "",
    question: input.question ? library.render("foreman.question", locale, { question: JSON.stringify(input.question) }) : "",
  });
}

// Only a coordinator-selected Operator revision can replace the registered
// instructions. Never resolve instructions from user-supplied task data,
// Machine configuration, page text or a patch summary.
export function effectiveOperatorRequirements(initial: unknown, revision?: { configuration?: Record<string, unknown> }) {
  const updated = revision?.configuration?.requirements;
  return typeof updated === "string" && updated.trim() ? updated.trim() : initial;
}

export function composeOperatorTask(locale: PlatformLocale, input: {
  developer: boolean; runId: string; operator: string; projectId: string; requirements?: unknown;
  kernel?: unknown; context: Facts & { runtimeRevision?: { configuration?: Record<string, unknown> } };
}, library: PromptLibrary = prompts) {
  const { developer, runId, operator, projectId, kernel } = input;
  const requirements = developer ? input.requirements : effectiveOperatorRequirements(input.requirements, input.context.runtimeRevision);
  const header = [
    library.render(developer ? "operator.developerTask" : "operator.task", locale, { runId, operator, projectId }),
    ...(typeof requirements === "string" && requirements.trim()
      ? [library.render("operator.requirements", locale, { requirements: requirements.trim() })] : []),
    kernel && typeof kernel === "object" ? library.render("operator.kernelBound", locale, { kernel: JSON.stringify(kernel) })
      : library.render("operator.kernelUnbound", locale),
    library.render("operator.inputs", locale),
  ].join("\n");
  return library.render(library.manifest.roles.operator.task, locale, {
    header, context: JSON.stringify(input.context), completion: library.render("operator.complete", locale),
  });
}
