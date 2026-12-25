import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUuid, SystemClock, type Clock } from "./legacy/foundation";
import { FactoryError } from "./legacy/errors";
import { builtinConstitutionSource, validateArchivedConstitution, validateConstitutionMrl } from "./mrl-governance-api";

type Trust = { id: string; publicKey: string; baseline: string };
type Revision = {
  version: number;
  previous: string;
  proposalId: string;
  source: string;
  digest: string;
  signedAt: string;
  signature: string;
};

const manifestName = "authority.json";
const revisionName = (version: number) => `constitution-${String(version).padStart(12, "0")}.json`;
const revisionPattern = /^constitution-\d{12}\.json$/;
const recordDigest = (record: Revision) => createHash("sha256").update(JSON.stringify(record)).digest("hex");
const authorityError = () => new FactoryError("CONSTITUTION_AUTHORITY_INVALID", "宿主宪法账本无法校验");

function signable(id: string, entry: Omit<Revision, "signature">) {
  return Buffer.from(JSON.stringify(["mao-constitution/1", id, entry.version, entry.previous, entry.proposalId, entry.digest, entry.signedAt]));
}

function trustAt(directory: string): Trust {
  if (!isAbsolute(directory)) throw authorityError();
  const trust = JSON.parse(readFileSync(join(directory, manifestName), "utf8")) as Trust;
  if (typeof trust.id !== "string" || !trust.id || typeof trust.baseline !== "string"
    || !validateArchivedConstitution(trust.baseline).ok || createPublicKey(trust.publicKey).asymmetricKeyType !== "ed25519") {
    throw authorityError();
  }
  return trust;
}

function ledgerAt(directory: string) {
  const trust = trustAt(directory);
  const key = createPublicKey(trust.publicKey);
  const entries: Revision[] = [];
  let source = trust.baseline;
  let digest = validateConstitutionMrl(source).digest;
  let previous = digest;
  const proposals = new Set<string>();
  for (const name of readdirSync(directory).filter(name => revisionPattern.test(name)).sort()) {
    const version = entries.length + 1;
    const entry = JSON.parse(readFileSync(join(directory, name), "utf8")) as Revision;
    const checked = typeof entry.source === "string" ? validateArchivedConstitution(entry.source) : undefined;
    if (name !== revisionName(version) || entry.version !== version || entry.previous !== previous || typeof entry.proposalId !== "string"
      || !entry.proposalId || proposals.has(entry.proposalId) || !checked?.ok || checked.digest !== entry.digest
      || !Number.isFinite(Date.parse(entry.signedAt)) || typeof entry.signature !== "string"
      || !verify(null, signable(trust.id, entry), key, Buffer.from(entry.signature, "base64url"))) throw authorityError();
    entries.push(entry);
    proposals.add(entry.proposalId);
    previous = recordDigest(entry);
    source = entry.source;
    digest = entry.digest;
  }
  return { trust, entries, source, digest, previous };
}

export function readConstitutionAuthority(directory: string, minimumVersion = 0) {
  try {
    const ledger = ledgerAt(directory);
    if (!Number.isSafeInteger(minimumVersion) || minimumVersion < 0 || ledger.entries.length < minimumVersion) throw authorityError();
    return ledger;
  }
  catch { throw authorityError(); }
}

export function readConfiguredConstitutionAuthority() {
  const directory = process.env.MAO_CONSTITUTION_AUTHORITY_DIR?.trim();
  const minimumVersion = process.env.MAO_CONSTITUTION_AUTHORITY_MIN_VERSION?.trim();
  if (!directory && minimumVersion) throw authorityError();
  return directory ? readConstitutionAuthority(directory, minimumVersion ? Number(minimumVersion) : 0) : undefined;
}

function canonicalPath(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    const parent = dirname(path);
    if ((error as { code?: string }).code !== "ENOENT" || parent === path) throw error;
    return join(canonicalPath(parent), basename(path));
  }
}

export function assertIndependentConstitutionAuthority(...roots: string[]) {
  const directory = process.env.MAO_CONSTITUTION_AUTHORITY_DIR?.trim();
  if (!directory) return;
  readConfiguredConstitutionAuthority();
  const authority = canonicalPath(directory);
  const contains = (root: string, child: string) => {
    const path = relative(root, child);
    return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep));
  };
  for (const root of roots) {
    const path = canonicalPath(resolve(root));
    if (contains(path, authority) || contains(authority, path)) {
      throw new FactoryError("CONSTITUTION_AUTHORITY_PATH_OVERLAP", "宪法账本必须独立于工厂数据和备份路径");
    }
  }
}

function publishRecord(directory: string, name: string, record: unknown) {
  const temporary = join(directory, `.${randomUuid()}.tmp`);
  writeFileSync(temporary, JSON.stringify(record) + "\n", { encoding: "utf8", flag: "wx", mode: 0o640, flush: true });
  try { linkSync(temporary, join(directory, name)); }
  finally { unlinkSync(temporary); }
}

export function initializeConstitutionAuthority(directory: string, publicKey: string) {
  if (!isAbsolute(directory)) throw authorityError();
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "ed25519") throw authorityError();
  mkdirSync(directory, { mode: 0o750 });
  const baseline = builtinConstitutionSource();
  publishRecord(directory, manifestName, { id: randomUuid(), publicKey: key.export({ format: "pem", type: "spki" }), baseline });
  return { version: 0, digest: validateConstitutionMrl(baseline).digest };
}

export function adoptConstitution(directory: string, privateKey: string, proposalId: string, baseVersion: number, baseDigest: string, source: string, expectedDigest: string, clock: Clock = new SystemClock()) {
  const ledger = readConstitutionAuthority(directory);
  const check = validateConstitutionMrl(source);
  if (!proposalId || !check.ok || check.digest !== expectedDigest) throw new FactoryError("CONSTITUTION_MRL_INVALID", "宪法 MRL 校验未通过");
  if (ledger.entries.length !== baseVersion || ledger.digest !== baseDigest || ledger.entries.some(entry => entry.proposalId === proposalId)) {
    throw new FactoryError("CONSTITUTION_PROPOSAL_STALE", "宪法签批所依据的版本已变化，请重新提交草案");
  }
  const key = createPrivateKey(privateKey);
  const publicKey = createPublicKey(key).export({ format: "pem", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519" || publicKey !== ledger.trust.publicKey) throw authorityError();
  const entry = {
    version: ledger.entries.length + 1, previous: ledger.previous, proposalId, source, digest: check.digest, signedAt: clock.now().toISOString(),
  };
  const signature = sign(null, signable(ledger.trust.id, entry), key).toString("base64url");
  try { publishRecord(directory, revisionName(entry.version), { ...entry, signature }); }
  catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
    throw new FactoryError("CONSTITUTION_PROPOSAL_STALE", "另一份宪法修订已经生效");
  }
  return { proposalId, version: entry.version, digest: entry.digest };
}
