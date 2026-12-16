import { chmodSync, constants, existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { copyFile, mkdir, open, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { authoredProjectSourceFormat, extractAuthoredProjectSource, readAuthoredProjectSourceArchive } from "./authored-project-source";
import { digestBytes } from "./legacy/foundation";
import type { Project } from "./models";
import { projectSourceFacts, repositoryReference, requirementsOnlySourceReady } from "./project-sources";
import { runCommand } from "../runtime/podman";
import { resolveGitExecutable } from "../runtime/git";
import { SourceFetcher } from "./source-fetcher";

export type ProjectSourceMount = { source: string; index: number };
export const projectSourceRoot = "/mao/sources";

type UploadedBlob = { path: string; size: number };
type LookupUpload = (digest: string) => UploadedBlob | undefined | Promise<UploadedBlob | undefined>;

function cleanPath(path: string): string | undefined {
  if (!isAbsolute(path) || /[,\u0000-\u001f\u007f]/.test(path) || path.split(/[\\/]/).some((part) => part === "..")) return;
  return resolve(path);
}

function canonicalPath(path: string): string | undefined {
  const resolved = cleanPath(path);
  if (!resolved) return;
  try {
    return realpathSync(resolved);
  } catch { return; }
}

function inside(directory: string, path: string): boolean {
  const entry = relative(directory, path);
  return entry !== ".." && !entry.startsWith(".." + sep) && !isAbsolute(entry);
}

function sourceFolder(folder: string, protectedPaths: readonly string[]): string | undefined {
  const root = cleanPath(folder);
  const canonical = canonicalPath(folder);
  if (!root || !canonical || resolve(canonical, "..") === canonical) return;
  // Containment is checked on the resolved target so a symlink cannot expose a
  // protected path, while the mount keeps the folder the operator registered.
  if (protectedPaths.some((path) => inside(canonical, path) || inside(path, canonical))) return;
  try { return lstatSync(root).isDirectory() ? root : undefined; }
  catch { return; }
}

export interface PrepareProjectSourcesOptions {
  /** Give a native Operator the host-local extracted directory for authored sources. */
  native?: boolean;
  /**
   * Machine activation only validates the registered source. The Operator
   * preparation path keeps its historical checkout behavior by default.
   */
  cloneRepositories?: boolean;
  /** Fail when a registered source cannot be resolved on this host. */
  strict?: boolean;
  /** Persistent source cache used by the platform-owned source fetcher. */
  sourceCacheRoot?: string;
  /** Injected source provider for tests or a deployment-specific fetcher. */
  sourceFetcher?: SourceFetcher;
  /** Permission scoped to a native Foreman execution. Never passed by planning or verification. */
  githubArchiveSignal?: AbortSignal;
}

export async function prepareProjectSources(
  project: Project,
  uploadedBlob: LookupUpload,
  protectedPaths: readonly string[],
  options: PrepareProjectSourcesOptions = {},
) {
  const cloneRepositories = options.cloneRepositories ?? true;
  const strict = options.strict ?? false;
  const sourceFetcher = options.sourceFetcher ?? (options.sourceCacheRoot ? new SourceFetcher({ cacheRoot: options.sourceCacheRoot }) : undefined);
  const protectedRoots = [...protectedPaths.filter((path) => path !== ":memory:").map((path) => {
    try { return realpathSync(path); } catch { return resolve(path); }
  }), ...(process.platform === "linux" ? ["/dev", "/proc", "/sys"] : [])];
  const facts = projectSourceFacts(project, options.native ?? false);
  const git = resolveGitExecutable();
  const mounts: ProjectSourceMount[] = [];
  let staging: string | undefined;
  const close = () => {
    if (staging) rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    for (const [offset, source] of project.sources.entries()) {
      const index = offset + 1;
      let hostPath: string | undefined;
      if (source.kind === "local_folder") {
        hostPath = source.localFolder && sourceFolder(source.localFolder, protectedRoots);
        if (!facts[offset].name && source.localFolder) facts[offset].name = basename(source.localFolder) || undefined;
      } else if (source.kind === "uploaded_file") {
        const digest = /^cas:\/\/(sha256:[0-9a-f]{64})$/.exec(source.fileRef ?? "")?.[1];
        const blob = digest && await uploadedBlob(digest);
        if (blob) {
          const candidate = canonicalPath(blob.path);
          if (candidate) {
            const info = lstatSync(candidate);
            if (info.isFile() && info.size === blob.size) {
              if (source.metadata.format === authoredProjectSourceFormat) {
                const bytes = await readFile(candidate);
                if (digestBytes(bytes) !== digest) throw new Error("project-source-unavailable");
                const files = await readAuthoredProjectSourceArchive(bytes).catch(() => {
                  throw new Error("project-source-unavailable");
                });
                staging ??= mkdtempSync(join(tmpdir(), "mao-source-"));
                hostPath = join(staging, String(index));
                await mkdir(hostPath, { mode: 0o755 });
                await extractAuthoredProjectSource(files, hostPath);
                facts[offset] = { ...facts[offset], source_digest: digest,
                  source_revision: digest, checkout: `intake://${project.id}/${source.id}` };
              } else if ((info.mode & 0o004) === 0) {
                staging ??= mkdtempSync(join(tmpdir(), "mao-source-"));
                hostPath = join(staging, String(index));
                await copyFile(candidate, hostPath);
                chmodSync(hostPath, 0o644);
              } else hostPath = candidate;
            }
          }
        }
      } else if (source.kind === "repo_url" && source.repoUrl && cloneRepositories) {
        if (sourceFetcher) {
          const fetched = await sourceFetcher.fetch(source.repoUrl);
          facts[offset] = {
            ...facts[offset],
            ...(fetched.tool === "git" ? { commit: fetched.revision } : { source_revision: fetched.revision }),
            source_digest: fetched.digest,
            source_tool: fetched.tool,
            checkout: `intake://${project.id}/${source.id}`,
          };
          hostPath = fetched.checkout;
        } else {
          staging ??= mkdtempSync(join(tmpdir(), "mao-source-"));
          const checkout = join(staging, String(index));
          const cloned = await runCommand([git, "clone", "--depth", "1", "--no-tags", "--", source.repoUrl, checkout], {
            timeoutMs: 180_000,
            env: { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" },
          });
          if (cloned.exitCode !== 0) throw new Error("project repository clone failed");
          const revision = await runCommand([git, "-C", checkout, "rev-parse", "HEAD"], {
            timeoutMs: 30_000,
            env: { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" },
          });
          if (revision.exitCode !== 0) throw new Error("project repository revision lookup failed");
          const commit = new TextDecoder().decode(revision.stdout).trim();
          if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error("project repository revision is invalid");
          facts[offset] = { ...facts[offset], commit, checkout: `intake://${project.id}/${source.id}` };
          hostPath = checkout;
        }
      } else if (source.kind === "repo_url" && source.repoUrl && !cloneRepositories) {
        if (!repositoryReference(source.repoUrl, "intake") && strict) throw new Error("project-repository-invalid");
        let cached = sourceFetcher?.cached(source.repoUrl);
        if (!cached && options.native && options.githubArchiveSignal && source.projectId === project.id && sourceFetcher) {
          try {
            cached = await sourceFetcher.fetchMissingGithubArchive(source.repoUrl, options.githubArchiveSignal);
          } catch (error) {
            options.githubArchiveSignal.throwIfAborted();
            const reason = error instanceof Error && /^source repository (metadata|archive) unavailable \(\d+\)$/.test(error.message)
              ? error.message : "GitHub archive unavailable. Check network access, repository permissions and archive safety limits.";
            facts[offset] = { ...facts[offset], unavailable: reason };
          }
        }
        if (cached) {
          facts[offset] = {
            ...facts[offset],
            ...(cached.tool === "git" ? { commit: cached.revision } : { source_revision: cached.revision }),
            source_digest: cached.digest,
            source_tool: cached.tool,
            checkout: `intake://${project.id}/${source.id}`,
          };
          hostPath = cached.checkout;
        } else if (strict) throw new Error("project-source-unavailable");
      } else if (strict) {
        throw new Error("project-source-unavailable");
      } else continue;
      if ((strict && source.kind !== "repo_url" || options.native && source.metadata.format === authoredProjectSourceFormat) && !hostPath) {
        throw new Error("project-source-unavailable");
      }
      if (hostPath) mounts.push({ source: hostPath, index });
    }
    const mounted = new Map(mounts.map(({ index, source }) => [index, source]));
    return {
      mounts, close,
      facts: facts.map((fact, offset) => {
        const path = mounted.get(offset + 1);
        if (!path) return fact;
        if (!options.native) return { ...fact, containerPath: projectSourceRoot + "/" + (offset + 1) };
        return fact.kind === "repo_url" || project.sources[offset].metadata.format === authoredProjectSourceFormat
          ? { ...fact, folder: path } : fact;
      }),
    };
  } catch (error) {
    close();
    throw error;
  }
}

export type PreparedProjectSources = Awaited<ReturnType<typeof prepareProjectSources>>;
export type PrepareProjectSources = (project: Project, options?: PrepareProjectSourcesOptions) => Promise<PreparedProjectSources | undefined>;

/** Lists entry points declared by the project sources available to this attempt. */
export async function mountedProjectTools(prepared: PreparedProjectSources | undefined, container: boolean) {
  if (!prepared) return [];
  return (await Promise.all(prepared.mounts.map(async ({ source, index }) => {
    try {
      const root = realpathSync(source);
      const manifest = join(root, "package.json");
      const info = lstatSync(manifest);
      if (!info.isFile() || !info.size || info.size > 64 * 1024 || !inside(root, realpathSync(manifest))) return;
      const mode = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      const handle = await open(manifest, mode);
      let data: Record<string, unknown>;
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size) return;
        const bytes = new Uint8Array(info.size);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        const current = await handle.stat();
        if (bytesRead !== bytes.length || current.size !== info.size || current.mtimeMs !== info.mtimeMs) return;
        data = JSON.parse(new TextDecoder().decode(bytes));
      } finally {
        await handle.close();
      }
      const entries: { name: string; argv: string[] }[] = [];
      const validName = (name: string) => /^[a-z0-9][a-z0-9:_-]{0,79}$/i.test(name);
      if (data.scripts && typeof data.scripts === "object" && !Array.isArray(data.scripts)) {
        for (const [name, script] of Object.entries(data.scripts).slice(0, 32)) {
          if (validName(name) && typeof script === "string" && script.trim()) entries.push({ name, argv: ["bun", "--bun", "run", name] });
        }
      }
      const bins = typeof data.bin === "string" && typeof data.name === "string"
        ? { [data.name.split("/").at(-1)!]: data.bin } : data.bin;
      if (bins && typeof bins === "object" && !Array.isArray(bins)) {
        for (const [name, path] of Object.entries(bins).slice(0, 16)) {
          if (!validName(name) || typeof path !== "string" || !/^(?:\.\/)?[a-z0-9_][a-z0-9_./-]*\.[cm]?[jt]sx?$/i.test(path)) continue;
          try {
            const entry = resolve(root, path);
            if (inside(root, realpathSync(entry)) && lstatSync(entry).isFile()) {
              entries.push({ name, argv: ["bun", "./" + path.replace(/^\.\//, "")] });
            }
          } catch { /* The entry is unavailable in this published source. */ }
        }
      }
      if (!entries.length) return;
      const fact = prepared.facts[index - 1];
      const identifier = (value: unknown) => typeof value === "string" && /^[a-z0-9@._/:+-]{1,160}$/i.test(value) ? value : undefined;
      return {
        sourceIndex: index,
        cwd: container ? projectSourceRoot + "/" + index : root,
        package: identifier(data.name),
        version: identifier(data.version),
        revision: identifier(fact?.commit ?? fact?.source_revision ?? fact?.source_digest),
        entries,
      };
    } catch {
      return;
    }
  }))).filter(entry => entry !== undefined);
}

export function adoptForemanCheckouts(project: Project, workspace: string, factoryRoot: string) {
  const fetcher = new SourceFetcher({ cacheRoot: join(factoryRoot, "source-cache") });
  return project.sources.flatMap((source, offset) => {
    if (source.kind !== "repo_url" || !source.repoUrl || fetcher.cached(source.repoUrl)) return [];
    const candidates = [join(workspace, `project-${offset + 1}`), ...(offset === 0 ? [join(workspace, "project")] : [])];
    const checkout = candidates.find((candidate) => {
      try {
        return existsSync(candidate) && lstatSync(candidate).isDirectory()
          && readdirSync(candidate).some((name) => name !== ".mao-source.json");
      } catch { return false; }
    });
    const adopted = checkout && fetcher.adopt(source.repoUrl, checkout);
    return adopted ? [{ projectId: project.id, sourceId: source.id, revision: adopted.revision, digest: adopted.digest, tool: adopted.tool }] : [];
  });
}

/** A usable source can be mounted by the Machine without host-side network access. */
export async function verifyForemanProjectSources(project: Project, prepare: PrepareProjectSources): Promise<boolean> {
  if (!project.sources.length) return requirementsOnlySourceReady(project);
  const prepared = await prepare(project, { cloneRepositories: false, strict: true }).catch(() => undefined);
  if (!prepared) return false;
  try {
    return project.sources.every((_, offset) => prepared.mounts.some(({ index }) => index === offset + 1));
  } finally {
    prepared.close();
  }
}
