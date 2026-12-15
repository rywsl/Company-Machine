import type { Project } from "./models";
import { projectSourceFacts } from "./project-sources";
import { type PrepareProjectSources, type PreparedProjectSources } from "./project-source-mounts";
import { promptText } from "./prompt-catalog";
import type { PlatformLocale } from "./platform-settings";
import { redactForemanText } from "./foreman-credentials";

/** Owns both normal cleanup and completion of a source lookup after cancellation. */
export class ForemanSources {
  private prepared?: PreparedProjectSources;
  private readonly loading = new AbortController();
  private closed = false;
  get mounts() { return this.container ? this.prepared?.mounts : undefined; }
  private container = false;

  async prepare(project: Project | undefined, systemId: unknown, container: boolean, plan: boolean,
    prepare: PrepareProjectSources | undefined, locale: PlatformLocale, credential?: string): Promise<string> {
    if (this.closed || !project || !project.sources.length) return "";
    if (typeof systemId === "string" && systemId !== project.businessSystemId) throw new Error("project-source-out-of-scope");
    const prepared = await prepare?.(project, {
      cloneRepositories: false, native: !container,
      ...(!container && !plan && project.businessSystemId ? { githubArchiveSignal: this.loading.signal } : {}),
    });
    if (this.closed) { prepared?.close(); return ""; }
    this.container = container;
    this.prepared = prepared;
    const mounts = new Map(prepared?.mounts.map(mount => [mount.index, mount.source]));
    const facts = (prepared?.facts ?? projectSourceFacts(project, false)).map((fact, i) => {
      const mount = mounts.get(i + 1);
      const safeFile = fact.file && !/^(?:[\\/]|[a-z]:[\\/]|(?:file|secret|vault|data|javascript):)/i.test(fact.file.trim()) ? fact.file : undefined;
      return {
        ...fact, sourceId: project.sources[i].id,
        file: safeFile, folder: undefined, localPath: !container ? mount : undefined,
        name: fact.name?.split(/[\\/]/).pop(),
        ...(fact.kind !== "repo_url" && !mount ? { unavailable: "project-source-unavailable" } : {}),
      };
    });
    const sources = JSON.stringify(facts, (_, value) => typeof value === "string" ? redactForemanText(value, credential) : value);
    return promptText(locale, "foreman.sourceTask", { sources, container: String(container && !plan) });
  }

  close() {
    this.closed = true;
    this.loading.abort();
    this.prepared?.close();
    this.prepared = undefined;
  }
}
