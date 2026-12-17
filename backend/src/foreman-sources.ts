import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractAuthoredProjectSource, readAuthoredProjectSourceArchive } from "./authored-project-source";
import { digestBytes } from "./legacy/foundation";
import type { Project } from "./models";
import type { BlobProvider } from "./providers";
import type { AsyncStateDatabase, StateDatabase } from "./state-database";
import { projectSourceFacts } from "./project-sources";
import { projectSourceRoot, type PrepareProjectSources, type PreparedProjectSources, type ProjectSourceMount } from "./project-source-mounts";
import { promptText } from "./prompt-catalog";
import type { PlatformLocale } from "./platform-settings";
import { redactForemanText } from "./foreman-credentials";
import { attachmentDigests, attachmentKey } from "./foreman-attachments";

/** Owns both normal cleanup and completion of a source lookup after cancellation. */
export class ForemanSources {
  private prepared?: PreparedProjectSources;
  private readonly loading = new AbortController();
  private closed = false;
  private readonly uploads: ProjectSourceMount[] = [];
  get mounts() {
    if (!this.container) return;
    return this.uploads.length ? [...(this.prepared?.mounts ?? []), ...this.uploads] : this.prepared?.mounts;
  }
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

  async prepareUploads(db: StateDatabase | AsyncStateDatabase, blob: Pick<BlobProvider, "get"> | undefined,
    scope: { inboxId: string; systemId?: string; projectId?: string }, container: boolean, locale: PlatformLocale): Promise<string> {
    if (!blob || this.closed) return "";
    // Project requests and chat attachments have distinct grants. A chat
    // grant can only be issued by the store, never by message metadata.
    const rows = await db.query<{ business_system_id: string | null; project_id: string | null; payload: string; answer: string }>(
      `SELECT business_system_id,project_id,payload,answer FROM human_action_cards
       WHERE kind='foreman_question' AND status='answered' AND (source_ref=? OR source_ref IN
         (SELECT id FROM foreman_plans WHERE execution_id=? AND status='executing'))
       ORDER BY created_at,id`).all(scope.inboxId, scope.inboxId);
    const uploads: { digest: string; requestId?: string; chat?: boolean }[] = [];
    for (const row of rows) {
      const payload = JSON.parse(row.payload);
      if (payload.input !== "project_upload") continue;
      if ((row.business_system_id ?? undefined) !== scope.systemId || (row.project_id ?? undefined) !== scope.projectId) {
        throw new Error("project-source-out-of-scope");
      }
      const answer = JSON.parse(row.answer);
      if (answer?.action !== "upload" || !/^sha256:[0-9a-f]{64}$/.test(answer.digest)) throw new Error("project-upload-invalid");
      uploads.push({ digest: answer.digest, requestId: payload.requestId });
    }
    const key = db.dialect === "mysql" ? "`key`" : "key";
    const grant = await db.query<{ value: string }>(`SELECT value FROM platform_kv WHERE ${key}=?`).get(attachmentKey(scope.inboxId));
    if (grant) {
      const owner = await db.query<{ metadata: string }>(
        "SELECT m.metadata FROM foreman_outbox f JOIN business_talk_messages m ON m.id=f.message_id WHERE f.id=?"
      ).get(scope.inboxId);
      const metadata = owner && JSON.parse(owner.metadata);
      if (!metadata || metadata.business_system_id !== scope.systemId || metadata.project_id !== scope.projectId) {
        throw new Error("project-source-out-of-scope");
      }
      for (const digest of attachmentDigests(JSON.parse(grant.value))) uploads.push({ digest, chat: true });
    }
    const facts = [];
    const attachments = [];
    let index = this.prepared?.facts.length ?? 0;
    for (const upload of uploads) {
      if (this.closed) return "";
      const bytes = await blob.get(upload.digest);
      if (this.closed) return "";
      if (digestBytes(bytes) !== upload.digest) throw new Error("project-upload-checksum-mismatch");
      const files = await readAuthoredProjectSourceArchive(bytes);
      if (this.closed) return "";
      const source = mkdtempSync(join(realpathSync(tmpdir()), "mao-foreman-upload-"));
      try {
        await extractAuthoredProjectSource(files, source);
        this.loading.signal.throwIfAborted();
      } catch (error) {
        rmSync(source, { recursive: true, force: true, maxRetries: 3 });
        throw error;
      }
      this.container = container;
      this.uploads.push({ index: ++index, source });
      const path = container ? projectSourceRoot + "/" + index : source;
      if (upload.chat) attachments.push({ fileCount: files.size, path });
      else facts.push({ requestId: upload.requestId, fileCount: files.size, path });
    }
    return (facts.length ? promptText(locale, "foreman.uploadTask", { sources: JSON.stringify(facts) }) : "")
      + (attachments.length ? promptText(locale, "foreman.attachments", { sources: JSON.stringify(attachments) }) : "");
  }

  close() {
    this.closed = true;
    this.loading.abort();
    this.prepared?.close();
    this.prepared = undefined;
    for (const { source } of this.uploads.splice(0)) rmSync(source, { recursive: true, force: true, maxRetries: 3 });
  }
}
