import { AcpTransport, defaultAcpSpawn, withAcpFallback, type AcpSpawn } from "./acp";
import { harnessCredentialVariable, harnessEndpointEnv, OfficialCliTransport, resolveOfficialHarness, supportsLocalProjectMounts, type HarnessDefinition, type HarnessEvent, type HarnessTransport, type OfficialSpawn } from "./harness";
import { harnessEgressPlan } from "./harness-sandbox";
import { FactoryError } from "./legacy/errors";
import { HarnessTurn } from "./harness-turn";
import { canonicalBytes, digestBytes, SystemClock, type Clock } from "./legacy/foundation";

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const imagePattern = /^[^\s@]+@sha256:[a-f0-9]{64}$/;

/** A snapshot from the same profile resolver used by the production worker. */
export type ShadowOperatorBinding = {
  unitId: string;
  profileId: string;
  runtime: string;
  model: string;
  image?: string;
  network?: string;
  baseUrl?: string;
  profileVersion?: string;
  revisionId?: string;
};

/** Reviewed synthetic inputs and expected record identities. */
export type ShadowOperatorCase = {
  unitId: string;
  profileId: string;
  runtime: string;
  model: string;
  image: string;
  baseUrl?: string;
  network?: "none" | "egress";
  task: string;
  outputDigests: string[];
};

export type GraphShadowProviderApproval = {
  systemId: string;
  fixtureDigest: string;
  baseUrl: string;
  credentialRef: string;
};

type ShadowOptions = {
  cwd: string;
  /** The caller verifies the local runtime and the preloaded image before launching. */
  openTransport: (definition: HarnessDefinition, turn: HarnessTurn) => HarnessTransport;
  timeoutSeconds?: number;
  approval?: GraphShadowProviderApproval;
  readSecret?: (ref: string) => Promise<string | undefined>;
};

export type ShadowOperatorResult = {
  state: "passed" | "failed" | "not_performed";
  unitId: string;
  sampleDigest?: string;
  outputDigests?: string[];
  reason?: string;
};

export const graphShadowDeclarations = `CREATE TABLE IF NOT EXISTS business_graph_shadow_cases (
  business_system_id TEXT NOT NULL, unit_id TEXT NOT NULL, sample TEXT NOT NULL,
  PRIMARY KEY(business_system_id,unit_id)
)`;

export type OfflineGraphPlan = {
  digest: string;
  cases: Array<{ sample: ShadowOperatorCase; binding?: ShadowOperatorBinding; approval?: GraphShadowProviderApproval }>;
};

export type OfflineGraphEvidence = {
  digest: string;
  state: "passed" | "failed" | "not_performed";
  cases: ShadowOperatorResult[];
  attemptId?: string;
  startedAt?: string;
};

export function claimOfflineGraphPlan(plan: OfflineGraphPlan, prior: OfflineGraphEvidence | undefined, attemptId: string, at: string) {
  if (prior?.attemptId && prior.digest === plan.digest && prior.startedAt
    && Date.parse(at) - Date.parse(prior.startedAt) < 15 * 60_000) return undefined;
  return {
    digest: plan.digest, attemptId, startedAt: at, state: "not_performed",
    cases: plan.cases.map(({ sample }) => ({ unitId: sample.unitId, state: "not_performed" })),
  } satisfies OfflineGraphEvidence;
}

export function readGraphShadowCases(value: unknown, allowProviderSamples = false): ShadowOperatorCase[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10) return undefined;
  const seen = new Set<string>();
  const cases: ShadowOperatorCase[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const { unitId, profileId, runtime, model, image, baseUrl, network, task, outputDigests } = item;
    const external = network === "egress";
    if (network !== undefined && network !== "none" && !external) return undefined;
    if (external && (!allowProviderSamples || typeof baseUrl !== "string" || !providerEndpoint(baseUrl))) return undefined;
    if ([unitId, profileId, runtime, model, image, task].some((field) => typeof field !== "string" || !field.trim())
      || (!external && baseUrl !== undefined && (typeof baseUrl !== "string" || (baseUrl && !loopbackEndpoint(baseUrl))))
      || !imagePattern.test(image) || Buffer.byteLength(task) > 64 * 1024
      || !Array.isArray(outputDigests) || outputDigests.length < 1 || outputDigests.length > 50
      || outputDigests.some((digest: unknown) => typeof digest !== "string" || !digestPattern.test(digest))
      || seen.has(unitId)) return undefined;
    seen.add(unitId);
    cases.push({ unitId, profileId, runtime, model, image, baseUrl: baseUrl || "", task, outputDigests, ...(external ? { network } : {}) });
  }
  return cases;
}

function providerEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return false;
    harnessEgressPlan(value, "", "base-url");
    return !loopbackEndpoint(value);
  } catch { return false; }
}

export function readGraphShadowProviderApproval(value: string | undefined): GraphShadowProviderApproval | undefined {
  if (!value) return;
  const invalid = () => new FactoryError("GRAPH_SHADOW_PROVIDER_CONFIG_INVALID", "外部影子供应商配置无效");
  let raw: GraphShadowProviderApproval;
  try { raw = JSON.parse(value); }
  catch { throw invalid(); }
  if (!raw || typeof raw.systemId !== "string" || !raw.systemId.trim()
    || typeof raw.fixtureDigest !== "string" || !digestPattern.test(raw.fixtureDigest)
    || typeof raw.baseUrl !== "string" || !providerEndpoint(raw.baseUrl)
    || typeof raw.credentialRef !== "string" || !/^vault:\/\/shadow\/[A-Za-z0-9_/-]+$/.test(raw.credentialRef)) throw invalid();
  const { systemId, fixtureDigest, baseUrl, credentialRef } = raw;
  return { systemId, fixtureDigest, baseUrl, credentialRef };
}

export function graphShadowFixtureDigest(sample: ShadowOperatorCase): string {
  const { unitId, profileId, runtime, model, image, task } = sample;
  return digestBytes(canonicalBytes({ unitId, profileId, runtime, model, image, baseUrl: sample.baseUrl ?? "", task,
    expected: [...sample.outputDigests].sort(), ...(sample.network === "egress" ? { network: sample.network } : {}),
  }));
}

export function prepareOfflineGraphPlan(graph: Record<string, unknown>, cases: OfflineGraphPlan["cases"]): OfflineGraphPlan {
  return { cases, digest: digestBytes(canonicalBytes(JSON.parse(JSON.stringify({ graph, cases })))) };
}

export async function executeOfflineGraphPlan(plan: OfflineGraphPlan, options: {
  cwd: string; spawn?: OfficialSpawn; acpSpawn?: AcpSpawn; clock?: Clock; readSecret?: ShadowOptions["readSecret"];
}): Promise<OfflineGraphEvidence> {
  const cases: ShadowOperatorResult[] = [];
  const clock = options.clock ?? new SystemClock();
  const deadline = clock.now().getTime() + 60_000;
  for (const { sample, binding, approval } of plan.cases) {
    const timeLeft = Math.floor((deadline - clock.now().getTime()) / 1_000);
    if (timeLeft < 1) {
      cases.push({ unitId: sample.unitId, state: "not_performed", reason: "shadow_harness_timeout" });
      continue;
    }
    if (!binding || (!options.spawn && !options.acpSpawn && !supportsLocalProjectMounts())) {
      cases.push({ unitId: sample.unitId, state: "not_performed", reason: binding ? "local_container_unavailable" : "offline_binding_unavailable" });
      continue;
    }
    cases.push(await runBusinessGraphHarnessShadow(binding, sample, {
      cwd: options.cwd,
      timeoutSeconds: timeLeft,
      approval,
      readSecret: options.readSecret,
      openTransport: (definition, turn) => {
        const cli = new OfficialCliTransport(definition, turn.ownCliProcess(options.spawn));
        if (!options.acpSpawn && options.spawn) return cli;
        if (definition.transportPreference === "official-cli") return cli;
        const acp = new AcpTransport(definition, turn.ownProcess(options.acpSpawn ?? defaultAcpSpawn));
        return definition.cliFallback ? withAcpFallback(acp, cli) : acp;
      },
    }));
  }
  const state = cases.some((item) => item.state === "failed") ? "failed"
    : cases.length && cases.every((item) => item.state === "passed") ? "passed" : "not_performed";
  return { digest: plan.digest, state, cases };
}

function loopbackEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return (url.protocol === "http:" || url.protocol === "https:") && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function recordDigest(event: HarnessEvent): string | undefined {
  const metadata = event.metadata;
  const value = metadata?.record && typeof metadata.record === "object" ? metadata.record as Record<string, unknown> : metadata;
  const summary = value?.summary ?? value?.title ?? value?.description;
  if (typeof value?.kind !== "string" || !value.kind.trim() || typeof summary !== "string" || !summary.trim()
    || typeof value.ref !== "string" || !value.ref.trim() || (value.schema !== undefined && value.schema !== "mao.business-record/1")
    || (value.record_type !== undefined && value.record_type !== "artifact" && value.record_type !== "material")
    || (value.files !== undefined && (!Array.isArray(value.files) || value.files.length > 0))) return undefined;
  return digestBytes(canonicalBytes({ kind: value.kind, recordType: value.record_type ?? "material", summary }));
}

/**
 * Runs one declared offline fixture through its bound Harness transport.
 * The request gives the container a synthetic task and empty scratch space.
 */
export async function runBusinessGraphHarnessShadow(binding: ShadowOperatorBinding, sample: ShadowOperatorCase, options: ShadowOptions): Promise<ShadowOperatorResult> {
  const { unitId, profileId, runtime, model, image } = binding;
  const baseUrl = binding.baseUrl ?? "";
  const definition = resolveOfficialHarness(runtime);
  const network = sample.network ?? "none";
  if (!definition || !model.trim() || !image || !imagePattern.test(image) || binding.network !== network
    || unitId !== sample.unitId || profileId !== sample.profileId || runtime !== sample.runtime
    || model !== sample.model || image !== sample.image || baseUrl !== (sample.baseUrl ?? "")) {
    return { state: "not_performed", unitId, reason: "offline_binding_unavailable" };
  }
  if (network === "none" && baseUrl && !loopbackEndpoint(baseUrl)) return { state: "not_performed", unitId, reason: "offline_provider_unavailable" };
  const expected = [...sample.outputDigests].sort();
  if (!sample.task.trim() || Buffer.byteLength(sample.task) > 64 * 1024 || !expected.length
    || expected.length > 50 || expected.some((value) => !digestPattern.test(value))) {
    return { state: "not_performed", unitId, reason: "invalid_shadow_fixture" };
  }

  const timeout = options.timeoutSeconds ?? 60;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) return { state: "not_performed", unitId, reason: "invalid_shadow_timeout" };
  const sampleDigest = graphShadowFixtureDigest(sample);
  const credentialEnv: Record<string, string> = {};
  if (network === "egress") {
    const { approval, readSecret } = options;
    const variable = harnessCredentialVariable(definition);
    if (!approval || !readSecret || approval.fixtureDigest !== sampleDigest || approval.baseUrl !== baseUrl
      || !providerEndpoint(baseUrl) || !variable || definition.id === "zcode") {
      return { state: "not_performed", unitId, reason: "shadow_provider_unapproved" };
    }
    let credential: string | undefined;
    try { credential = await readSecret(approval.credentialRef); }
    catch { return { state: "not_performed", unitId, reason: "shadow_provider_unavailable" }; }
    if (!credential?.trim()) return { state: "not_performed", unitId, reason: "shadow_provider_unavailable" };
    credentialEnv[variable] = credential;
  }
  const turn = new HarnessTurn(timeout);
  const outputDigests: string[] = [];
  const finish = (state: "passed" | "failed", reason?: string): ShadowOperatorResult => ({
    state, unitId, sampleDigest, outputDigests: [...outputDigests].sort(), ...(reason ? { reason } : {}),
  });
  try {
    const session = await turn.start(options.openTransport(definition, turn), {
      task: sample.task,
      contract: "执行合成验收样本。每个结果输出 mao.record，填写 kind、ref、record_type 和 summary。使用本轮提供的样本数据。",
      model,
      requireModelSelection: true,
      cwd: options.cwd,
      containerImage: image,
      pullPolicy: "never",
      network,
      ...(network === "egress" ? { egressScope: "base-url" as const, egressBaseUrl: baseUrl } : {}),
      env: { ...harnessEndpointEnv(definition, baseUrl), ...credentialEnv },
    });
    let completed = false;
    for await (const event of turn.events(session)) {
      if (event.type === "session.failed") return finish("failed", "shadow_harness_failed");
      if (event.type === "secret.request" || event.type === "operator.signal") return finish("failed", "shadow_resource_requested");
      if (event.type === "session.finished") completed = true;
      if (event.type !== "record") continue;
      const digest = recordDigest(event);
      if (!digest || outputDigests.length >= expected.length) return finish("failed", "shadow_record_invalid");
      outputDigests.push(digest);
    }
    if (!completed) return finish("failed", "shadow_harness_incomplete");
    const actual = [...outputDigests].sort();
    return expected.length === actual.length && expected.every((digest, index) => digest === actual[index])
      ? finish("passed") : finish("failed", "shadow_output_mismatch");
  } catch (error) {
    return finish("failed", error instanceof Error && error.message === "SESSION_TIMEOUT" ? "shadow_harness_timeout" : "shadow_harness_unavailable");
  } finally { await turn.close(); }
}
