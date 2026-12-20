import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

export function copyWebLicenses(dist: string) {
  const output = join(dist, "licenses");
  mkdirSync(output, { recursive: true });
  copyFileSync(join(root, "LICENSE"), join(output, "AGPL-3.0-only.txt"));
  copyFileSync(join(root, "docs/legal/third-party-notices.txt"), join(output, "third-party-notices.txt"));
}

if (import.meta.main) copyWebLicenses(join(root, "frontend/dist"));
