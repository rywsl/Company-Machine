interface RepositoryRegistration {
  name: string;
  repoUrl?: string;
  requirements?: string;
  systemId?: string;
}

type RegisteredRepository = { projectId: string; systemId: string } | undefined;
export type RegisterRepository = (input: RepositoryRegistration) => RegisteredRepository;
export type RegisterRepositoryAsync = (input: RepositoryRegistration) => Promise<RegisteredRepository>;

export function parseRepositoryRegistration(args: { repoUrl?: unknown; requirements?: unknown; name?: unknown; systemId?: unknown }): RepositoryRegistration | undefined {
  const { repoUrl, requirements, name, systemId } = args;
  if ((repoUrl !== undefined && typeof repoUrl !== "string") || (requirements !== undefined && typeof requirements !== "string")
    || (name !== undefined && (typeof name !== "string" || !name.trim()))) return;
  if (systemId !== undefined && (typeof systemId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,191}$/.test(systemId))) return;
  const source = typeof repoUrl === "string" ? repoUrl.trim() : "";
  const brief = typeof requirements === "string" ? requirements.trim() : "";
  if (!source && !brief) return;
  let normalizedRepo: string | undefined;
  let derivedName: string | undefined;
  if (source) {
    if (!/^(?:https?|ssh|git):\/\//i.test(source) || /[\s\\?#]/.test(source)) return;
    try {
      const url = new URL(source);
      const slug = url.pathname.split("/").filter(Boolean).at(-1)?.replace(/\.git$/i, "");
      if (!url.hostname || url.username || url.password || !slug) return;
      normalizedRepo = url.href;
      derivedName = decodeURIComponent(slug);
    } catch { return; }
  }
  const projectName = typeof name === "string" ? name.trim() : derivedName ?? "新项目";
  if (!projectName || projectName.length > 256 || /[\u0000-\u001f\u007f]/.test(projectName)) return;
  return { name: projectName, ...(normalizedRepo ? { repoUrl: normalizedRepo } : {}), ...(brief ? { requirements: brief } : {}), ...(systemId ? { systemId } : {}) };
}
