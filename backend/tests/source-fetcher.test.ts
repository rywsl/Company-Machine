import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SourceFetcher, SourceToolUnavailableError, githubArchiveApiUrl } from "../src/source-fetcher";
import { prepareProjectSources } from "../src/project-source-mounts";
import { createZip } from "../src/zip";
import { ForemanSources } from "../src/foreman-sources";

const repository = "https://github.com/owner/repo.git";
const archive = async (name = "repo-main/README.md") => Buffer.from(await createZip(new Map([[name, Buffer.from("source")]])));
const noCommands = async () => { throw new Error("Git and external extractors must not be used"); };

test("source fetcher uses a persistent GitHub archive cache when Git is unavailable", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-fetcher-"));
  const calls: string[] = [];
  try {
    const fetcher = new SourceFetcher({
      cacheRoot: root,
      gitExecutable: "",
      fetcher: async (input) => {
        calls.push(String(input));
        if (String(input).includes("api.github.com")) return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
        return new Response(new Uint8Array(await archive()), { status: 200 });
      },
      runner: noCommands,
    });
    const first = await fetcher.fetch("https://github.com/owner/repo.git");
    expect(first.tool).toBe("github-archive");
    expect(calls).toEqual(["https://api.github.com/repos/owner/repo", "https://codeload.github.com/owner/repo/zip/refs/heads/main"]);
    expect(first.revision).toMatch(/^archive:sha256:/);
    expect(readFileSync(join(first.checkout, "README.md"), "utf8")).toBe("source");
    const callCount = calls.length;
    const second = await fetcher.fetch("https://github.com/owner/repo.git");
    expect(second).toEqual(first);
    expect(calls.length).toBe(callCount);
    expect(existsSync(join(first.checkout, ".mao-source.json"))).toBe(true);
    expect(existsSync(join(first.checkout, "..", "source.zip"))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("source fetcher rejects unsafe archive paths and unsupported repositories without Git", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-fetcher-"));
  try {
    const malicious = await archive("repo-main/xx/escape");
    for (const offset of [malicious.indexOf("xx/escape"), malicious.lastIndexOf("xx/escape")]) malicious.write("..", offset);
    const unsafe = new SourceFetcher({
      cacheRoot: root,
      gitExecutable: "",
      fetcher: async (input) => String(input).includes("api.github.com")
        ? new Response(JSON.stringify({ default_branch: "main" }), { status: 200 })
        : new Response(new Uint8Array(malicious), { status: 200 }),
      runner: noCommands,
    });
    await expect(unsafe.fetch("https://github.com/owner/repo")).rejects.toThrow("unsafe path");

    const unsupported = new SourceFetcher({ cacheRoot: root, gitExecutable: "", fetcher: async () => new Response(null, { status: 500 }) });
    await expect(unsupported.fetch("https://git.example.com/owner/repo.git")).rejects.toBeInstanceOf(SourceToolUnavailableError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("GitHub ZIP rejects links, reserved paths and oversized downloads or expansions before publishing", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-archive-"));
  try {
    const fixture = (zip: Buffer, limit = 4096, headers?: HeadersInit) => new SourceFetcher({
      cacheRoot: root, gitExecutable: "", runner: noCommands, archiveLimitBytes: limit,
      fetcher: async input => String(input).includes("api.github.com")
        ? Response.json({default_branch:"main"}) : new Response(new Uint8Array(zip), {headers}),
    });
    const bytes = await archive();
    await expect(fixture(bytes, bytes.length - 1).fetch(repository)).rejects.toThrow("configured limit");
    await expect(fixture(bytes, 4096, {"content-length":"8192"}).fetch(repository)).rejects.toThrow("configured limit");
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const link = Buffer.from(bytes);
    link.writeUInt16LE(0o120777, central + 40);
    await expect(fixture(link).fetch(repository)).rejects.toThrow("link or special file");
    const huge = Buffer.from(bytes);
    huge.writeUInt16LE(8, 8);
    huge.writeUInt16LE(8, central + 10);
    huge.writeBigUInt64LE(8192n, central + 46 + huge.readUInt16LE(central + 28) + 4);
    await expect(fixture(huge).fetch(repository)).rejects.toThrow("configured limit");
    for (const path of [".mao-source.json", ".git/config"]) {
      await expect(fixture(await archive("repo-main/" + path)).fetch(repository)).rejects.toThrow("unsafe path");
    }
    expect(fixture(bytes).cached(repository)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("only native Foreman execution without Git fetches a declared GitHub archive and exposes the cached checkout", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-foreman-archive-"));
  const project = { id: "p", businessSystemId: "s", name: "repo", metadata: {}, createdAt: "", updatedAt: "", secretRequests: [],
    sources: [{ id: "r", projectId: "p", kind: "repo_url" as const, repoUrl: repository, metadata: {}, createdAt: "" }] };
  let requests = 0;
  let failure = true;
  const provider = (gitExecutable: string) => new SourceFetcher({cacheRoot:root, gitExecutable, runner:noCommands,
    fetcher: async input => {
      requests++;
      if (failure) return new Response(null, {status:403});
      return String(input).includes("api.github.com") ? Response.json({default_branch:"main"}) : new Response(new Uint8Array(await archive()));
    }});
  const sources = new ForemanSources();
  const fetcher = provider("");
  const prepare = (container: boolean, plan: boolean, sourceFetcher = fetcher) =>
    sources.prepare(project, "s", container, plan, (p, opts) =>
      prepareProjectSources(p, () => undefined, [root], {...opts, sourceFetcher}), "en-US");
  try {
    await prepare(true, false);
    await prepare(false, true);
    await prepare(false, false, provider("git"));
    for (const url of ["https://git.example.com/owner/repo", "http://github.com/owner/repo", "https://github.com:444/owner/repo", "https://user:secret@github.com/owner/repo"]) {
      project.sources[0].repoUrl = url;
      await prepare(false, false);
    }
    expect(requests).toBe(0);
    project.sources[0].repoUrl = repository;
    expect(await prepare(false, false)).toContain("source repository metadata unavailable (403)");
    failure = false;
    const task = await prepare(false, false);
    const checkout = fetcher.cached(repository)!.checkout;
    expect(task).toContain("github-archive");
    expect(task).toContain(JSON.stringify(checkout));
    expect(requests).toBe(3);
    const operator = await prepareProjectSources(project, () => undefined, [root], {
      native:true, strict:true, cloneRepositories:false, sourceFetcher:fetcher,
    });
    expect(operator.facts[0]).toMatchObject({ folder:checkout, source_tool:"github-archive" });
    expect(requests).toBe(3);
    operator.close();
  } finally {
    sources.close();
    rmSync(root, { recursive:true, force:true });
  }
});

test("source fetcher exposes a canonical GitHub metadata endpoint", () => {
  expect(githubArchiveApiUrl("https://github.com/openai/example.git")).toBe("https://api.github.com/repos/openai/example");
  expect(githubArchiveApiUrl("https://git.example.com/openai/example")).toBeUndefined();
});

test("source fetcher adopts a checkout prepared by the trusted Foreman", () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-fetcher-"));
  const workspace = mkdtempSync(join(tmpdir(), "mao-foreman-workspace-"));
  try {
    const checkout = join(workspace, "project");
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, "README.md"), "prepared by foreman\n");
    writeFileSync(join(checkout, ".mao-source.json"), JSON.stringify({ revision: "abc123", digest: "sha256:" + "a".repeat(64), tool: "git" }));
    const fetcher = new SourceFetcher({ cacheRoot: root, gitExecutable: "" });
    const adopted = fetcher.adopt("https://github.com/owner/repo.git", checkout);
    expect(adopted?.revision).toBe("abc123");
    expect(adopted?.tool).toBe("git");
    expect(readFileSync(join(adopted!.checkout, "README.md"), "utf8")).toContain("prepared by foreman");
    expect(fetcher.fetch("https://github.com/owner/repo.git")).resolves.toEqual(adopted);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});

test("project source preparation mounts a Foreman-adopted checkout without fetching again", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-activation-"));
  const workspace = mkdtempSync(join(tmpdir(), "mao-source-activation-workspace-"));
  try {
    const checkout = join(workspace, "project");
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, "package.json"), "{\"name\":\"prepared\"}\n");
    const fetcher = new SourceFetcher({ cacheRoot: root, gitExecutable: "" });
    const adopted = fetcher.adopt("https://github.com/owner/repo.git", checkout);
    expect(adopted).toBeDefined();
    const project = {
      id: "project-1", name: "Prepared project", metadata: {}, createdAt: "", updatedAt: "", secretRequests: [],
      sources: [{ id: "source-1", projectId: "project-1", kind: "repo_url" as const, repoUrl: "https://github.com/owner/repo.git", metadata: {}, createdAt: "" }],
    };
    const prepared = await prepareProjectSources(project, () => undefined, [root], {
      cloneRepositories: false, strict: true, sourceFetcher: fetcher,
    });
    expect(prepared.mounts).toEqual([{ source: adopted!.checkout, index: 1 }]);
    expect(prepared.facts[0]).toMatchObject({ commit: adopted!.revision, source_digest: adopted!.digest, source_tool: "git", containerPath: "/mao/sources/1" });
    expect(readFileSync(join(prepared.mounts[0].source, "package.json"), "utf8")).toContain("prepared");
    prepared.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});
