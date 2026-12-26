// @external-acceptance-file
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveGitExecutable } from "../runtime/git";
import { ArchiveJsonStrings } from "../src/archive-json-strings";
import { rewriteLinkedGitBundle } from "../src/archive-linked-git";
import { digestBytes } from "../src/legacy/foundation";
import { LocalBlobProvider } from "../src/providers";

async function withGitArchives(run: (fixture: ReturnType<typeof gitFixture>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "mao-test-linked-git-"));
  try { await run(gitFixture(root)); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}

function gitFixture(root: string) {
  const source = join(root, "source");
  const imported = join(root, "imported");
  const original = join(root, "original.bundle");
  const replacement = join(root, "replacement.bundle");
  const common = [resolveGitExecutable(), "--no-pager", "-c", "user.name=Machine Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${join(root, "no-hooks")}`];
  const git = (repository: string, args: string[], input?: string | Uint8Array) => {
    const options = { cwd: root, stdin: input === undefined ? "ignore" : Buffer.from(input), stdout: "pipe", stderr: "pipe" } as const;
    const result = Bun.spawnSync([...common, `--git-dir=${repository}`, ...args], options);
    if (result.exitCode !== 0) throw new Error(Buffer.from(result.stderr).toString());
    return Buffer.from(result.stdout);
  };
  const init = (repository: string) => git(repository, ["init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template="]);
  init(source);
  init(imported);
  const hash = (bytes: string | Uint8Array, type = "blob") => git(source, ["hash-object", "-t", type, "-w", "--stdin"], bytes).toString().trim();
  const tree = (entries: string) => git(source, ["mktree"], entries).toString().trim();
  const commit = (treeId: string, parents: string[], message: string) => git(source,
    ["commit-tree", treeId, ...parents.flatMap(parent => ["-p", parent])], message).toString().trim();
  const blob = new LocalBlobProvider(join(root, "cas"));
  const ref = (name: string, id: string) => git(source, ["update-ref", name, id]);
  const bundle = async (...refs: string[]) => {
    git(source, ["bundle", "create", original, ...refs]);
    return blob.putFile(original);
  };
  return { git, source, imported, replacement, hash, tree, commit, blob, ref, bundle };
}

test("linked credentials can be detached from Machine Git history without changing unrelated history", { timeout: 90_000 }, async () => {
  await withGitArchives(async ({ git, source, imported, replacement, hash, tree, commit, blob, ref, bundle }) => {
    const secret = Buffer.from("fake-archive-test-credential");
    const marker = Buffer.from("__test_vault_dependency__");
    const unaffected = Buffer.from([0, 255, 13, 10]);
    const prefix = Buffer.from([255, 0]);
    const unaffectedId = hash(unaffected);
    const credentialId = hash(Buffer.concat([prefix, secret, unaffected]));
    const stableTree = tree(`100755 blob ${unaffectedId}\tstable.bin\n`);
    const nested = tree(`100644 blob ${credentialId}\tcredential.bin\n`);
    const mixedTree = tree(`040000 tree ${nested}\tnested\n100755 blob ${unaffectedId}\tstable.bin\n`);
    const stable = commit(stableTree, [], "first\n");
    const left = commit(stableTree, [stable], `message ${secret}\n\nmessage continues\n`);
    const right = commit(mixedTree, [stable], "contains a historical credential file\n");
    const merge = commit(stableTree, [left, right], "both branches\n");
    const draft = commit(mixedTree, [right], "draft\n");
    const draftRef = "refs/mao/drafts/";
    ref("refs/heads/main", merge);
    ref("refs/heads/stable", stable);
    ref(draftRef + draft, draft);
    const digest = await bundle("--branches", "--glob=" + draftRef + "*");
    const before = await blob.get(digest);
    expect(await rewriteLinkedGitBundle(blob, digest, bytes => Buffer.from(bytes))).toBeUndefined();

    const result = await rewriteLinkedGitBundle(blob, digest, bytes => {
      const buffer = Buffer.from(bytes);
      const offset = buffer.indexOf(secret);
      return offset < 0 ? bytes : Buffer.concat([buffer.subarray(0, offset), marker, buffer.subarray(offset + secret.length)]);
    });
    expect(result).toBeDefined();
    const { digest: next, size, commits } = result!;
    expect(next).not.toBe(digest);
    expect(size).toBe((await blob.head(next))?.size);
    expect(commits.get(stable)).toBe(stable);
    expect(commits.get(left)).not.toBe(left);
    expect(commits.get(right)).not.toBe(right);
    expect(commits.get(merge)).not.toBe(merge);
    expect(commits.get(draft)).not.toBe(draft);
    expect(digestBytes(await blob.get(digest))).toBe(digest);
    expect(await blob.get(digest)).toEqual(before);
    await blob.getFile(next, replacement);

    const heads = git(imported, ["bundle", "unbundle", replacement]).toString();
    expect(heads).toContain(`${commits.get(merge)} refs/heads/main\n`);
    expect(heads).toContain(`${stable} refs/heads/stable\n`);
    expect(heads).toContain(`${commits.get(draft)} ${draftRef}${commits.get(draft)}\n`);
    expect(heads).not.toContain(draft);
    expect(git(imported, ["show", "-s", "--format=%P", commits.get(merge)!]).toString().trim())
      .toBe(`${commits.get(left)} ${commits.get(right)}`);
    const commitBody = git(imported, ["cat-file", "commit", commits.get(left)!]);
    const leftBody = git(source, ["cat-file", "commit", left]);
    expect(commitBody.toString()).toBe(leftBody.toString().replace(secret.toString(), marker.toString()));
    expect(git(imported, ["show", `${commits.get(right)}:nested/credential.bin`])).toEqual(Buffer.concat([prefix, marker, unaffected]));
    expect(git(imported, ["show", `${commits.get(merge)}:stable.bin`])).toEqual(unaffected);
    expect(git(imported, ["ls-tree", commits.get(merge)!, "stable.bin"]).toString()).toContain(`100755 blob ${unaffectedId}`);
    const objects = git(imported, ["cat-file", "--batch-all-objects", "--batch-check=%(objectname)"]).toString();
    expect(objects).not.toContain(credentialId);
    expect(objects).not.toContain(left);
    git(imported, ["fsck", "--strict", "--no-reflogs", commits.get(merge)!, commits.get(draft)!]);
  });
});

test("Machine Git history rewrites JSON blobs separately from shared ordinary and symlink blobs", { timeout: 90_000 }, async () => {
  await withGitArchives(async ({ git, imported, replacement, hash, tree, commit, blob, ref, bundle }) => {
    const text = '{"secret":"\\u0063redential-archive-test"}\n';
    const credential = "credential-archive-test";
    const newValue = 'new "credential"\n';
    const id = hash(text);
    const files = ["a.txt", "settings.json", "records.JSONL", "logs.ndjson", "symlink.json"];
    const root = tree(files.map(name => `${name === "symlink.json" ? "120000" : "100644"} blob ${id}\t${name}\n`).join(""));
    const head = commit(root, [], "plain commit\n");
    ref("refs/heads/main", head);
    const digest = await bundle("--branches");
    let jsonCalls = 0;
    const replace = (value: string) => value.replace(credential, newValue);
    const result = await rewriteLinkedGitBundle(blob, digest, bytes => Buffer.from(replace(Buffer.from(bytes).toString())), bytes => {
      jsonCalls++;
      return new ArchiveJsonStrings(replace).push(bytes, true);
    });
    expect(result).toBeDefined();
    expect(jsonCalls).toBe(1);
    await blob.getFile(result!.digest, replacement);
    git(imported, ["bundle", "unbundle", replacement]);
    const next = result!.commits.get(head)!;
    for (const name of files) {
      const contents = git(imported, ["show", `${next}:${name}`]).toString();
      if (name === "a.txt" || name === "symlink.json") expect(contents).toBe(text);
      else expect(contents).toBe(JSON.stringify({ secret: newValue }) + "\n");
    }
    git(imported, ["fsck", "--strict", "--no-reflogs", next]);
  });
});

test("Machine Git archives reject known credentials in branch names, tree names, and commit identities", { timeout: 90_000 }, async () => {
  await withGitArchives(async ({ hash, tree, commit, blob, ref, bundle }) => {
    const safeActor = "Machine Test <test@example.invalid>";
    const credential = "credential-in-git-metadata";
    const bad = (value: string) => Buffer.from(value.replace(credential, "placeholder"));
    const rewrite = (bytes: Uint8Array) => bad(Buffer.from(bytes).toString());
    const empty = tree("");
    const valid = commit(empty, [], "safe\n");
    const commitAs = (author: string, committer: string) => hash(
      `tree ${empty}\nauthor ${author} 1701234567 +0330\ncommitter ${committer} 1701234567 +0330\n\nsafe\n`, "commit");
    const file = hash("safe\n");
    const testCases = [
      ["refs/heads/feature/" + credential, valid],
      ["refs/heads/file", commit(tree(`100644 blob ${file}\t${credential}.txt\n`), [], "safe\n")],
      ["refs/heads/folder", commit(tree(`040000 tree ${empty}\t${credential}\n`), [], "safe\n")],
      ["refs/heads/submodule", commit(tree(`160000 commit ${valid}\t${credential}\n`), [], "safe\n")],
      ["refs/heads/author", commitAs(`${credential} <test@example.invalid>`, safeActor)],
      ["refs/heads/committer", commitAs(safeActor, `Machine Test <${credential}@example.invalid>`)],
    ];
    for (const [name, id] of testCases) {
      ref(name, id);
      const digest = await bundle(name);
      await expect(rewriteLinkedGitBundle(blob, digest, rewrite)).rejects.toThrow(/^Machine Git archive contains a linked credential in metadata$/);
    }
  });
});

test("Machine Git credentials are not matched against object identifiers, timestamps, or unrelated headers", { timeout: 90_000 }, async () => {
  await withGitArchives(async ({ hash, tree, blob, ref, bundle }) => {
    const root = tree("");
    const timestamp = "1701234567";
    const timeZone = "+0330";
    const extra = "extra-header-value";
    const actor = `Machine Test <test@example.invalid> ${timestamp} ${timeZone}`;
    const id = hash(`tree ${root}\nauthor ${actor}\ncommitter ${actor}\nmachine-test ${extra}\n\nsafe\n`, "commit");
    const draftRef = "refs/mao/drafts/" + id;
    ref(draftRef, id);
    const digest = await bundle(draftRef);
    const candidates = [root, id, timestamp, timeZone, extra];
    expect(await rewriteLinkedGitBundle(blob, digest, bytes => {
      const text = Buffer.from(bytes).toString();
      return Buffer.from(candidates.reduce((value, candidate) => value.replace(candidate, "placeholder"), text));
    })).toBeUndefined();
  });
});
