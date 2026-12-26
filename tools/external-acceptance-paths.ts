import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { listFiles } from "../backend/mrl/factory/paths";

/** Repository roots whose test files participate in the acceptance contract. */
export const externalAcceptanceRoots = ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes"] as const;
const marker = /^\/\/\s*@external-acceptance-file\b/m;

/**
 * Discover external acceptance files from their source marker. Keeping this
 * derived from the repository prevents the standalone external runner from
 * silently drifting when a new host integration test is added.
 */
export function discoverExternalAcceptanceFiles(root: string): string[] {
  return externalAcceptanceRoots
    .flatMap((directory) => listFiles(join(root, directory)))
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => marker.test(readFileSync(file, "utf8")))
    .sort();
}

/** Return repository-relative paths for diagnostics and test assertions. */
export function externalAcceptanceRelativeFiles(root: string): string[] {
  return discoverExternalAcceptanceFiles(root).map((file) => relative(root, file).replaceAll("\\", "/"));
}

/**
 * A marker is meaningful only in the acceptance roots. This catches accidental
 * placement in output copies or unrelated fixtures before any test process is
 * started.
 */
export function misplacedExternalAcceptanceMarkers(root: string): string[] {
  const scanRoots = ["backend", "frontend", "tests", "tools", "output"]
    .map((directory) => join(root, directory));
  const all = scanRoots.flatMap((directory) => listFiles(directory))
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => marker.test(readFileSync(file, "utf8")));
  const allowed = new Set(discoverExternalAcceptanceFiles(root));
  return all.filter((file) => !allowed.has(file)).map((file) => relative(root, file).replaceAll("\\", "/")).sort();
}
