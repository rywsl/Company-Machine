import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { chmod, mkdir, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { visitZipFiles, writeArchiveStream } from "./business-archive-files";
import { runCommand, type CommandRunner } from "../runtime/podman";
import { resolveGitExecutable } from "../runtime/git";
import { repositoryReference } from "./project-sources";

export type SourceFetchResult = {
  checkout: string;
  revision: string;
  digest: string;
  tool: "git" | "github-archive";
};

export type SourceFetcherOptions = {
  cacheRoot: string;
  runner?: CommandRunner;
  fetcher?: typeof fetch;
  gitExecutable?: string;
  archiveLimitBytes?: number;
};

export class SourceToolUnavailableError extends Error {
  readonly code = "SOURCE_TOOL_UNAVAILABLE";
  readonly tool: string;
  readonly source: string;

  constructor(tool: string, source: string) {
    super(`source tool ${tool} is unavailable for ${source}`);
    this.name = "SourceToolUnavailableError";
    this.tool = tool;
    this.source = source;
  }
}

type CachedSource = SourceFetchResult & { url: string };
const DEFAULT_ARCHIVE_LIMIT = 512 * 1024 * 1024;
const archiveTooLarge = () => new Error("source repository archive exceeds the configured limit");

function digest(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function cacheKey(url: string): string {
  return createHash("sha256").update(url).digest("hex");
}

function githubRepository(url: string): { owner: string; repository: string } | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== "https://github.com" || parsed.username || parsed.password || parsed.search || parsed.hash) return undefined;
    const parts = parsed.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts.length !== 2) return undefined;
    const repository = parts[1].replace(/\.git$/i, "");
    if (![parts[0], repository].every(name => /^[A-Za-z0-9_.-]+$/.test(name) && name !== "." && name !== "..")) return undefined;
    return { owner: parts[0], repository };
  } catch {
    return undefined;
  }
}

export function githubArchiveApiUrl(url: string): string | undefined {
  const repository = githubRepository(url);
  return repository ? `https://api.github.com/repos/${repository.owner}/${repository.repository}` : undefined;
}

function readCache(path: string, url: string): SourceFetchResult | undefined {
  const metadataPath = join(path, ".mao-source.json");
  if (!existsSync(path) || !existsSync(metadataPath)) return undefined;
  try {
    const cached = JSON.parse(readFileSync(metadataPath, "utf8")) as CachedSource;
    if (cached.url !== url || !cached.checkout || cached.checkout !== path || !cached.revision || !cached.digest || !cached.tool) return undefined;
    if (!lstatSync(path).isDirectory()) return undefined;
    return { checkout: cached.checkout, revision: cached.revision, digest: cached.digest, tool: cached.tool };
  } catch {
    return undefined;
  }
}

async function extractRepository(archive: string, checkout: string, limit: number, signal: AbortSignal) {
  let prefix: string | undefined;
  let count = 0;
  let files = 0;
  try {
    await visitZipFiles(archive, async ({ name, mode, size, extract }) => {
      signal.throwIfAborted();
      if (++count > 100_000 || size > limit) throw archiveTooLarge();
      limit -= size;
      const separator = name.indexOf("/");
      prefix ??= name.slice(0, separator + 1);
      const relative = name.slice(separator + 1);
      const type = mode & 0xf000;
      if (!prefix || !name.startsWith(prefix) || /(^|\/)\.git(\/|$)/i.test(relative)
        || /^\.mao-source\.json(\/|$)/i.test(relative)) throw new Error("source archive contains an unsafe path");
      const target = join(checkout, relative);
      if (name.endsWith("/")) {
        if (size || (type && type !== 0x4000)) throw new Error("invalid source archive directory");
        await mkdir(target, { recursive: true });
        return;
      }
      if (type && type !== 0x8000) throw new Error("source archive contains a link or special file");
      await extract(target);
      if (process.platform !== "win32" && (mode & 0o111)) await chmod(target, 0o755);
      files++;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "unsafe business archive path") throw new Error("source archive contains an unsafe path");
    throw error;
  }
  if (!files) throw new Error("source archive contains no files");
}

export class SourceFetcher {
  private readonly runner: CommandRunner;
  private readonly fetcher: typeof fetch;
  private readonly archiveLimitBytes: number;
  private readonly inFlight = new Map<string, Promise<SourceFetchResult>>();

  constructor(private readonly options: SourceFetcherOptions) {
    this.runner = options.runner ?? runCommand;
    this.fetcher = options.fetcher ?? fetch;
    this.archiveLimitBytes = options.archiveLimitBytes ?? DEFAULT_ARCHIVE_LIMIT;
    if (!Number.isSafeInteger(this.archiveLimitBytes) || this.archiveLimitBytes < 1) throw new Error("invalid source archive size limit");
    mkdirSync(resolve(options.cacheRoot), { recursive: true });
  }

  fetch(url: string): Promise<SourceFetchResult> {
    const reference = repositoryReference(url, "intake");
    if (!reference) return Promise.reject(new Error("project-repository-invalid"));
    const existing = this.inFlight.get(reference);
    if (existing) return existing;
    const pending = this.fetchInternal(reference).finally(() => {
      if (this.inFlight.get(reference) === pending) this.inFlight.delete(reference);
    });
    this.inFlight.set(reference, pending);
    return pending;
  }

  /** Native Foreman execution may hydrate a declared GitHub source, never clone an arbitrary URL. */
  async fetchMissingGithubArchive(url: string, signal: AbortSignal): Promise<SourceFetchResult | undefined> {
    const reference = repositoryReference(url, "intake");
    const github = reference && githubRepository(reference);
    if (!reference || !github || this.git()) return;
    const root = join(resolve(this.options.cacheRoot), cacheKey(reference));
    return this.cached(reference) ?? this.githubArchive(reference, github.owner, github.repository, root, join(root, "checkout"), signal);
  }

  /**
   * Returns a checkout already owned by the platform cache without starting a
   * network fetch or invoking Git. Trusted Foreman may populate this cache
   * inside its workspace before a later Machine or Operator starts.
   */
  cached(url: string): SourceFetchResult | undefined {
    const reference = repositoryReference(url, "intake");
    if (!reference) return undefined;
    const checkout = join(resolve(this.options.cacheRoot), cacheKey(reference), "checkout");
    return readCache(checkout, reference);
  }

  /** Adopt a checkout prepared by a trusted Foreman container into the
   * platform cache so later Operators do not need a host Git installation. */
  adopt(url: string, checkout: string): SourceFetchResult | undefined {
    const reference = repositoryReference(url, "intake");
    const sourcePath = resolve(checkout);
    if (!reference || !existsSync(sourcePath) || !lstatSync(sourcePath).isDirectory()) return undefined;
    const root = join(resolve(this.options.cacheRoot), cacheKey(reference));
    const target = join(root, "checkout");
    const cached = readCache(target, reference);
    if (cached) return cached;
    const metadataPath = join(sourcePath, ".mao-source.json");
    let metadata: Partial<SourceFetchResult> & { url?: string } = {};
    try {
      if (existsSync(metadataPath)) metadata = JSON.parse(readFileSync(metadataPath, "utf8")) as typeof metadata;
    } catch {
      metadata = {};
    }
    if (metadata.url !== undefined && metadata.url !== reference) return undefined;
    const revision = typeof metadata.revision === "string" && metadata.revision.length > 0
      ? metadata.revision : `foreman:${digest(new TextEncoder().encode(reference + ":" + statSync(sourcePath).mtimeMs))}`;
    const sourceDigest = typeof metadata.digest === "string" && /^sha256:[0-9a-f]{64}$/.test(metadata.digest)
      ? metadata.digest : digest(new TextEncoder().encode(reference + ":" + revision));
    const temporary = mkdtempSync(join(resolve(this.options.cacheRoot), ".source-adopt-"));
    const temporaryCheckout = join(temporary, "checkout");
    try {
      cpSync(sourcePath, temporaryCheckout, { recursive: true, force: false });
      const result: SourceFetchResult = { checkout: target, revision, digest: sourceDigest, tool: metadata.tool === "github-archive" ? "github-archive" : "git" };
      this.commitCache(temporary, root, temporaryCheckout, result, reference);
      return result;
    } catch {
      rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
      return undefined;
    }
  }

  private git() {
    return this.options.gitExecutable !== undefined
      ? this.options.gitExecutable || undefined
      : Bun.which("git") ? resolveGitExecutable() : undefined;
  }

  private async fetchInternal(url: string): Promise<SourceFetchResult> {
    const root = join(resolve(this.options.cacheRoot), cacheKey(url));
    const checkout = join(root, "checkout");
    const cached = readCache(checkout, url);
    if (cached) return cached;
    const git = this.git();
    if (git) return this.clone(url, root, checkout, git);
    const github = githubRepository(url);
    if (!github) throw new SourceToolUnavailableError("git", url);
    return this.githubArchive(url, github.owner, github.repository, root, checkout);
  }

  private async clone(url: string, root: string, checkout: string, git: string): Promise<SourceFetchResult> {
    const temporary = mkdtempSync(join(resolve(this.options.cacheRoot), ".source-fetch-"));
    const temporaryCheckout = join(temporary, "checkout");
    try {
      const cloned = await this.runner([git, "clone", "--depth", "1", "--no-tags", "--", url, temporaryCheckout], {
        timeoutMs: 180_000,
        env: { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" },
      });
      if (cloned.exitCode !== 0) throw new Error("project repository clone failed");
      const revision = await this.runner([git, "-C", temporaryCheckout, "rev-parse", "HEAD"], {
        timeoutMs: 30_000,
        env: { GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" },
      });
      const commit = new TextDecoder().decode(revision.stdout).trim();
      if (revision.exitCode !== 0 || !/^[0-9a-f]{40}$/i.test(commit)) throw new Error("project repository revision is invalid");
      const result: SourceFetchResult = { checkout, revision: commit, digest: `sha256:${commit}`, tool: "git" };
      this.commitCache(temporary, root, temporaryCheckout, result, url);
      return result;
    } finally {
      if (existsSync(temporary)) rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private async githubArchive(url: string, owner: string, repository: string, root: string, checkout: string, cancellation?: AbortSignal): Promise<SourceFetchResult> {
    const deadline = AbortSignal.timeout(180_000);
    const signal = cancellation ? AbortSignal.any([deadline, cancellation]) : deadline;
    signal.throwIfAborted();
    const apiUrl = `https://api.github.com/repos/${owner}/${repository}`;
    const metadata = await this.fetcher(apiUrl, { signal, redirect: "error", headers: { accept: "application/vnd.github+json", "user-agent": "mao-source-fetcher" } });
    if (!metadata.ok || !metadata.body) throw new Error(`source repository metadata unavailable (${metadata.status})`);
    let metadataBudget = 1024 * 1024;
    const limited = metadata.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        metadataBudget -= chunk.byteLength;
        if (metadataBudget < 0) throw new Error("source repository metadata exceeds the configured limit");
        controller.enqueue(chunk);
      },
    }));
    const data = await new Response(limited).json() as { default_branch?: unknown };
    const branch = data.default_branch;
    if (typeof branch !== "string" || branch.split("/").some(part => !part || part === "." || part === "..")) throw new Error("source repository branch unavailable");
    const archiveResponse = await this.fetcher(`https://codeload.github.com/${owner}/${repository}/zip/refs/heads/${encodeURIComponent(branch)}`, { signal, redirect: "error", headers: { accept: "application/octet-stream", "user-agent": "mao-source-fetcher" } });
    if (!archiveResponse.ok || !archiveResponse.body) throw new Error(`source repository archive unavailable (${archiveResponse.status})`);
    if (Number(archiveResponse.headers.get("content-length")) > this.archiveLimitBytes) {
      await archiveResponse.body.cancel();
      throw archiveTooLarge();
    }
    const temporary = mkdtempSync(join(resolve(this.options.cacheRoot), ".source-fetch-"));
    const archive = join(temporary, "source.zip");
    try {
      const hash = createHash("sha256");
      let remaining = this.archiveLimitBytes;
      await writeArchiveStream(archive, archiveResponse.body, undefined, chunk => {
        signal.throwIfAborted();
        remaining -= chunk.length;
        if (remaining < 0) throw archiveTooLarge();
        hash.update(chunk);
      });
      const temporaryCheckout = join(temporary, "checkout");
      mkdirSync(temporaryCheckout, { recursive: true });
      await extractRepository(archive, temporaryCheckout, this.archiveLimitBytes, signal);
      await unlink(archive);
      signal.throwIfAborted();
      const sourceDigest = "sha256:" + hash.digest("hex");
      const result: SourceFetchResult = { checkout, revision: `archive:${sourceDigest}`, digest: sourceDigest, tool: "github-archive" };
      this.commitCache(temporary, root, temporaryCheckout, result, url);
      return result;
    } finally {
      if (existsSync(temporary)) rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private commitCache(temporary: string, root: string, temporaryCheckout: string, result: SourceFetchResult, url: string): void {
    mkdirSync(resolve(this.options.cacheRoot), { recursive: true });
    mkdirSync(root, { recursive: true });
    const metadataPath = join(temporaryCheckout, ".mao-source.json");
    writeFileSync(metadataPath, JSON.stringify({ ...result, url }, null, 2) + "\n", "utf8");
    if (existsSync(root)) {
      const current = readCache(result.checkout, url);
      if (current) return;
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
    renameSync(temporary, root);
  }
}
