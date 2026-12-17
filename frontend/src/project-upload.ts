import type { HumanActionCard } from "./types";

export const isProjectUploadCard = (card?: HumanActionCard) =>
  card?.kind === "foreman_question" && card.payload.input === "project_upload";

export type ProjectUploadFile = { path: string; file: File };

// Omit private and generated files before their bytes leave the browser.
function excluded(name: string): boolean {
  const lower = name.toLowerCase();
  return [".git", ".mao-source.json", "node_modules", ".npmrc", ".netrc"].includes(lower)
    || (lower === ".env" || lower.startsWith(".env.")) && !/\.(example|sample|template)$/.test(lower);
}

export function projectUploadFiles(files: Iterable<File>): ProjectUploadFile[] {
  const entries: ProjectUploadFile[] = [];
  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split("/");
    if (parts.some(excluded)) continue;
    // The directory picker prefixes every path with the selected folder's name.
    const path = parts.length > 1 ? parts.slice(1).join("/") : file.name;
    entries.push({ path, file });
  }
  return entries;
}
