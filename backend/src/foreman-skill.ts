import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import foremanMailboxClient from "./foreman-mailbox-client.mjs" with { type: "text" };
import { getActivePlatformSettings, type PlatformLocale } from "./platform-settings";
import { renderPrompt } from "./prompt-library";

export function foremanSkillPrompt(locale: PlatformLocale): string {
  return renderPrompt("foreman.skill-pointer", locale);
}

export function foremanRunInputGuidance(locale: PlatformLocale): string {
  return renderPrompt("foreman.run-input-guidance", locale);
}

export function foremanAutomationGuidance(locale: PlatformLocale): string {
  return renderPrompt("foreman.automation-guidance", locale);
}

export const foremanSkillIds = Object.fromEntries(
  ["index", "mailbox", "diagnostics", "research", "business"].map(name => [`contract/foreman/${name}.md`, `foreman.skill-${name}`]),
);

export function writeForemanSkill(root: string, locale: PlatformLocale = getActivePlatformSettings().promptLocale,
  rendered?: Record<string, string>): string {
  const directory = resolve(root);
  mkdirSync(join(directory, "contract", "foreman"), { recursive: true, mode: 0o755 });
  for (const [file, id] of Object.entries(foremanSkillIds)) {
    const contents = rendered?.[file] ?? renderPrompt(id, locale) + "\n";
    writeFileSync(join(directory, file), contents, { encoding: "utf8", mode: 0o644 });
  }
  writeFileSync(join(directory, "foreman-mailbox.mjs"), foremanMailboxClient, { encoding: "utf8", mode: 0o644 });
  return directory;
}
