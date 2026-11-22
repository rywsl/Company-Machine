import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SourceFetcher, SourceToolUnavailableError, githubArchiveApiUrl } from "../src/source-fetcher";
import { prepareProjectSources } from "../src/project-source-mounts";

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
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      },
      runner: async (argv) => {
        if (argv.includes("-tzf")) return { exitCode: 0, stdout: new TextEncoder().encode("owner-repo-main/README.md\n"), stderr: new Uint8Array() };
        const target = argv[argv.indexOf("-C") + 1];
        await Bun.write(join(target, "README.md"), "source");
        return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
      },
    });
    const first = await fetcher.fetch("https://github.com/owner/repo.git");
    expect(first.tool).toBe("github-archive");
    expect(first.revision).toMatch(/^archive:sha256:/);
    expect(readFileSync(join(first.checkout, "README.md"), "utf8")).toBe("source");
    const callCount = calls.length;
    const second = await fetcher.fetch("https://github.com/owner/repo.git");
    expect(second).toEqual(first);
    expect(calls.length).toBe(callCount);
    expect(existsSync(join(first.checkout, ".mao-source.json"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("source fetcher rejects unsafe archive paths and unsupported repositories without Git", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-source-fetcher-"));
  try {
    const unsafe = new SourceFetcher({
      cacheRoot: root,
      gitExecutable: "",
      fetcher: async (input) => String(input).includes("api.github.com")
        ? new Response(JSON.stringify({ default_branch: "main" }), { status: 200 })
        : new Response(new Uint8Array([1]), { status: 200 }),
      runner: async (argv) => argv.includes("-tzf")
        ? { exitCode: 0, stdout: new TextEncoder().encode("../escape\n"), stderr: new Uint8Array() }
        : { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() },
    });
    await expect(unsafe.fetch("https://github.com/owner/repo")).rejects.toThrow("unsafe path");

    const unsupported = new SourceFetcher({ cacheRoot: root, gitExecutable: "", fetcher: async () => new Response(null, { status: 500 }) });
    await expect(unsupported.fetch("https://git.example.com/owner/repo.git")).rejects.toBeInstanceOf(SourceToolUnavailableError);
  } finally {
    rmSync(root, { recursive: true, force: true });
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
