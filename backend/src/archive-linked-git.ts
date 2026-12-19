import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import type { BlobProvider } from "./providers";
import { gitBundle, loose, publishedPrefix, readGitBundle, sha1 as objectDigest, validRef, type GitObjects } from "./machine-git-pack";

const sha1 = /^[a-f0-9]{40}$/;
const branchPrefix = "refs/heads/";
const draftPrefix = "refs/mao/drafts/";
const commitIdentity = /^(?:author|committer) (.+) -?\d+ [+-]\d{4}$/;
const jsonFilename = /\.(?:json|jsonl|ndjson)$/i;
const operationTimeout = 120_000;
type GitObject = "blob" | "tree" | "commit";
type BlobRewrite = (bytes: Uint8Array) => Uint8Array;

function invalid(): never { throw new Error("invalid Machine Git archive"); }

class GitArchive {
  readonly directory: string;
  private readonly env: Record<string, string>;

  constructor(private readonly root: string) {
    this.directory = join(root, "repository");
    this.env = Object.fromEntries(["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"].flatMap(key =>
      process.env[key] ? [[key, process.env[key]!]] : []));
    Object.assign(this.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty-config"),
      GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" });
  }

  private command(args: string[]) {
    return [resolveGitExecutable(), "--no-pager", "-c", `core.hooksPath=${join(this.root, "no-hooks")}`, "-c", "protocol.allow=never", ...args];
  }

  async git(args: string[], input?: string, init = false) {
    const command = this.command(init ? args : [`--git-dir=${this.directory}`, ...args]);
    const child = Bun.spawn(command, { cwd: this.root, env: this.env, stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), operationTimeout);
    try {
      const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
      if (code !== 0) invalid();
      return output;
    } finally { clearTimeout(timer); }
  }

  async init() {
    await this.git(["init", "--bare", "--template=", "--initial-branch=main", "--object-format=sha1", this.directory], undefined, true);
  }

  objects() {
    const command = this.command([`--git-dir=${this.directory}`, "cat-file", "--batch"]);
    const child = Bun.spawn(command, { cwd: this.root, env: this.env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    const stdin = child.stdin;
    if (!stdin) { child.kill(); invalid(); }
    const reader = child.stdout.getReader();
    let chunk = Buffer.alloc(0);
    let cursor = 0;
    const refill = async () => {
      if (cursor < chunk.length) return;
      const read = await reader.read();
      if (read.done) invalid();
      chunk = Buffer.from(read.value.buffer, read.value.byteOffset, read.value.byteLength);
      cursor = 0;
    };
    return {
      async read(id: string, kind: GitObject) {
        const timer = setTimeout(() => child.kill(), operationTimeout);
        try {
          await stdin.write(id + "\n");
          if ("flush" in stdin && typeof stdin.flush === "function") await stdin.flush();
          let header = "";
          for (;;) {
            await refill();
            const end = chunk.indexOf(10, cursor);
            header += chunk.toString("ascii", cursor, end < 0 ? chunk.length : end);
            if (header.length > 100) invalid();
            cursor = end < 0 ? chunk.length : end + 1;
            if (end >= 0) break;
          }
          const [actualId, type, size, ...extra] = header.split(" ");
          const length = Number(size);
          if (actualId !== id || type !== kind || extra.length || !/^\d+$/.test(size) || !Number.isSafeInteger(length)) invalid();
          const body = Buffer.alloc(length);
          for (let offset = 0; offset < length;) {
            await refill();
            const count = Math.min(chunk.length - cursor, length - offset);
            chunk.copy(body, offset, cursor, cursor + count);
            offset += count;
            cursor += count;
          }
          await refill();
          if (chunk[cursor++] !== 10) invalid();
          return body;
        } finally { clearTimeout(timer); }
      },
      async close() {
        child.kill();
        reader.releaseLock();
        await child.exited;
      },
    };
  }

  // Write Git's loose object format so a large history needs only one cat-file process.
  async write(kind: GitObject, original: string, body: Uint8Array) {
    const header = Buffer.from(`${kind} ${body.byteLength}\0`);
    const id = createHash("sha1").update(header).update(body).digest("hex");
    if (id !== original) {
      const directory = join(this.directory, "objects", id.slice(0, 2));
      const source = new ReadableStream({ start(controller) {
        controller.enqueue(header);
        controller.enqueue(body);
        controller.close();
      } });
      const packed = await new Response(source.pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, id.slice(2)), new Uint8Array(packed), { mode: 0o600 });
    }
    return id;
  }
}

/** Rebuild the history reachable from the branches and draft refs used by Machine bundles. */
export async function rewriteLinkedGitBundle(blob: BlobProvider, digest: string, replace: BlobRewrite, replaceJson?: BlobRewrite):
Promise<{ digest: string; size: number; commits: Map<string, string> } | undefined> {
  const checkMetadata = (bytes: Uint8Array) => {
    const replacement = replace(new Uint8Array(bytes));
    if (replacement.length !== bytes.length || bytes.some((byte, index) => byte !== replacement[index])) {
      throw new Error("Machine Git archive contains a linked credential in metadata");
    }
  };
  const root = mkdtempSync(join(tmpdir(), "mao-linked-git-"));
  try {
    const git = new GitArchive(root);
    const original = join(root, "original.bundle");
    const replacement = join(root, "replacement.bundle");
    await blob.getFile(digest, original);
    const local = Bun.which("git") ? undefined : readGitBundle(await readFile(original));
    if (!local) await git.init();
    const refs = new Map<string, string>();
    const heads = local ? [...local.refs].map(([ref,id]) => id+" "+ref).join("\n")
      : (await git.git(["bundle", "list-heads", original])).trim();
    for (const row of heads.split("\n")) {
      const [id, ref, ...extra] = row.trimEnd().split(" ");
      if (!sha1.test(id) || !validRef(ref) || ref.startsWith(publishedPrefix)&&ref!==publishedPrefix+id || extra.length || refs.has(ref)) invalid();
      if (ref.startsWith(branchPrefix)) checkMetadata(Buffer.from(ref.slice(branchPrefix.length)));
      refs.set(ref, id);
    }
    if (!local) await git.git(["bundle", "unbundle", original]);
    const reader = local ? undefined : git.objects();
    const rewritten: GitObjects = new Map();
    const mappings: Record<GitObject, Map<string, string>> = { blob: new Map(), tree: new Map(), commit: new Map() };
    // The same Git blob can be referenced by ordinary, structured, and symlink entries.
    const jsonBlobs = new Map<string, string>();
    const active = new Set<string>();
    const rewrite = async (id: string, type: GitObject, json = false): Promise<string> => {
      const structured = type === "blob" && json && replaceJson;
      const mapping = structured ? jsonBlobs : mappings[type];
      const cached = mapping.get(id);
      if (cached) return cached;
      if (active.has(id)) invalid();
      active.add(id);
      const object = local?.objects.get(id);
      if (local && object?.kind !== type) invalid();
      const raw = object ? Buffer.from(object.body) : await reader!.read(id, type);
      let updated: Uint8Array = raw;
      if (type === "blob") {
        updated = (structured || replace)(raw);
      } else if (type === "tree") {
        for (let offset = 0; offset < raw.length;) {
          const space = raw.indexOf(32, offset);
          const end = raw.indexOf(0, offset);
          if (space <= offset || space >= end - 1 || end + 21 > raw.length) invalid();
          const mode = raw.toString("ascii", offset, space);
          const name = raw.subarray(space + 1, end);
          checkMetadata(name);
          offset = end + 21;
          if (mode === "160000") continue; // A gitlink names a commit in an external repository.
          if (!["40000", "100644", "100755", "120000"].includes(mode)) invalid();
          const previous = raw.toString("hex", end + 1, offset);
          const jsonFile = (mode === "100644" || mode === "100755") && jsonFilename.test(raw.toString("latin1", space + 1, end));
          const next = await rewrite(previous, mode === "40000" ? "tree" : "blob", jsonFile);
          if (next !== previous) raw.write(next, end + 1, 20, "hex");
        }
      } else {
        const boundary = raw.indexOf("\n\n");
        if (boundary < 45) invalid();
        const headers = raw.toString("latin1", 0, boundary);
        if (!/^tree [0-9a-f]{40}(?:\n|$)/.test(headers)) invalid();
        const lines = headers.split("\n");
        for (const [index, line] of lines.entries()) {
          if (line.startsWith("author ") || line.startsWith("committer ")) {
            const identity = commitIdentity.exec(line)?.[1];
            if (!identity) invalid();
            checkMetadata(Buffer.from(identity, "latin1"));
          }
          if (index !== 0 && !line.startsWith("parent ")) continue;
          const previous = line.slice(index === 0 ? 5 : 7);
          if (!sha1.test(previous)) invalid();
          const next = await rewrite(previous, index === 0 ? "tree" : "commit");
          if (next !== previous) lines[index] = (index === 0 ? "tree " : "parent ") + next;
        }
        // Latin-1 provides a one-to-one byte mapping for headers with a non-UTF-8 author name.
        updated = Buffer.concat([Buffer.from(lines.join("\n") + "\n\n", "latin1"), replace(raw.subarray(boundary + 2))]);
      }
      const next = local ? objectDigest(loose({kind:type,body:updated})) : await git.write(type, id, updated);
      if (local) rewritten.set(next, {kind:type,body:updated});
      mapping.set(id, next);
      active.delete(id);
      return next;
    };
    const updatedRefs = new Map<string, string>();
    let changed = false;
    try {
      for (const [ref, id] of refs) {
        const next = await rewrite(id, "commit");
        const updatedRef = ref === draftPrefix + id ? draftPrefix + next : ref===publishedPrefix+id?publishedPrefix+next:ref;
        const existing = updatedRefs.get(updatedRef);
        if (existing && existing !== next) invalid();
        updatedRefs.set(updatedRef, next);
        changed ||= id !== next;
      }
    } finally { await reader?.close(); }
    if (!changed) return undefined;
    if (local) {
      const bytes = gitBundle(updatedRefs,rewritten);
      return {digest: await blob.put(bytes), size: bytes.byteLength, commits:mappings.commit};
    }
    await git.git(["update-ref", "--stdin"], [...updatedRefs].map(([ref, id]) => `create ${ref} ${id}\n`).join(""));
    await git.git(["bundle", "create", replacement, "--branches", "--glob=" + draftPrefix + "*","--glob="+publishedPrefix+"*"]);
    const { size } = await stat(replacement);
    return { digest: await blob.putFile(replacement), size, commits: mappings.commit };
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}
