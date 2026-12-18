import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { digestBytes } from "./legacy/foundation";
import { revisionPattern } from "./factory-releases";
import type { SourceReleaseRegistration } from "./factory-release-builder";
import type { ManagedDatabase } from "./sqlite";

const pathPattern = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,220}$/;
const forbidden = /^(?:deploy\/|prompts\/|evals\/|tools\/|spec\/mrl\/constitution\/|\.github\/|package\.json$|bun\.lock$|frontend\/package\.json$|backend\/src\/(?:prompt-[a-z-]+|factory-(?:source-candidates|maintenance|release-builder|releases)|constitution-(?:authority|governance)|cli|management-capabilities|foreman-mailbox)\.ts$)/i;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/;
const encoder = new TextEncoder();
const digestPattern = /^sha256:[a-f0-9]{64}$/;

export type CandidateFileEdit = { path: string; expected: string | null; content: string | null };
type Workspace = { id: string; owner: string; base: string; revision: string | null; request: string | null };
type GitOptions = { allowMissing?: boolean; stdin?: string };
const utf8 = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

export function candidatePath(path: string) {
  return pathPattern.test(path) && !path.split("/").some(part => !part || part === "." || part === ".." || part.endsWith("."))
    && !forbidden.test(path);
}

/** Git state for candidates is outside the source repository and the sealed release slots. */
export class FactorySourceCandidates {
  constructor(private readonly db: ManagedDatabase, private readonly reg: SourceReleaseRegistration,
    private readonly active: () => string) {
    if (!reg.candidateRepository || !reg.candidatePaths?.length) throw new Error("candidate-source-unregistered");
    this.db.exec("CREATE TABLE IF NOT EXISTS release_source_workspaces(id TEXT PRIMARY KEY, owner TEXT NOT NULL, base TEXT NOT NULL, revision TEXT, request TEXT)");
    if (!existsSync(reg.candidateRepository)) mkdirSync(reg.candidateRepository, { mode: 0o750 });
    if (!existsSync(join(reg.candidateRepository, "HEAD"))) this.git(reg.candidateRepository, ["init", "--bare", "--template="]);
  }

  private git(repository: string, args: string[], { allowMissing, stdin }: GitOptions = {}) {
    const input: Parameters<typeof Bun.spawnSync>[1] & { stdin?: Uint8Array } = {
      stdout: "pipe", stderr: "ignore", timeout: 15_000, ...(stdin !== undefined && { stdin: encoder.encode(stdin) }),
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
        GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_AUTHOR_NAME: "MAO host maintenance", GIT_AUTHOR_EMAIL: "maintenance@factory.invalid",
        GIT_COMMITTER_NAME: "MAO host maintenance", GIT_COMMITTER_EMAIL: "maintenance@factory.invalid" },
    };
    const result = Bun.spawnSync([this.reg.git, "--no-replace-objects", "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`, "-C", repository, ...args], input);
    if (result.exitCode === 0) return result.stdout;
    if (allowMissing) return;
    throw new Error("candidate-source-git-failed");
  }

  begin(owner: string, id: string, base: string) {
    if (!identifier.test(owner) || !identifier.test(id) || !revisionPattern.test(base)) throw new Error("candidate-workspace-invalid");
    if (base !== this.active()) throw new Error("candidate-base-changed");
    const repository = this.reg.candidateRepository!;
    if (!this.git(repository, ["cat-file", "-e", base + "^{commit}"], { allowMissing: true })) {
      this.git(repository, ["-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-write-fetch-head", "--", this.reg.repository, base]);
    }
    return this.db.transaction(() => {
      if (base !== this.active()) throw new Error("candidate-base-changed");
      const prior = this.db.query<Workspace>("SELECT * FROM release_source_workspaces WHERE id=?").get(id);
      if (prior && (prior.owner !== owner || prior.base !== base)) throw new Error("candidate-workspace-conflict");
      if (!prior) {
        const ref = `refs/workspaces/${id}`;
        const pinned = this.git(repository, ["rev-parse", "--verify", ref], { allowMissing: true });
        if (pinned && utf8(pinned).trim() !== base) throw new Error("candidate-workspace-conflict");
        if (!pinned) this.git(repository, ["update-ref", ref, base, "0".repeat(base.length)]);
        this.db.query("INSERT INTO release_source_workspaces(id,owner,base) VALUES(?,?,?)").run(id, owner, base);
      }
      return { id, base, revision: prior?.revision ?? null, paths: this.reg.candidatePaths };
    }).immediate();
  }

  private workspace(owner: string, id: string) {
    if (!identifier.test(owner) || !identifier.test(id)) throw new Error("candidate-workspace-invalid");
    const workspace = this.db.query<Workspace>("SELECT * FROM release_source_workspaces WHERE id=? AND owner=?").get(id, owner);
    if (!workspace) throw new Error("candidate-workspace-missing");
    return workspace;
  }

  private path(path: string) {
    if (!candidatePath(path) || !this.reg.candidatePaths!.some(prefix => path === prefix || path.startsWith(prefix + "/"))) {
      throw new Error("candidate-path-forbidden");
    }
    return path;
  }

  private file(ref: string, path: string) {
    const repository = this.reg.candidateRepository!;
    const entry = this.git(repository, ["ls-tree", "-l", ref, "--", path]);
    const [mode, , , rawSize] = utf8(entry!).trim().split(/\s+/);
    if (!mode.trim()) return;
    if (mode !== "100644" && mode !== "100755") throw new Error("candidate-path-forbidden");
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size) || size > 128 * 1024) throw new Error("candidate-file-too-large");
    const bytes = this.git(repository, ["show", ref + ":" + path])!;
    if (bytes.includes(0)) throw new Error("candidate-file-not-text");
    return { mode, digest: digestBytes(bytes), content: utf8(bytes) };
  }

  read(owner: string, id: string, path: string) {
    const workspace = this.workspace(owner, id);
    const safe = this.path(path);
    const file = this.file(workspace.revision ?? workspace.base, safe);
    return { path: safe, digest: file?.digest ?? null, content: file?.content ?? null };
  }

  commit(owner: string, id: string, base: string, message: string, edits: CandidateFileEdit[]) {
    const workspace = this.workspace(owner, id);
    if (!revisionPattern.test(base) || base !== workspace.base || !message.trim() || message.length > 300
      || !Array.isArray(edits) || !edits.length || edits.length > 16) throw new Error("candidate-edit-invalid");
    const seen = new Set<string>();
    for (const edit of edits) {
      if (!edit || Object.keys(edit).length !== 3 || typeof edit.path !== "string"
        || (edit.expected !== null && (typeof edit.expected !== "string" || !digestPattern.test(edit.expected)))
        || (edit.content !== null && (typeof edit.content !== "string" || edit.content.includes("\0") || encoder.encode(edit.content).length > 128 * 1024))) {
        throw new Error("candidate-edit-invalid");
      }
      this.path(edit.path);
      if (seen.has(edit.path.toLowerCase())) throw new Error("candidate-edit-conflict");
      seen.add(edit.path.toLowerCase());
    }
    const request = digestBytes(encoder.encode(JSON.stringify({ message, edits })));
    const repository = this.reg.candidateRepository!;
    return this.db.transaction(() => {
      const current = this.workspace(owner, id);
      if (current.revision) {
        if (current.request !== request) throw new Error("candidate-workspace-committed");
        return { id, base, revision: current.revision };
      }
      if (this.active() !== base) throw new Error("candidate-base-changed");
      const argumentsByPath = new Map<string, string>();
      for (const edit of edits) {
        const file = this.file(base, edit.path);
        if ((file?.digest ?? null) !== edit.expected) throw new Error("candidate-file-changed");
        if ((!file && edit.content === null) || file?.content === edit.content) continue;
        const blob = edit.content === null ? undefined : utf8(this.git(repository, ["hash-object", "-w", "--stdin"], { stdin: edit.content })!).trim();
        const line = blob ? `${file?.mode ?? "100644"} ${blob}\t${edit.path}\n` : `0 ${"0".repeat(base.length)}\t${edit.path}\n`;
        argumentsByPath.set(edit.path, line);
      }
      if (!argumentsByPath.size) throw new Error("candidate-edit-empty");
      const ref = `refs/candidates/${id}`;
      const receipt = this.git(repository, ["rev-parse", "--verify", ref], { allowMissing: true });
      if (receipt) {
        const revision = utf8(receipt).trim();
        const detail = utf8(this.git(repository, ["show", "-s", "--format=%P%n%B", revision])!).trimEnd();
        if (detail !== base + "\n" + message.trim() + "\n\nMAO candidate request " + request) throw new Error("candidate-workspace-committed");
        this.db.query("UPDATE release_source_workspaces SET revision=?,request=? WHERE id=?").run(revision, request, id);
        return { id, base, revision };
      }
      this.git(repository, ["read-tree", base]);
      try {
        this.git(repository, ["update-index", "--index-info"], { stdin: [...argumentsByPath.values()].join("") });
        const object = utf8(this.git(repository, ["write-tree"])!).trim();
        const revision = utf8(this.git(repository, ["-c", "commit.gpgsign=false", "commit-tree", object, "-p", base, "-m", message.trim(), "-m", "MAO candidate request " + request])!).trim();
        this.git(repository, ["update-ref", ref, revision, "0".repeat(base.length)]);
        this.db.query("UPDATE release_source_workspaces SET revision=?,request=? WHERE id=?").run(revision, request, id);
        return { id, base, revision };
      } finally {
        this.git(repository, ["read-tree", "--empty"]);
      }
    }).immediate();
  }
}
