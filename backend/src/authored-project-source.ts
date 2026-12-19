import { constants, mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { digestBytes } from "./legacy/foundation";
import type { Project, ProjectSource } from "./models";
import type { BlobProvider } from "./providers";
import { repositoryReference } from "./project-sources";
import { writeBusinessZip } from "./business-archive-files";
import { createZip, readZip } from "./zip";

export const authoredProjectSourceFormat = "mao-project-source/v1";
/** Kept as a compatibility export; authored sources no longer have a product size cap. */
export const maxAuthoredProjectSourceSize = Number.MAX_SAFE_INTEGER;
const casReference = /^cas:\/\/sha256:[0-9a-f]{64}$/;

export type AuthoredProjectSnapshot = {
  kind: "uploaded_file";
  ref: string;
  size: number;
  metadata: { format: typeof authoredProjectSourceFormat; name: string; digest: string; revisions: string[]; upstream?: string };
};

export class AuthoredProjectSourceError extends Error {}

function invalidSource(message: string): never {
  throw new AuthoredProjectSourceError(message);
}

function excluded(name: string): boolean {
  const lower = name.toLowerCase();
  return [".git", ".mao-source.json", "node_modules", ".npmrc", ".netrc"].includes(lower)
    || (lower === ".env" || lower.startsWith(".env.")) && !/\.(example|sample|template)$/.test(lower);
}

function validSegment(name: string): boolean {
  return Boolean(name) && name !== "." && name !== ".." && !excluded(name)
    && !/[<>:"/\\|?*\u0000-\u001f\u007f]|[ .]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
}

export function validateFileNames(names: Iterable<string>): void {
  const paths = new Map<string, { path: string; file: boolean }>();
  let count = 0;
  for (const path of names) {
    count += 1;
    const parts = path.split("/");
    if (parts.length > 64 || !parts.every(validSegment)) invalidSource("项目源码包含不可移植路径");
    for (const [index] of parts.entries()) {
      const prefix = parts.slice(0, index + 1).join("/");
      const key = prefix.normalize("NFC").toLowerCase();
      const file = index === parts.length - 1;
      const current = paths.get(key);
      if (current && (current.path !== prefix || current.file !== file)) invalidSource("项目源码包含冲突路径");
      paths.set(key, { path: prefix, file });
    }
  }
  if (!count) invalidSource("项目源码文件数量无效");
}

function validateFiles(entries: ReadonlyMap<string, Uint8Array>): void {
  validateFileNames(entries.keys());
}

/** Use the same portable paths and exclusions as a snapshot of the Foreman's workspace. */
export async function archiveUploadedProject(files: FormDataEntryValue[], paths: FormDataEntryValue[]) {
  if (files.length !== paths.length) invalidSource("项目文件和相对路径不匹配");
  const selected = new Map<string, File>();
  for (const [index, file] of files.entries()) {
    const path = paths[index];
    if (typeof file === "string" || typeof path !== "string" || !file.name || path.split("/").at(-1) !== file.name) {
      invalidSource("项目文件和相对路径不匹配");
    }
    if (path.split("/").some(excluded)) continue;
    if (selected.has(path)) invalidSource("项目源码包含重复路径");
    if (new TextEncoder().encode(path).length > 0xffff) invalidSource("项目源码路径过长");
    selected.set(path, file);
  }
  validateFileNames(selected.keys());
  const entries = new Map<string, Uint8Array>();
  for (const [path, file] of selected) entries.set(path, new Uint8Array(await file.arrayBuffer()));
  const bytes = await createZip(entries);
  return { bytes, digest: digestBytes(bytes), fileCount: entries.size };
}

export async function readAuthoredProjectSourceArchive(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const entries = await readZip(bytes, undefined, { storedOnly: true });
  validateFiles(entries);
  return entries;
}

export function parseWorkspaceDirectory(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return;
  return value;
}

function workspaceRelativePath(workspace: string, directory: string, container: boolean): string {
  const input = container
    ? directory === "/workspace" || directory.startsWith("/workspace/") ? directory.slice("/workspace".length + 1) : directory
    : isAbsolute(directory) ? relative(workspace, directory) : directory;
  if (!input || input === ".") return "";
  const parts = input.replaceAll("\\", "/").split("/");
  if (parts.some((part) => part !== "." && !validSegment(part))) invalidSource("目录必须位于当前厂长工作区内");
  return parts.filter((part) => part !== ".").join("/");
}

type FileIdentity = { dev: number; ino: number; mode: number; size: number; mtimeMs: number; ctimeMs: number };

function sameFile(before: FileIdentity, after: FileIdentity): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.mode === after.mode
    && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

type WorkspaceSelection={
  changedPaths?:readonly string[];
  deletedPaths:readonly string[];
  baseline?:ReadonlyMap<string,{size:number;digest:string;executable?:boolean}>;
  largeFile?:(name:string,source:Awaited<ReturnType<typeof open>>,size:number)=>Promise<void>;
};

async function snapshotFiles(workspace: string, directory: string, container: boolean, streaming = false, allowEmpty = false, modes?:Map<string,boolean>,
  selection?:WorkspaceSelection) {
  const canonicalWorkspace = await realpath(workspace);
  let target = canonicalWorkspace;
  for (const part of workspaceRelativePath(workspace, directory, container).split("/").filter(Boolean)) {
    target = resolve(target, part);
    if (!(await lstat(target)).isDirectory()) invalidSource("项目来源目录必须是工作区内的普通目录");
  }

  const entries = new Map<string, Uint8Array>();
  const sources = new Map<string, string>();
  const names=new Set<string>();
  const deleted=new Set(selection?.deletedPaths);
  const requested=selection?.changedPaths;
  const selected=requested&&new Set(requested);
  const folders=new Set<string>();
  if(selected) {
    if(selected.size!==requested.length||!selected.size&&!deleted.size)invalidSource("请列出需要提交的文件");
    if(selected.size)validateFileNames(selected);
    for(const path of [...selected,...deleted]){
      if(selected.has(path)&&deleted.has(path))invalidSource("同一文件不能同时修改和删除");
      for(let at=path.indexOf("/");at>=0;at=path.indexOf("/",at+1))folders.add(path.slice(0,at));
    }
  }
  if(selection&&deleted.size!==selection.deletedPaths.length)invalidSource("请勿重复指定删除文件");
  if(deleted.size)validateFileNames(deleted);
  let scratch:Uint8Array|undefined;
  const visit = async (folder: string, prefix: string, depth: number) => {
    if (depth > 64) invalidSource("项目源码目录层级过深");
    const before = await lstat(folder);
    const canonical = await realpath(folder);
    const location = relative(canonicalWorkspace, canonical);
    if (!before.isDirectory() || canonical !== folder || location === ".." || location.startsWith(".." + sep) || isAbsolute(location)) {
      invalidSource("项目源码目录离开当前工作区");
    }
    for (const name of await readdir(folder)) {
      if (excluded(name)) continue;
      const entry = prefix + name;
      if(selected&&!selected.has(entry)&&!folders.has(entry)&&!deleted.has(entry))continue;
      if (!validSegment(name)) invalidSource("项目源码包含不可移植路径");
      const path = resolve(folder, name);
      const info = await lstat(path);
      if (info.isDirectory()) {
        if(selected?.has(entry))invalidSource("变更路径必须指向普通文件");
        if(!selected||folders.has(entry))await visit(path, entry + "/", depth + 1);
        continue;
      }
      if(deleted.has(entry))invalidSource("请先删除要移除的工作区文件");
      if(selected&&!selected.has(entry))continue;
      names.add(entry);
      if (!info.isFile() || info.nlink !== 1) invalidSource("项目源码只支持普通文件和目录");
      const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const opened = await handle.stat();
        if (!sameFile(info, opened) || opened.nlink !== 1 || await realpath(path) !== path) {
          invalidSource("项目源码在归档时发生改变，请保存后重试");
        }
        if (streaming) {
          if (!sameFile(opened, await handle.stat())) invalidSource("项目源码在归档时发生改变，请保存后重试");
          sources.set(entry, path);
        } else {
          // A bytewise digest, never a timestamp alone, decides whether an
          // unchanged workspace file can be inherited from the immutable tree.
          const prior=selection?.baseline?.get(entry);
          if(prior&&prior.size===info.size&&(process.platform==="win32"||!!prior.executable===!!(opened.mode&0o100))) {
            const hash=createHash("sha256");
            scratch??=new Uint8Array(512*1024);
            let offset=0;
            while(offset<info.size) {
              const read=await handle.read(scratch,0,Math.min(scratch.length,info.size-offset),offset);
              if(!read.bytesRead)invalidSource("工作区文件发生变化，请重新提交");
              hash.update(scratch.subarray(0,read.bytesRead));
              offset+=read.bytesRead;
            }
            if(!sameFile(opened,await handle.stat()))invalidSource("工作区文件发生变化，请重新提交");
            if("sha256:"+hash.digest("hex")===prior.digest)continue;
          }
          if(process.platform!=="win32")modes?.set(entry,Boolean(opened.mode & 0o100));
          if(selection?.largeFile&&info.size>8*1024*1024) {
            await selection.largeFile(entry,handle,info.size);
            if(!sameFile(opened,await handle.stat())||!sameFile(opened,await lstat(path)))invalidSource("工作区文件发生变化，请重新提交");
            continue;
          }
          const data = new Uint8Array(info.size);
          let bytesRead = 0;
          while (bytesRead < data.length) {
            const next = await handle.read(data, bytesRead, data.length - bytesRead, bytesRead);
            if (!next.bytesRead) break;
            bytesRead += next.bytesRead;
          }
          if (bytesRead !== info.size || !sameFile(opened, await handle.stat())) {
            invalidSource("项目源码在归档时发生改变，请保存后重试");
          }
          entries.set(entry, data);
        }
      } finally {
        await handle.close();
      }
    }
    if (!sameFile(before, await lstat(folder))) invalidSource("项目源码目录在归档时发生改变，请保存后重试");
  };
  await visit(target, "", 1);
  if(selected&&[...selected].some(path=>!names.has(path)))invalidSource("选定的工作区文件不存在");
  if (streaming) validateFileNames(sources.keys()); else if (names.size || !allowEmpty) validateFileNames(names);
  return { entries, sources, name: basename(target) + ".zip" };
}

/** Use the same traversal, symlink and concurrent edit checks for file-level Machine commits as for ZIP snapshots. */
export async function readWorkspaceFiles(workspace: string, directory: string, container: boolean, allowEmpty = false,modes?:Map<string,boolean>,
  selection?:WorkspaceSelection) {
  try { return (await snapshotFiles(workspace, directory, container, false, allowEmpty,modes,selection)).entries; }
  catch (error) {
    if (error instanceof AuthoredProjectSourceError) throw error;
    return invalidSource("无法读取当前工作区的源码目录");
  }
}

export async function captureAuthoredProjectSource(
  blob: Pick<BlobProvider, "put"> & Partial<Pick<BlobProvider, "putFile">>, workspace: string, directory: string, container: boolean, repoUrl?: string,
): Promise<AuthoredProjectSnapshot> {
  const streaming = typeof blob.putFile === "function";
  const snapshot = await snapshotFiles(workspace, directory, container, streaming).catch((error) => {
    if (error instanceof AuthoredProjectSourceError) throw error;
    return invalidSource("无法读取当前厂长工作区内的项目目录");
  });
  let digest: string;
  let size: number;
  if (streaming) {
    const temporary = mkdtempSync(join(tmpdir(), "mao-authored-source-"));
    const archive = join(temporary, snapshot.name);
    try {
      await writeBusinessZip(archive, snapshot.sources);
      size = (await stat(archive)).size;
      digest = await blob.putFile!(archive);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  } else {
    const bytes = await createZip(snapshot.entries);
    digest = digestBytes(bytes);
    if (await blob.put(bytes, digest) !== digest) throw new Error("project source archive storage checksum mismatch");
    size = bytes.byteLength;
  }
  const upstream = repositoryReference(repoUrl, "intake");
  return {
    kind: "uploaded_file", ref: "cas://" + digest, size,
    metadata: { format: authoredProjectSourceFormat, name: snapshot.name, digest, revisions: [], ...(upstream ? { upstream } : {}) },
  };
}

export type AuthoredProjectPublication = { projectId: string; sourceId?: string; expectedDigest?: string };

export function authoredProjectPublication(project: Project, input: AuthoredProjectPublication, snapshot: AuthoredProjectSnapshot) {
  const eligible = project.sources.filter((source) => source.kind === "repo_url" || source.metadata.format === authoredProjectSourceFormat);
  const source = input.sourceId ? eligible.find(({ id }) => id === input.sourceId) : eligible[0];
  if (input.sourceId && !source || !input.sourceId && eligible.length > 1) invalidSource("请指定要发布的仓库或已归档来源 ID");
  const previous = source?.fileRef && casReference.test(source.fileRef) ? source.fileRef : undefined;
  if (input.expectedDigest && previous !== `cas://${input.expectedDigest}`) invalidSource("项目来源已改变，请读取当前摘要后重试");
  const revisions = Array.isArray(source?.metadata.revisions)
    ? source.metadata.revisions.filter((ref): ref is string => typeof ref === "string" && casReference.test(ref)) : [];
  if (previous && previous !== snapshot.ref) revisions.push(previous);
  const upstream = repositoryReference(source?.repoUrl ?? source?.metadata.upstream ?? snapshot.metadata.upstream, "intake");
  return { source, changed: previous !== snapshot.ref, metadata: { ...snapshot.metadata,
    revisions: [...new Set(revisions)].filter((ref) => ref !== snapshot.ref), ...(upstream ? { upstream } : {}),
  } };
}

export function authoredProjectSourceReceipt(source: Pick<ProjectSource, "id" | "metadata"> | undefined) {
  return source ? { sourceId: source.id, sourceDigest: source.metadata.digest as string } : {};
}

export async function extractAuthoredProjectSource(files: ReadonlyMap<string, Uint8Array>, directory: string, modes?:ReadonlyMap<string,boolean>) {
  for (const [name, data] of files) {
    const destination = join(directory, name);
    await mkdir(dirname(destination), { recursive: true, mode: 0o755 });
    await writeFile(destination, data, { flag: "wx", mode: modes?.get(name)?0o755:0o644 });
  }
}

export async function checkoutAuthoredProjectSource(
  blob: Pick<BlobProvider, "get" | "head">, project: Project, workspace: string, container: boolean,
  input: { workspaceDir: string; sourceId?: string; sourceDigest?: string },
) {
  const authored = project.sources.filter((source) => source.metadata.format === authoredProjectSourceFormat);
  const source = input.sourceId ? authored.find(({ id }) => id === input.sourceId) : authored.length === 1 ? authored[0] : undefined;
  if (!source) invalidSource("请指定已归档的项目来源 ID");
  const sourceDigest = input.sourceDigest ?? source.metadata.digest;
  const ref = `cas://${sourceDigest}`;
  if (typeof sourceDigest !== "string" || !casReference.test(ref)
    || ref !== source.fileRef && !(Array.isArray(source.metadata.revisions) && source.metadata.revisions.includes(ref))) {
    invalidSource("该版本不在项目的源码归档中");
  }
  const name = workspaceRelativePath(workspace, input.workspaceDir, container);
  if (!validSegment(name)) invalidSource("签出目标须是厂长工作区中的新建子目录");
  const info = await blob.head(sourceDigest);
  if (!info) invalidSource("项目源码归档不可用");
  const bytes = await blob.get(sourceDigest);
  if (digestBytes(bytes) !== sourceDigest) invalidSource("项目源码归档校验失败");
  const files = await readAuthoredProjectSourceArchive(bytes);
  const directory = join(await realpath(workspace), name);
  await mkdir(directory, { mode: 0o755 }).catch(() => invalidSource("无法创建签出目录，请使用新的工作区子目录"));
  try {
    await extractAuthoredProjectSource(files, directory);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return { sourceId: source.id, sourceDigest, workspaceDir: name };
}
