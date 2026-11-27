import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { harnessControlPlaneRoot, type HarnessDefinition } from "./harness";
import { getActivePlatformSettings } from "./platform-settings";

type AdapterPackage = { name: string; bin: string; node: string };
export type HarnessAdapterReceipt = { runtime: string; package: string; version: string; integrity: string; path: string; registry: string };

const PACKAGES: Partial<Record<HarnessDefinition["id"], AdapterPackage>> = {
  "claude-code": { name: "@agentclientprotocol/claude-agent-acp", bin: "claude-agent-acp", node: ">=22" },
  codex: { name: "@agentclientprotocol/codex-acp", bin: "codex-acp", node: ">=22" },
  pi: { name: "@openma/pi-acp", bin: "openma-pi-acp", node: ">=22.19" },
  zcode: { name: "zcode-acp-server", bin: "zcode-acp-server", node: ">=22" },
  "antigravity-cli": { name: "agy-acp", bin: "agy-acp", node: ">=22" },
};

function registry(): string {
  const configured = process.env.MAO_NPM_REGISTRY?.trim() || getActivePlatformSettings().acp.npmRegistry?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  return process.env.MAO_GEOIP_COUNTRY?.trim().toUpperCase() === "CN"
    ? "https://registry.npmmirror.com"
    : "https://registry.npmjs.org";
}

function packagePath(name: string): string {
  return name.startsWith("@") ? `${encodeURIComponent(name.split("/")[0])}%2f${encodeURIComponent(name.split("/")[1])}` : encodeURIComponent(name);
}

function integrity(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

export function harnessAdapterPackage(definition: HarnessDefinition): AdapterPackage | undefined {
  return PACKAGES[definition.id];
}

export async function ensureHarnessAdapter(definition: HarnessDefinition, root = process.env.FACTORY_ROOT ?? join(harnessControlPlaneRoot, ".factory")): Promise<HarnessAdapterReceipt | undefined> {
  const packageInfo = harnessAdapterPackage(definition);
  if (!packageInfo) return undefined;
  const source = registry();
  const metadataResponse = await fetch(`${source}/${packagePath(packageInfo.name)}`, { headers: { accept: "application/json" } });
  if (!metadataResponse.ok) throw new Error(`Harness adapter registry lookup failed (${metadataResponse.status})`);
  const metadata = await metadataResponse.json() as { "dist-tags"?: { latest?: string }; versions?: Record<string, { dist?: { tarball?: string; integrity?: string } }> };
  const version = metadata["dist-tags"]?.latest;
  const details = version ? metadata.versions?.[version] : undefined;
  const tarball = details?.dist?.tarball;
  const expected = details?.dist?.integrity;
  if (!version || !tarball || !expected || !/^sha512-[A-Za-z0-9+/]+=*$/.test(expected)) throw new Error("Harness adapter metadata has no verifiable latest package");
  const destination = resolve(root, "harness", "adapters", definition.id, version);
  const receiptPath = join(destination, "adapter.tgz");
  const existing = readFileSafe(receiptPath);
  if (existing && integrity(existing) === expected) return { runtime: definition.id, package: packageInfo.name, version, integrity: expected, path: destination, registry: source };
  const response = await fetch(tarball, { headers: { accept: "application/octet-stream" } });
  if (!response.ok) throw new Error(`Harness adapter download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (integrity(bytes) !== expected) throw new Error("Harness adapter integrity verification failed");
  mkdirSync(destination, { recursive: true });
  const temporary = `${receiptPath}.tmp-${process.pid}`;
  try {
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, receiptPath);
    writeFileSync(join(destination, "adapter.json"), JSON.stringify({ runtime: definition.id, package: packageInfo.name, version, integrity: expected, registry: source }), { encoding: "utf8", mode: 0o600 });
    const npm = Bun.which("npm");
    if (!npm) throw new Error("Node.js npm is required to install the ACP adapter");
    const child = Bun.spawn([npm, "install", "--ignore-scripts", "--no-package-lock", "--prefix", destination, "--registry", source, `${packageInfo.name}@${version}`], { stdout: "pipe", stderr: "ignore" });
    const exitCode = await child.exited;
    if (exitCode !== 0) throw new Error("Harness ACP adapter installation failed");
  } finally { rmSync(temporary, { force: true }); }
  return { runtime: definition.id, package: packageInfo.name, version, integrity: expected, path: destination, registry: source };
}

function readFileSafe(path: string): Uint8Array | undefined {
  try { return readFileSync(path); } catch { return undefined; }
}
