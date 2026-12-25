import { relative } from "node:path";

export function exactBunTestPath(root: string, file: string, allowedRoots: readonly string[]): string {
  const path = relative(root, file).replaceAll("\\", "/");
  if (!path || path === ".." || path.startsWith("../") || /^[a-z]:/i.test(path)
      || !allowedRoots.some(directory => path.startsWith(directory.replaceAll("\\", "/") + "/"))) {
    throw new Error("Acceptance test path is outside the configured roots");
  }
  return "./" + path;
}
