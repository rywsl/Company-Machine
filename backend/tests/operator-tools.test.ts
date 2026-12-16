import { expect, test } from "bun:test";
import { linkSync, mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryError } from "../src/legacy/errors";
import { FakeClock } from "../src/legacy/foundation";
import { openOperatorMailbox, writePlatformContract } from "../src/platform-contract";
import { createOperatorTools } from "../src/operator-tools";
import { prepareProjectSources } from "../src/project-source-mounts";
import type { Project } from "../src/models";

test("Operator tooling is discoverable through its real Bun client and fenced to one active claim", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-tool-test-"));
  let ownsClaim = true;
  const tools = createOperatorTools({
    clock: new FakeClock(), container: false, chromeExecutable: join(directory, "missing-chrome"),
    outputDirectory: () => directory,
    verify: () => {
      if (!ownsClaim) throw new FactoryError("CLAIM_LOST", "claim lost");
    },
  });
  const mailbox = openOperatorMailbox(undefined, undefined, tools);
  try {
    const contract = writePlatformContract(join(directory, "contract"), "operator");
    const client = join(contract, "machine.mjs");
    const call = async (op: string, args?: Record<string, unknown>) => {
      const child = Bun.spawn([process.execPath, client, op, ...(args ? [JSON.stringify(args)] : [])], {
        env: { ...process.env, MAO_OPERATOR_MAILBOX: mailbox.root }, stdout: "pipe", stderr: "pipe",
      });
      const [status, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      return { status, output, error };
    };
    const list = await call("tool.list");
    expect(list.status).toBe(0);
    expect(JSON.parse(list.output)).toMatchObject({
      runtime: { name: "bun", command: process.execPath, version: Bun.version },
      projects: [],
      items: [], unavailable: [{ id: "tool.html.print", reason: "MACHINE_ONLY_OUTPUT" }],
    });
    expect(await readFile(join(contract, "contract", "machines.md"), "utf8")).toContain('Run bun "$MAO_PLATFORM_CONTRACT_ROOT/machine.mjs"');
    expect((await call("tool.html.print", { html: "../card.html", pdf: "card.pdf" })).error).toContain("OPERATOR_TOOL_FORBIDDEN");
    expect((await call("tool.html.print", { html: "card.html", pdf: "other/card.pdf" })).error).toContain("OPERATOR_TOOL_FORBIDDEN");
    await writeFile(join(directory, "private.html"), "<h1>仅用于测试</h1>");
    linkSync(join(directory, "private.html"), join(directory, "card.html"));
    expect((await call("tool.html.print", { html: "card.html", pdf: "card.pdf" })).error).toContain("OPERATOR_TOOL_FORBIDDEN");
    expect(tools.printReceipts.size).toBe(0);
    ownsClaim = false;
    expect((await call("tool.list")).error).toContain("claim lost");
  } finally {
    await mailbox.stop();
    mailbox.remove();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Operator tool discovery reports usable commands and versions from mounted sources", async () => {
  const root = mkdtempSync(join(tmpdir(), "mao-project-tool-test-"));
  const projectDir = join(root, "project");
  await mkdir(projectDir);
  const revision = "sha256:" + "a".repeat(64);
  const project: Project = {
    id: "tools-project", name: "Tools fixture", metadata: {}, createdAt: "", updatedAt: "", secretRequests: [],
    sources: [{ id: "source", projectId: "tools-project", kind: "local_folder", localFolder: projectDir, metadata: { digest: revision }, createdAt: "" }],
  };
  try {
    await writeFile(join(projectDir, "package.json"), JSON.stringify({
      name: "@example/tools", version: "1.2.3", scripts: { normalize: "bun normalize.ts" },
      bin: { convert: "./normalize.ts", missing: "./missing.ts", invalid: "../not-in-mount.ts" },
    }));
    await writeFile(join(projectDir, "normalize.ts"), "export {}");
    await writeFile(join(root, "not-in-mount.ts"), "export {}");
    const prepared = await prepareProjectSources(project, () => undefined, []);
    try {
      const tools = createOperatorTools({
        clock: new FakeClock(), container: true, managedImage: true, outputDirectory: () => undefined,
        projectSources: () => prepared, verify: () => undefined,
      });
      const discovered = await tools.handle("tool.list", {});
      expect(discovered).toMatchObject({ projects: [
        { package: "@example/tools", version: "1.2.3", revision, sourceIndex: 1, cwd: "/mao/sources/1", entries: [
          { name: "normalize", argv: ["bun", "--bun", "run", "normalize"] },
          { name: "convert", argv: ["bun", "./normalize.ts"] },
        ] },
      ] });
      tools.close();
    } finally {
      prepared.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

