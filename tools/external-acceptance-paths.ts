import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { listFiles } from "../backend/mrl/factory/paths";

/** Repository roots whose test files participate in the acceptance contract. */
export const externalAcceptanceRoots = ["backend/tests", "backend/runtime", "backend/mrl", "tests/fakes"] as const;
const marker = /^\/\/\s*@external-acceptance-file\b/m;

/**
 * Commands that require a host installation and therefore cannot run in the
 * self-contained unit/Bun acceptance suite. Keep this list intentionally
 * narrow. It is a source-policy guard for direct Git process launches, not a
 * replacement for the external acceptance runner.
 */
const externalCommandPatterns = [
  /Bun\.which\(\s*["']git["']\s*\)/,
  /resolveGitExecutable\(\)/,
  /(?:Bun\.)?spawn(?:Sync)?\(\s*\[\s*["']git["']/,
  /\b\w+\.spawn(?:Sync)?\(\s*\[\s*["']git["']/,
  /runCommand\(\s*\[\s*["']git["']/,
  /\brun\(\s*\[\s*["']git["']/,
];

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
 * A marker is meaningful only in the source tree. Generated `output/` trees
 * are intentionally excluded because they can contain thousands of copied
 * files. Exact repository-relative test selection separately prevents an
 * output copy from entering the default or external acceptance suite.
 */
export function misplacedExternalAcceptanceMarkers(root: string): string[] {
  const scanRoots = ["backend", "frontend", "tests", "tools"]
    .map((directory) => join(root, directory));
  const all = scanRoots.flatMap((directory) => listFiles(directory))
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => marker.test(readFileSync(file, "utf8")));
  const allowed = new Set(discoverExternalAcceptanceFiles(root));
  return all.filter((file) => !allowed.has(file)).map((file) => relative(root, file).replaceAll("\\", "/")).sort();
}

/**
 * Find direct Git process calls that were not explicitly moved to the
 * external acceptance suite. Indirect capability tests may mention Git as a
 * domain value and are not matched by this policy.
 */
export function unmarkedExternalCommandTests(root: string): string[] {
  return externalAcceptanceRoots
    .flatMap((directory) => listFiles(join(root, directory)))
    .filter((file) => file.endsWith(".test.ts"))
    .filter((file) => !marker.test(readFileSync(file, "utf8")))
    .filter((file) => externalCommandPatterns.some((pattern) => pattern.test(readFileSync(file, "utf8"))))
    .map((file) => relative(root, file).replaceAll("\\", "/"))
    .sort();
}
