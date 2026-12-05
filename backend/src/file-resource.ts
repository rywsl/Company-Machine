import { lstatSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { inspectPortableFile, publishBusinessDirectory } from "./business-package";
import { resourceFileKey, resourceObject, type ExternalResourceAdapter, type ResourceObject, type ResourcePart } from "./external-resource-types";
import { maxArchiveReviewBytes } from "./archive-review";

type SourceFile = { key: string; path: string; text: boolean };
const manifestName = "files.json";
const receiptName = ".mao-resource-receipt";

function sourceFiles(config: ResourceObject): SourceFile[] {
  if (!Array.isArray(config.files) || !config.files.length) throw new Error("business resource files must be registered");
  const keys = new Set<string>();
  return config.files.map((value: unknown) => {
    const row = resourceObject(value);
    const key = resourceFileKey(row?.key);
    const normalized = key.toLowerCase();
    if (normalized === manifestName || keys.has(normalized) || typeof row?.path !== "string" || !isAbsolute(row.path)) throw new Error("invalid registered business resource file");
    keys.add(normalized);
    return { key, path: row.path, text: row.text === true };
  });
}

function targetDirectory(config: ResourceObject): string {
  if (typeof config.directory !== "string" || !isAbsolute(config.directory)) throw new Error("invalid isolated business resource directory");
  return config.directory;
}

function logicalNames(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new Error("invalid business resource file scope");
  const names = value.map(resourceFileKey);
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) throw new Error("duplicate business resource file name");
  return names;
}

export const fileResource: ExternalResourceAdapter = {
  version: "1",
  captureBinding(config) {
    const directory = targetDirectory(config);
    const names = logicalNames(config.files);
    const textFiles = config.textFiles === undefined ? [] : logicalNames(config.textFiles);
    if (textFiles.some((key) => !names.includes(key))) throw new Error("business resource text files are outside the installed scope");
    return { files: names.map((key) => ({ key, path: join(directory, key), text: textFiles.includes(key) })) };
  },
  async capture(config, directory, review, includeSensitive) {
    const selected = sourceFiles(config);
    const parts: ResourcePart[] = [];
    const manifest: Array<{ key: string; digest: string; size: number }> = [];
    for (const file of selected) {
      const reviewedName = await review({ key: file.key }, () => false);
      if (!reviewedName) return undefined;
      const stat = lstatSync(file.path);
      if (!stat.isFile()) throw new Error("registered business resource file must be regular");
      const path = join(directory, file.key);
      if (includeSensitive) await copyFile(file.path, path);
      else {
        if (!file.text || stat.size > maxArchiveReviewBytes) return undefined;
        let content: string;
        try { content = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file.path)); }
        catch { return undefined; }
        const reviewed = await review({ content });
        const transformed = resourceObject(reviewed)?.content;
        if (typeof transformed !== "string") return undefined;
        await Bun.write(path, transformed);
      }
      manifest.push({ key: file.key, ...await inspectPortableFile(path) });
      parts.push({ key: file.key, path });
    }
    const path = join(directory, manifestName);
    await Bun.write(path, JSON.stringify({ format: "mao.files-resource/1", files: manifest }, null, 2));
    return [{ key: manifestName, path }, ...parts];
  },
  async restore(config, files, restoreKey) {
    const target = targetDirectory(config);
    const expected = logicalNames(config.files);
    const manifestPath = files.get(manifestName);
    if (files.size !== expected.length + 1 || !manifestPath) throw new Error("business resource file scope differs from target");
    const manifest = resourceObject(JSON.parse(await Bun.file(manifestPath).text()));
    if (manifest?.format !== "mao.files-resource/1" || !Array.isArray(manifest.files) || manifest.files.length !== expected.length) throw new Error("invalid business resource file manifest");
    const validated = await Promise.all(expected.map(async (key) => {
      const matches = (manifest.files as Array<{ key: string; digest: string; size: number }>).filter((file) => file?.key === key);
      const source = files.get(key);
      if (!source || matches.length !== 1) throw new Error("business resource file missing");
      const actual = await inspectPortableFile(source);
      if (actual.digest !== matches[0].digest || actual.size !== matches[0].size) throw new Error("business resource file checksum differs");
      return { key, source, ...actual };
    }));
    try {
      await publishBusinessDirectory(target, async (stage) => {
        for (const file of validated) await copyFile(file.source, join(stage, file.key));
        await Bun.write(join(stage, receiptName), restoreKey);
      });
    } catch (error) {
      const receipt = join(target, receiptName);
      if (!lstatSync(target).isDirectory() || !lstatSync(receipt).isFile() || await Bun.file(receipt).text() !== restoreKey) throw error;
      for (const file of validated) {
        const actual = await inspectPortableFile(join(target, file.key));
        if (actual.digest !== file.digest || actual.size !== file.size) throw new Error("previously restored business resource file changed");
      }
    }
  },
  async verifyBinding(config) {
    const target = targetDirectory(config);
    if (!lstatSync(target).isDirectory()) throw new Error("isolated business resource directory is unavailable");
    for (const key of logicalNames(config.files)) await inspectPortableFile(join(target, key));
  },
};
