import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import {
  extractAuthoredProjectSource, readAuthoredProjectSourceArchive, readWorkspaceFiles, validateFileNames,
} from "./authored-project-source";
import { digestBytes, digestFile } from "./legacy/foundation";
import { machineFailure, type MachineWorkspace, type MachineDevelopmentState } from "./machine-development-types";
import type { BlobProvider } from "./providers";
import { createZip } from "./zip";
import { LocalMachineGit } from "./machine-git-local";
import { publishedPrefix,validRef } from "./machine-git-pack";
import { MachineRevisionStore } from "./machine-git-store";
import { patchResourceTree, readResourceTree, resourceTreeIndex, writeResourceTree,StoredTreeFile,type TreeContent } from "./resource-tree";

const text = new TextDecoder();
const oid = /^[0-9a-f]{40}$/;
const empty = "0".repeat(40);
const refName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}(?:\/[A-Za-z0-9][A-Za-z0-9_-]{0,62})*$/;

async function git(args: string[], options: { cwd?: string; input?: string; env?: Record<string, string>; max?: number; allow?: boolean } = {}) {
  const env = Object.fromEntries(["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"].flatMap(key =>
    process.env[key] ? [[key, process.env[key]!]] : []));
  const processGit = Bun.spawn([resolveGitExecutable(), "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", ...args], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", ...options.env },
    cwd: options.cwd, stdin: options.input === undefined ? "ignore" : Buffer.from(options.input), stdout: "pipe", stderr: "ignore",
  });
  const timer = setTimeout(() => processGit.kill(), 25_000);
  const reader = processGit.stdout.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (options.max !== undefined && length > options.max) machineFailure("MACHINE_GIT_LIMIT", "Git 操作超出输出大小限制");
      chunks.push(result.value);
    }
    if (await processGit.exited !== 0) {
      if (options.allow) return undefined;
      machineFailure("MACHINE_GIT_FAILED", "Machine Git 操作失败");
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
    if (processGit.exitCode === null) processGit.kill();
    await processGit.exited;
  }
}

const branchRef = (value: unknown) => {
  if (typeof value !== "string" || value.length > 140 || !refName.test(value)) machineFailure("MACHINE_GIT_REF", "Git 分支名称无效");
  return `refs/heads/${value}`;
};

async function temp<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "mao-machine-git-"));
  try { return await work(directory); }
  finally { await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
}

export class MachineGit {
  readonly path: string;
  private local?: LocalMachineGit;
  private versions?: MachineRevisionStore;

  constructor(root: string, machineId: string, private readonly blob: Pick<BlobProvider, "put" | "get" | "head"> & Partial<Pick<BlobProvider, "putFile" | "getFile">>,
    hasGit = Boolean(Bun.which("git"))) {
    this.path = resolve(root, "machine-git", createHash("sha256").update(machineId).digest("hex"));
    if (!hasGit) this.local = new LocalMachineGit(this.path);
  }

  private call(args: string[], options?: Parameters<typeof git>[1]) { return git([`--git-dir=${this.path}`, ...args], options); }

  async openVersions(state: MachineDevelopmentState, initializing=false) {
    if (!initializing && !state.versions && !state.gitBundleRef && !await stat(join(this.path, "HEAD")).catch(()=>undefined)) {
      machineFailure("MACHINE_GIT_TREE", "缺少原 Machine 仓库，请先恢复完整备份");
    }
    await this.ensure(state.versions ? undefined : state.gitBundleRef);
    const versions = new MachineRevisionStore(this.path, this.blob);
    await versions.open(state.versions);
    this.local = this.versions = versions;
  }

  async seal(state: MachineDevelopmentState) {
    if (!this.versions) machineFailure("MACHINE_GIT_TREE", "缺少 Machine 修订记录");
    state.versions = await this.versions.seal();
  }

  async retainDraft(state: MachineDevelopmentState, commit: string, branch: string) {
    if (!this.versions) machineFailure("MACHINE_GIT_TREE", "缺少 Machine 修订记录");
    await this.versions.retainDraft(state, commit);
    return state.versions!.refs[branchRef(branch)] ?? null;
  }

  async project(current?:()=>Promise<boolean>) {
    await this.versions?.project(current).catch(() => {
      // The SQL revision is committed. A stale local mirror must never cause a caller to replay the write.
      console.warn("Machine Git projection is pending. Rebuild it from CAS during maintenance.");
    });
  }

  async rebuildProjection(current:()=>Promise<boolean>) {
    if(!this.versions)machineFailure("MACHINE_GIT_TREE","缺少 Machine 修订记录");
    await this.versions.project(current,true);
  }

  async sourceTree(commit: string) {
    if(this.versions)return this.versions.tree(commit);
    const modes=new Map<string,boolean>();
    return writeResourceTree(this.blob,await this.files(commit,modes),modes);
  }

  async ensure(bundle?: string) {
    if (await stat(join(this.path, "HEAD")).catch(() => undefined)) return;
    const parent = join(this.path, "..");
    await mkdir(parent, { recursive: true });
    const repo = mkdtempSync(join(parent, "init-"));
    try {
      if (this.local) {
        if (bundle && !/^cas:\/\/sha256:[a-f0-9]{64}$/.test(bundle)) machineFailure("MACHINE_GIT_TREE", "Git 归档引用不可用");
        const bytes = bundle ? await this.blob.get(bundle.slice(6)) : undefined;
        if (bytes && "cas://" + digestBytes(bytes) !== bundle) machineFailure("MACHINE_GIT_TREE", "Git 归档引用不可用");
        await new LocalMachineGit(repo).init(bytes);
      } else {
        await git(["init", "--bare", "--initial-branch=main", "--object-format=sha1", repo]);
        if (bundle) await this.restoreBundle(repo, bundle);
      }
      await rename(repo, this.path).catch(async error => {
        if (!(await stat(join(this.path, "HEAD")).catch(() => undefined))) throw error;
      });
    } finally { await rm(repo, { recursive: true, force: true }); }
  }

  async head(branch: unknown = "main") {
    if (this.local) return (await this.local.refs()).get(branchRef(branch)) ?? null;
    const output = await this.call(["rev-parse", "--verify", branchRef(branch)], { allow: true });
    return output?.toString().trim() ?? null;
  }

  async listBranches() {
    if (this.local) return [...await this.local.refs()].sort().flatMap(([ref,commit]) =>
      ref.startsWith("refs/heads/") ? [{ branch: ref.slice("refs/heads/".length), commit }] : []);
    const output = await this.call(["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"]);
    return text.decode(output).trim().split("\n").filter(Boolean).map(line => {
      const [branch, commit] = line.split(" ");
      return { branch, commit };
    });
  }

  async resolve(value: unknown = "main") {
    const full = typeof value === "string" && oid.test(value) ? value : branchRef(value);
    if (this.local) {
      const id = oid.test(full) ? full : (await this.local.refs()).get(full);
      if (!id || !await this.local.object(id, "commit").catch(() => undefined)) machineFailure("MACHINE_GIT_REF", "找不到 Machine 的 Git 提交");
      return id;
    }
    const output = await this.call(["rev-parse", "--verify", `${full}^{commit}`], { allow: true });
    const commit = output?.toString().trim();
    if (!commit || !oid.test(commit)) machineFailure("MACHINE_GIT_REF", "找不到 Machine 的 Git 提交");
    return commit;
  }

  async branch(name: unknown, from: unknown) {
    const ref = branchRef(name);
    const commit = await this.resolve(from);
    if (!(this.local ? await this.local.update(ref,commit,null) : await this.call(["update-ref", ref, commit, empty], { allow: true }))) {
      machineFailure("MACHINE_GIT_CONFLICT", "Git 分支已存在");
    }
    return { branch: name, commit };
  }

  async fastForward(branch: unknown, commit: unknown, expected: unknown) {
    const ref = branchRef(branch);
    const target = await this.resolve(commit);
    const current = expected === null ? null : await this.resolve(expected);
    if(current && !await this.hasAncestor(current,target))machineFailure("MACHINE_GIT_CONFLICT","目标提交未包含当前共享版本");
    if (!(this.local ? await this.local.update(ref,target,current) : await this.call(["update-ref", ref, target, current ?? empty], { allow: true }))) {
      machineFailure("MACHINE_GIT_CONFLICT", "Machine 共享分支已发生变化");
    }
    return { branch, commit: target, previous: current };
  }

  async hasAncestor(ancestor:string,commit:string) {
    if(!oid.test(ancestor) || !oid.test(commit))machineFailure("MACHINE_GIT_REF","提交编号无效");
    if(this.local)return this.local.hasAncestor(ancestor,commit);
    return Boolean(await this.call(["merge-base","--is-ancestor",ancestor,commit],{allow:true}));
  }

  private async files(commit: string,modes?:Map<string,boolean>) {
    if (this.local) return this.local.files(commit,undefined,modes);
    const listing = await this.call(["ls-tree", "-rlz", commit]);
    const entries = text.decode(listing).split("\0").filter(Boolean).map(entry => {
      const separator = entry.indexOf("\t");
      const [mode, type, id, size] = entry.slice(0, separator).trim().split(/ +/);
      if (separator < 0 || type !== "blob" || !["100644", "100755"].includes(mode) || !oid.test(id) || !/^\d+$/.test(size)) {
        machineFailure("MACHINE_GIT_TREE", "Git 提交仅支持普通文件");
      }
      const name=entry.slice(separator+1);
      modes?.set(name,mode==="100755");
      return { id, name, size: Number(size) };
    });
    const data = await this.call(["cat-file", "--batch"], { input: entries.map(entry => entry.id + "\n").join("") });
    const files = new Map<string, Uint8Array>();
    let at = 0;
    for (const { id, name, size } of entries) {
      const end = data!.indexOf(10, at);
      if (end < 0 || data!.toString("ascii", at, end) !== `${id} blob ${size}` || data![end + 1 + size] !== 10) {
        machineFailure("MACHINE_GIT_TREE", "Git 文件内容校验失败");
      }
      files.set(name, data!.subarray(end + 1, end + 1 + size));
      at = end + size + 2;
    }
    return files;
  }

  async checkout(ref: unknown, workspace: MachineWorkspace, folder: unknown, paths?: readonly string[]) {
    if (typeof folder !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(folder)) {
      machineFailure("MACHINE_GIT_WORKSPACE", "请指定工作区中尚未创建的子目录");
    }
    const commit = await this.resolve(ref);
    const directory = join(await realpath(workspace.root), folder);
    const modes=new Map<string,boolean>();
    const tree=this.versions&&await this.versions.tree(commit);
    const index=tree&&this.blob.getFile?await resourceTreeIndex(this.blob,tree,paths):undefined;
    const verified = index??(tree ? await readResourceTree(this.blob,tree,paths,modes)
      : paths ? await new LocalMachineGit(this.path).files(commit, paths,modes) : await this.files(commit,modes));
    if (verified.size) validateFileNames(verified.keys());
    if (paths?.some(path => ![...verified.keys()].some(file => file === path || file.startsWith(path + "/")))) {
      machineFailure("MACHINE_GIT_WORKSPACE", "选择的签出路径不存在");
    }
    await mkdir(directory, { mode: 0o700 }).catch(() => machineFailure("MACHINE_GIT_WORKSPACE", "无法创建 Git 工作区，请使用新的子目录"));
    if(index&&this.blob.getFile) {
      try {
        for(const [name,file] of index) {
          const target=join(directory,name);
          await mkdir(dirname(target),{recursive:true,mode:0o755});
          modes.set(name,!!file.executable);
          if(file.size>8*1024*1024) {
            await this.blob.getFile(file.digest,target);
            if((await stat(target)).size!==file.size||await digestFile(target)!==file.digest)
              machineFailure("MACHINE_GIT_TREE","Git 文件内容校验失败");
            chmodSync(target,file.executable?0o755:0o644);
          } else {
            const bytes=await this.blob.get(file.digest);
            if(bytes.byteLength!==file.size||digestBytes(bytes)!==file.digest)machineFailure("MACHINE_GIT_TREE","Git 文件内容校验失败");
            await writeFile(target,bytes,{flag:"wx",mode:file.executable?0o755:0o644});
          }
        }
      } catch(error) {
        await rm(directory,{recursive:true,force:true,maxRetries:3});
        throw error;
      }
    } else await extractAuthoredProjectSource(verified as ReadonlyMap<string,Uint8Array>, directory,modes);
    if (workspace.container) {
      const directories = new Set<string>();
      for (const name of verified.keys()) {
        const file = join(directory, name);
        chmodSync(file, modes.get(name)?0o777:0o666);
        for (let parent = dirname(file); parent !== directory; parent = dirname(parent)) directories.add(parent);
      }
      for (const child of directories) chmodSync(child, 0o777);
      chmodSync(directory, 0o777);
    }
    return { commit, workspaceDir: folder };
  }

  async commit(workspace: MachineWorkspace, directory: string, branch: unknown, expected: unknown, message: string, actor: string,
    active?: () => Promise<void>, deletedPaths: readonly string[] = [],changedPaths?:readonly string[]) {
    const source = workspace.target && (directory === workspace.target || directory.startsWith(`${workspace.target}/`))
      ? directory.slice(workspace.target.length + 1) || "." : directory;
    const modes=new Map<string,boolean>();
    const base=expected&&this.versions?await this.sourceTree(await this.resolve(expected)):undefined;
    const baseline=base?await resourceTreeIndex(this.blob,base,changedPaths&&[...changedPaths,...deletedPaths]):undefined;
    const files=new Map<string,TreeContent>();
    const versions=this.versions;
    const small = await readWorkspaceFiles(workspace.root, source, workspace.container, deletedPaths.length > 0,modes,
      {changedPaths,deletedPaths,baseline,largeFile:versions&&this.blob.putFile?async(path,input,size)=>{
        files.set(path,await versions.stageFile(input,size));
      }:undefined});
    for(const [path,data] of small)files.set(path,data);
    return this.commitFiles(files, branch, expected, message, actor, active, deletedPaths,modes,baseline);
  }

  async commitArchive(ref: string, branch: unknown, expected: unknown, message: string, actor: string, active?: () => Promise<void>) {
    const digest = /^cas:\/\/(sha256:[a-f0-9]{64})$/.exec(ref)?.[1];
    if (!digest) machineFailure("MACHINE_GIT_TREE", "源码归档引用无效");
    const info = await this.blob.head(digest);
    if (!info) machineFailure("MACHINE_GIT_TREE", "源码归档不可用");
    const archive = await this.blob.get(digest);
    if (digestBytes(archive) !== digest) machineFailure("MACHINE_GIT_TREE", "源码归档校验失败");
    return this.commitFiles(await readAuthoredProjectSourceArchive(archive), branch, expected, message, actor, active);
  }

  /** Only a verified whole-resource import can infer removals from omission. Sparse workspaces use explicit deletes. */
  async stageImport(files:Map<string,Uint8Array>, branch:string, base:string|null, message:string,modes?:ReadonlyMap<string,boolean>) {
    validateFileNames(files.keys());
    const old=base?await resourceTreeIndex(this.blob,await this.sourceTree(base)):new Map();
    const deleted=[...old.keys()].filter(path=>!files.has(path));
    if(base)await this.branch(branch,base);
    return this.commitFiles(files,branch,base,message,"git-gateway",undefined,deleted,modes);
  }

  /** A mapped Git revision is a complete immutable tree. Unchanged bodies
   * are inherited, while missing leaves are explicit deletions in the proposal. */
  async stageRevision(root:string,branch:string,base:string|null,message:string) {
    const target=await resourceTreeIndex(this.blob,root);
    if([...target.values()].some(file=>file.gitlink))machineFailure("GIT_RESOURCE_MODE_UNSUPPORTED","子模块引用必须通过独立授权读取，不能自动部署到 Machine");
    validateFileNames(target.keys());
    const baseline=base?await resourceTreeIndex(this.blob,await this.sourceTree(base)):new Map();
    const changed:string[]=[];
    for(const [path,entry] of target) {
      const old=baseline.get(path);
      if(path==="machine.web.json"||old?.digest!==entry.digest||old?.executable!==entry.executable)changed.push(path);
    }
    const deleted=[...baseline.keys()].filter(path=>!target.has(path));
    const modes=new Map<string,boolean>();
    const files=await readResourceTree(this.blob,root,changed.length===target.size?undefined:changed,modes);
    if(base)await this.branch(branch,base);
    const draft=await this.commitFiles(files,branch,base,message,"git-gateway",undefined,deleted,modes,baseline);
    if(draft.rootTreeDigest!==root)machineFailure("MACHINE_GIT_TREE","待审代码与导入的 Git 修订不一致");
    return {draft,target,manifest:files.get("machine.web.json")};
  }

  private async commitFiles(files: ReadonlyMap<string, TreeContent>, branch: unknown, expected: unknown, message: string,
    actor: string, active?: () => Promise<void>, deletedPaths: readonly string[] = [],modes?:ReadonlyMap<string,boolean>,
    baseline?:Awaited<ReturnType<typeof resourceTreeIndex>>) {
    const name = branchRef(branch);
    if (expected !== null && (typeof expected !== "string" || !oid.test(expected))) {
      machineFailure("MACHINE_GIT_REF", "提交需要签出时的 Git HEAD，空分支指定 null");
    }
    const parent = expected ? await this.resolve(expected) : null;
    const base = parent ? await this.sourceTree(parent) : undefined;
    const index = baseline??(base ? await resourceTreeIndex(this.blob, base) : undefined);
    const changes = new Map<string, TreeContent | null>();
    for (const [path, bytes] of files) {
      const prior=index?.get(path);
      const digest=bytes instanceof StoredTreeFile?bytes.digest:digestBytes(bytes);
      if (prior?.digest !== digest || modes?.has(path) && modes.get(path)!==Boolean(prior?.executable)) changes.set(path,bytes);
    }
    for (const path of deletedPaths) {
      if (files.has(path) || !index?.has(path)) machineFailure("MACHINE_GIT_WORKSPACE", "请仅列出基线中存在且工作区已移除的文件");
      changes.set(path,null);
    }
    const rootTreeDigest = base ? await patchResourceTree(this.blob, base, changes,modes) : await writeResourceTree(this.blob, files,modes);
    const repository = this.local ?? new LocalMachineGit(this.path);
    const commit = await repository.commit(changes, parent, message, actor,modes);
    this.versions?.remember(commit, rootTreeDigest);
    const result = { commit, branch, rootTreeDigest, changedPaths: [...changes.keys()].sort() };
    await active?.();
    if (!await repository.update(name,commit,parent)) {
      await repository.update("refs/mao/drafts/" + commit,commit,null);
      return { ...result, status: "conflict" as const, head: await this.head(branch) };
    }
    return { ...result, status: "committed" as const, head: commit };
  }

  async history(ref: unknown, limit: number) {
    const commit = await this.resolve(ref);
    if (this.local) return this.local.history(commit,limit);
    const output = await this.call(["log", `--max-count=${limit}`, "--format=%H%x00%P%x00%aI%x00%an%x00%s", "-z", commit, "--"]);
    const fields = output!.toString().split("\0");
    return Array.from({ length: Math.floor(fields.length / 5) }, (_, index) => {
      const [commit, parents, date, author, message] = fields.slice(index * 5, index * 5 + 5);
      return { commit, parents: parents ? parents.split(" ") : [], date, author, message };
    });
  }

  async diff(from: unknown, to: unknown) {
    const [before, after] = await Promise.all([this.resolve(from), this.resolve(to)]);
    if (this.local) return { from: before, to: after, diff: await (await this.local.changes(before,after)).diff() };
    const output = await this.call(["diff", "--no-ext-diff", "--no-textconv", before, after, "--"]);
    return { from: before, to: after, diff: output!.toString() };
  }

  async changedPaths(from: unknown, to: unknown) {
    const before = from === null || from === undefined ? undefined : await this.resolve(from);
    const after = await this.resolve(to);
    if (this.local) return (await this.local.changes(before,after)).paths;
    const output = before
      ? await this.call(["diff", "--name-only", "--no-renames", before, after])
      : await this.call(["ls-tree", "-r", "--name-only", after]);
    return [...new Set(output!.toString().split(/\r?\n/u).map((value: string) => value.trim()).filter(Boolean))].sort();
  }

  async readFiles(commit:string) {
    return this.files(await this.resolve(commit));
  }

  async snapshot(commit: string) {
    const files = await this.readFiles(commit);
    const bytes = await createZip(files);
    await readAuthoredProjectSourceArchive(bytes);
    const digest = digestBytes(bytes);
    if (await this.blob.put(bytes, digest) !== digest) machineFailure("MACHINE_GIT_TREE", "源码归档存储校验失败");
    return { sourceRef: `cas://${digest}`, files };
  }

  async bundle(knownSecrets: readonly string[] = [],published?:readonly string[]): Promise<string | undefined> {
    if (this.local||published) {
      const bytes = await (this.local??new LocalMachineGit(this.path)).bundle(knownSecrets,published);
      if (!bytes) return;
      const digest = digestBytes(bytes);
      if (await this.blob.put(bytes,digest) !== digest) machineFailure("MACHINE_GIT_TREE","Git 归档存储校验失败");
      return "cas://" + digest;
    }
    const refs = await this.call(["for-each-ref", "--format=%(refname)"]);
    if (!refs!.byteLength) return;
    if (knownSecrets.some(Boolean)) {
      for (const ref of text.decode(refs).split("\n")) {
        if (ref.startsWith("refs/heads/") && knownSecrets.some(value=>value && ref.slice("refs/heads/".length).includes(value))) {
          machineFailure("MACHINE_GIT_SECRET","Machine Git 分支名称包含已登记的密钥，无法导出");
        }
      }
      const input = await this.call(["rev-list", "--objects", "--all", "--no-object-names"]);
      const objects = await this.call(["cat-file", "--batch"], { input: input!.toString() });
      if (knownSecrets.some(value => value && objects!.includes(value))) {
        machineFailure("MACHINE_GIT_SECRET", "Machine Git 历史包含已登记的密钥，无法导出");
      }
    }
    return temp(async dir => {
      const file = join(dir, "machine.bundle");
      await this.call(["bundle", "create", file, "--branches", "--glob=refs/mao/drafts/*","--glob="+publishedPrefix+"*"]);
      const digest = this.blob.putFile
        ? await this.blob.putFile(file)
        : await this.blob.put(await readFile(file));
      if (!(await this.blob.head(digest))) machineFailure("MACHINE_GIT_TREE", "Git 归档存储校验失败");
      return `cas://${digest}`;
    });
  }

  private async restoreBundle(repo: string, ref: string) {
    const digest = /^cas:\/\/(sha256:[0-9a-f]{64})$/.exec(ref)?.[1];
    if (!digest || !(await this.blob.head(digest))) machineFailure("MACHINE_GIT_TREE", "Git 归档引用不可用");
    const file = join(repo, "restore.bundle");
    if (this.blob.getFile) await this.blob.getFile(digest, file);
    else await writeFile(file, await this.blob.get(digest));
    // BlobProvider.getFile is the verified CAS download path; it rejects a digest mismatch before returning.
    try {
      const command = (args: string[]) => git([`--git-dir=${repo}`, ...args]);
      await command(["bundle", "verify", file]);
      const listed = await command(["bundle", "list-heads", file]);
      const refs = text.decode(listed).trim().split("\n").map(line => {
        const [id, ref, ...extra] = line.split(" ");
        if (extra.length || !oid.test(id) || !validRef(ref) || ref.startsWith(publishedPrefix)&&ref!==publishedPrefix+id)
          machineFailure("MACHINE_GIT_TREE", "Git 归档包含未识别引用");
        return ref;
      });
      await command(["fetch", "--no-tags", file, ...refs.map(ref => `${ref}:${ref}`)]);
      await command(["fsck", "--no-reflogs", "--strict"]);
    } finally { await rm(file, { force: true }); }
  }
}
