import { tr } from "./translations";
import { documentLocale } from "./locale";
import { apiMessageHeader, localizedApiMessage } from "../../shared/api-messages";
import type { WebLogCategory } from "../../backend/src/web-log-category";
import { archiveSha256 } from "./archive-sha256";
import type { ProjectUploadFile } from "./project-upload";
import type {
  RunWorkLogPage,
  AssetPageData,
  AssetRecord,
  AssetContent,
  Bootstrap,
  BusinessBundleExportSummary,
  BusinessBundleInstallation,
  BusinessBundleTarget,
  BusinessRun,
  BusinessRunDiagnosis,
  BusinessRunFaultRecheck,
  BusinessRunMode,
  BusinessRunParameterValue,
  BusinessRunSummary,
  BusinessSystemDetail,
  ConstitutionValidationResult,
  ConstitutionView,
  ConstitutionDraft,
  ContextReference,
  DeliverySummaryRecord,
  DeliveryWebhookRecord,
  EventRecord,
  FactoryContinuation,
  FactoryJoin,
  ForemanHistoryItem,
  ForemanPlan,
  ForemanTurn,
  Graph,
  HarnessCredentialOption,
  HarnessProfile,
  HarnessRecord,
  HumanActionCard,
  HumanActionEvidence,
  IngressRequestRecord,
  IngressRouteRecord,
  LogPageData,
  MrlEvaluationResult,
  ModelCatalog,
  MentionNode,
  OperatorBindingView,
  PendingArchiveCredentials,
  PlatformSettings,
  ProjectSourceDetails,
  RecycledWorkarea,
  RunInputCandidate,
  ScheduledTask,
  SecretRecord,
  StreamEvent,
  TalkMessage,
  WorkareaDeletionScope,
} from "./types";

export type WebScope = { business_system_id?: string; project_id?: string };

function scopeQuery(scope?: WebScope): string {
  if (!scope) return "";
  const query = new URLSearchParams();
  if (scope.business_system_id) query.set("business_system_id", scope.business_system_id);
  if (scope.project_id) query.set("project_id", scope.project_id);
  const encoded = query.toString();
  return encoded ? `&${encoded}` : "";
}

export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(message: string, status: number, payload: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export function authHeaders(): Record<string, string> {
  const runtime = globalThis as typeof globalThis & { __MAO_AUTH_TOKEN__?: string; __MAO_CSRF_TOKEN__?: string };
  const token = runtime.__MAO_AUTH_TOKEN__ ?? import.meta.env.VITE_MAO_AUTH_TOKEN
    ?? (typeof window !== "undefined" ? window.localStorage.getItem("mao-auth-token") ?? undefined : undefined);
  const csrf = runtime.__MAO_CSRF_TOKEN__ ?? import.meta.env.VITE_MAO_CSRF_TOKEN
    ?? (typeof window !== "undefined" ? window.localStorage.getItem("mao-csrf-token") ?? undefined : undefined);
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(csrf ? { "x-mao-csrf": csrf } : {}),
  };
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { Accept: "application/json", ...authHeaders(), ...(options.headers ?? {}) },
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const message = localizedApiMessage(documentLocale(), payload, response.headers.get(apiMessageHeader))
      ?? (typeof detail.message === "string" ? detail.message
        : typeof detail.error === "string" ? detail.error : tr(documentLocale(), "本地服务请求失败"));
    throw new ApiError(message, response.status, payload);
  }
  return payload as T;
}

export const getBootstrap = (scope?: WebScope, signal?: AbortSignal) => api<Bootstrap>(`/api/web/bootstrap?assetLimit=${PAGE_SIZE}${scopeQuery(scope)}`, { signal });
export const updateProjectSource = (projectId: string, payload: {
  name?: string;
  requirements?: string | null;
  sources?: Array<{ id: string; repo_url?: string | null; file_ref?: string | null; metadata?: Record<string, unknown> }>;
}) => api<{ id: string; name: string; metadata?: Record<string, unknown>; sources: ProjectSourceDetails["sources"] }>(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
export const getMentions = (query = "", scope?: WebScope, signal?: AbortSignal) => {
  const params = new URLSearchParams({ q: query });
  if (scope?.business_system_id) {
    params.set("scope", "workarea");
    params.set("workarea", scope.business_system_id);
    params.set("business_system_id", scope.business_system_id);
  }
  if (scope?.project_id) params.set("project_id", scope.project_id);
  return api<MentionNode[]>(`/api/web/mentions?${params.toString()}`, { signal });
};
export const getGraph = (scope: "factory" | "workarea", workarea?: string, signal?: AbortSignal) =>
  api<Graph>(`/api/web/graph?scope=${scope}${workarea ? `&workarea=${encodeURIComponent(workarea)}` : ""}`, { signal });
export const getFactoryContinuations = (systemId: string, signal?: AbortSignal) =>
  api<{ factory_join: FactoryJoin; items: FactoryContinuation[] }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/continuations`, { signal });
export const updateBusinessSystemControl = (systemId: string, patch: { status?: "active" | "disabled" | "archived"; hidden?: boolean; factory_join?: FactoryJoin }) =>
  api<{ id: string; status: string; hidden?: boolean; disabled?: boolean }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
export const getRecycledWorkareas = (signal?: AbortSignal) =>
  api<{ items: RecycledWorkarea[]; serverTime: string }>("/api/v1/recycle-bin", { signal });
export const recycleWorkarea = (systemId: string, confirmation: string, scope: WorkareaDeletionScope) =>
  api<{ stoppedRuns: number; warning?: "RECYCLE_STOP_PENDING" }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmation, scope }),
  });
export const restoreRecycledWorkarea = (systemId: string) =>
  api<unknown>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/restore`, { method: "POST" });
export const getTalk = (signal?: AbortSignal) => api<TalkMessage[]>("/api/web/talk?limit=80", { signal });

export function getForemanTimeline(inboxIds: string[], after: number, signal: AbortSignal) {
  const query = new URLSearchParams({ after: String(after), limit: "1000" });
  for (const id of inboxIds) query.append("inboxId", id);
  return api<{ items: EventRecord[]; cursor: number; hasMore: boolean }>(`/api/web/foreman/timeline?${query}`, { signal });
}
export const PAGE_SIZE = 50;
export type CursorDirection = "older" | "newer";
export const getAssetsPage = (options: {
  recordType?: "all" | "artifact" | "material";
  cursor?: string;
  direction?: CursorDirection;
  signal?: AbortSignal;
  scope?: WebScope;
} = {}) => {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (options.recordType && options.recordType !== "all") params.set("record_type", options.recordType);
  if (options.cursor) {
    params.set("cursor", options.cursor);
    params.set("direction", options.direction ?? "older");
  }
  return api<AssetPageData>(`/api/web/assets/page?${params.toString()}${scopeQuery(options.scope)}`, { signal: options.signal });
};
export const LOG_PAGE_SIZE = 100;
export async function getAssetContent(id: string, scope?: WebScope, signal?: AbortSignal): Promise<AssetContent> {
  const query = scopeQuery(scope).replace(/^&/, "?");
  const result = await api<AssetContent>(`/api/web/assets/${encodeURIComponent(id)}/content${query}`, { signal, cache: "no-store" });
  if (result?.id !== id || !result.content || typeof result.content !== "object" || Array.isArray(result.content)) {
    throw new Error("Invalid asset content");
  }
  return result;
}

export const getLogs = (scope?: WebScope, since?: number, signal?: AbortSignal) =>
  api<EventRecord[]>(`/api/web/logs?limit=${LOG_PAGE_SIZE}${since === undefined ? "" : `&since=${since}`}${scopeQuery(scope)}`, { signal });
export const getLogsPage = (options: {
  cursor?: string;
  direction?: CursorDirection;
  category?: WebLogCategory;
  signal?: AbortSignal;
  scope?: WebScope;
} = {}) => {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), category: options.category ?? "all" });
  if (options.cursor) {
    params.set("cursor", options.cursor);
    params.set("direction", options.direction ?? "older");
  }
  return api<LogPageData>(`/api/web/logs/page?${params.toString()}${scopeQuery(options.scope)}`, { signal: options.signal });
};
export const getHarnesses = () => api<HarnessRecord[]>("/api/web/harnesses");
export const discoverHarnessModels = (payload: { interface_type: "openai" | "anthropic" | "gemini"; base_url: string; api_key?: string; api_key_profile_id?: string }) =>
  api<ModelCatalog>("/api/web/harnesses/discover-models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const configureHarness = (config: Record<string, unknown>) => api<{ profile: HarnessProfile; foreman: Bootstrap["foreman"] }>("/api/web/harnesses/configure", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(config),
});
export const setHarnessCredential = (payload: { role: "foreman" | "operator"; runtime: string; value: string; model?: string; base_url?: string }) =>
  api<{ ok: boolean; profile: HarnessProfile }>("/api/v1/harnesses/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export const promptHarnessCredential = (payload: { role: "foreman" | "operator"; runtime: string; model?: string; base_url?: string; purpose?: string }) =>
  api<{ id: string; status: string; card: HumanActionCard }>("/api/v1/harnesses/credential-prompts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
export type LocalHarnessStatus = {
  runtime: string;
  state: "ready" | "missing" | "missing_adapter" | "blocked";
  source?: "host" | "managed" | "mixed";
  message?: string;
};
export const getLocalHarnesses = (signal?: AbortSignal) =>
  api<{ harnesses: LocalHarnessStatus[] }>("/api/web/harnesses/local-status", { signal, cache: "no-store" });
export const upgradeHarness = (runtime: string) =>
  api<{ ok: true; runtime: string; image: string; versions: Record<string, string>; updated: number }>("/api/web/harnesses/upgrade", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runtime }),
  });
export const installHarnessAdapter = (runtime: string) =>
  api<{ ok: boolean; status?: LocalHarnessStatus; builtIn?: boolean; message?: string; receipt?: { runtime: string; package: string; version: string } }>(`/api/v1/harnesses/${encodeURIComponent(runtime)}/install-adapter`, {
    method: "POST",
  });
export const resetForemanSessions = () =>
  api<{ ok: boolean; cleared: number; resetAt: string }>("/api/v1/foreman/sessions/reset", { method: "POST" });
export const setForemanPlanMode = (enabled: boolean) =>
  api<{ enabled: boolean }>("/api/v1/foreman/plan-mode", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
  });
export const getForemanPlan = (id: string) =>
  api<{ plan: ForemanPlan | null }>(`/api/v1/foreman/inbox/${encodeURIComponent(id)}/plan`);
export const executeForemanPlan = (id: string, version: number) =>
  api<{ plan: ForemanPlan; enabled: boolean; message?: TalkMessage; foremanTurn?: ForemanTurn }>(`/api/v1/foreman/inbox/${encodeURIComponent(id)}/plan/execute`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version }),
  });

export const updateOperatorBinding = (systemId: string, unitId: string, harness: string, model?: string, profileId?: string | null) =>
  api<{ binding: OperatorBindingView }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/units/${encodeURIComponent(unitId)}/binding`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ harness_runtime: harness, model: model ?? null, profile_id: profileId }),
  });
export const verifyHarness = (profile_id: string) => api<{ profile: HarnessProfile }>("/api/web/harnesses/verify", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ profile_id }),
});
export const getSecrets = () => api<SecretRecord[]>("/api/web/secrets?limit=100");
export const ensureRuntime = () => api<{ dependency: { state: string; message?: string } }>("/api/v1/runtime/ensure-ready", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
});
export function sendTalk(text: string, scope?: WebScope, references?: ContextReference[], appendToInboxId?: string, files: readonly File[] = [], sessionId?: string) {
  const message = JSON.stringify({ text, ...scope, foreman_session_id: sessionId, ...(references?.length ? { references } : {}), ...(appendToInboxId ? { append_to_inbox_id: appendToInboxId } : {}) });
  const form = files.length ? new FormData() : undefined;
  if (form) {
    form.set("message", message);
    for (const file of files) form.append("files", file, file.name);
  }
  return api<{ state: string; message: TalkMessage; foremanTurn: ForemanTurn }>("/api/web/talk", {
    method: "POST",
    ...(form ? { body: form } : { headers: { "Content-Type": "application/json" }, body: message }),
  });
}
export const sendArtifactFeedback = (text: string, artifactRef: string, scope?: WebScope) => api<{ state: string; message: TalkMessage; foremanTurn: ForemanTurn }>("/api/web/talk", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text, feedback: text, artifact_refs: [artifactRef], ...scope }),
});
export const cancelForemanTurn = (id: string) =>
  api<{ foremanTurn: ForemanTurn }>(`/api/v1/foreman/inbox/${encodeURIComponent(id)}/cancel`, { method: "POST" });

export const pauseForemanTurn = (id: string) =>
  api<{ foremanTurn: ForemanTurn }>(`/api/v1/foreman/inbox/${encodeURIComponent(id)}/pause`, { method: "POST" });

export const resumeForemanTurn = (id: string) =>
  api<{ foremanTurn: ForemanTurn }>(`/api/v1/foreman/inbox/${encodeURIComponent(id)}/resume`, { method: "POST" });

export const continueForemanSession = (id: string) =>
  api<{ foremanTurn: ForemanTurn; message: TalkMessage }>(
    `/api/web/foreman/inbox/${encodeURIComponent(id)}/continue`, { method: "POST" });

export const getForemanHistory = (cursor?: string, signal?: AbortSignal, sessionId?: string) =>
  api<{ items: ForemanHistoryItem[]; nextCursor: string | null }>(
    `${sessionId ? "/api/v1/foreman/sessions/" + encodeURIComponent(sessionId) : "/api/web/foreman/history"}?limit=30${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { signal });
export const retryCancelledForemanSession = (id: string) =>
  api<{ foremanTurn: ForemanTurn; message: TalkMessage; duplicate: boolean }>(
    `/api/web/foreman/cancelled/${encodeURIComponent(id)}/retry`, { method: "POST" });

export const listHumanActionCards = (scope?: WebScope, signal?: AbortSignal) =>
  api<HumanActionCard[] | { items: HumanActionCard[] }>(`/api/v1/human-actions?limit=100${scopeQuery(scope)}`, { signal })
    .then((result) => Array.isArray(result) ? result : result.items);
export const getHumanActionEvidence = (id: string) => api<HumanActionEvidence>(`/api/v1/human-actions/${encodeURIComponent(id)}/evidence`);
export const getHarnessCredentialOptions = (id: string, signal?: AbortSignal) =>
  api<{ items: HarnessCredentialOption[]; delegation_unavailable?: boolean }>(`/api/v1/human-actions/${encodeURIComponent(id)}/credential-options`, { signal, cache: "no-store" });

export const claimHumanActionCard = (id: string, by = "human") =>
  api<HumanActionCard>(`/api/v1/human-actions/${encodeURIComponent(id)}/claim`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by }),
  });

export const answerHumanActionCard = (id: string, claimToken: string, answer: Record<string, unknown>, by = "human") =>
  api<HumanActionCard>(`/api/v1/human-actions/${encodeURIComponent(id)}/answer`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ claim_token: claimToken, answer, by }),
  });

export function answerProjectUpload(id: string, claimToken: string, entries: ProjectUploadFile[]) {
  if (!entries.length) throw new Error(tr(documentLocale(), "请选择项目文件或文件夹。"));
  const body = new FormData();
  body.set("claim_token", claimToken);
  for (const { file, path } of entries) {
    body.append("files", file, file.name);
    body.append("paths", path);
  }
  return api<HumanActionCard>(`/api/v1/human-actions/${encodeURIComponent(id)}/answer`, { method: "POST", body });
}

export const cancelHumanActionCard = (id: string, by = "human") =>
  api<HumanActionCard>(`/api/v1/human-actions/${encodeURIComponent(id)}/cancel`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ by }),
  });

export const getConstitutionSource = (signal?: AbortSignal) =>
  api<ConstitutionView>("/api/v1/constitution", { signal });

export const saveConstitutionSource = (source: string) =>
  api<{ id: string; status: string; card: HumanActionCard; validation: ConstitutionValidationResult }>("/api/v1/constitution", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source }),
  });

export const proposeConstitutionSource = (source: string, summary?: string) =>
  api<{ id: string; status: string; card: HumanActionCard; validation: ConstitutionValidationResult }>("/api/v1/constitution/proposals", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source, summary }),
  });

export const saveConstitutionDraft = (payload: { change_request: string } | {
  natural_text: string;
  variables?: Array<{ name: string; label?: string; type?: string; value?: unknown; editable?: boolean }>;
  references?: ContextReference[];
}) => api<{ draft: ConstitutionDraft; validation?: ConstitutionValidationResult; updatedAt?: string; message?: TalkMessage; foremanTurn?: ForemanTurn }>("/api/v1/constitution/drafts", {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
});

export function sendConstitutionToForeman(change: string, currentText: string) {
  // Local sessions can discuss the text without gaining authority to submit a proposal.
  if (!authHeaders().Authorization) {
    return sendTalk(change, undefined, [{ kind: "constitution", id: "constitution:boundary", label: tr(documentLocale(), "宪法修改方案"), summary: currentText }]);
  }
  return saveConstitutionDraft({ change_request: change });
}

export const evaluateMrl = (payload: { mode: "eval" | "template" | "rules"; source: string; env?: Record<string, unknown>; types?: Record<string, string>; budget?: number }) =>
  api<MrlEvaluationResult>("/api/v1/mrl/evaluate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });

export const getPlatformSettings = (signal?: AbortSignal) =>
  api<PlatformSettings>("/api/v1/platform/settings", { signal });

export const getScheduledTasks = (signal?: AbortSignal, patrolLimit = 3) =>
  api<{ items: ScheduledTask[] }>(`/api/web/settings/scheduled-tasks?patrolLimit=${patrolLimit}`, { signal });

export const cancelScheduledPatrol = (id: string) =>
  api<{ status: "cancelled" }>("/api/web/settings/scheduled-tasks/foreman-patrol/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });

export const updatePlatformSettings = (patch: Record<string, unknown>) =>
  api<PlatformSettings>("/api/v1/platform/settings", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
  });

export const getBusinessSystem = (systemId: string, signal?: AbortSignal) =>
  api<BusinessSystemDetail>(`/api/v1/business-systems/${encodeURIComponent(systemId)}`, { signal });

export const getIngressRoutes = (systemId: string, signal?: AbortSignal) =>
  api<IngressRouteRecord[]>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/ingress`, { signal });

export const createIngressRoute = (systemId: string, payload: {
  project_id: string;
  route: string;
  auth_kind: "bearer" | "hmac-sha256";
  secret_ref: string;
  source_kind?: string;
  auth_header?: string;
  body_limit?: number;
  rate_limit?: number;
  replay_window_seconds?: number;
  enabled?: boolean;
}) => api<IngressRouteRecord>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/ingress`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
});

export const updateIngressRoute = (routeId: string, patch: { enabled?: boolean; secret_ref?: string; rate_limit?: number; body_limit?: number }) =>
  api<IngressRouteRecord>(`/api/v1/ingress/routes/${encodeURIComponent(routeId)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
  });

export const getIngressRequests = (systemId: string, signal?: AbortSignal) =>
  api<IngressRequestRecord[]>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/ingress/requests?limit=50`, { signal });

export const retryIngressRequest = (requestId: string) =>
  api<IngressRequestRecord>(`/api/v1/ingress/${encodeURIComponent(requestId)}/retry`, { method: "POST" });

export const cancelIngressRequest = (requestId: string) =>
  api<IngressRequestRecord>(`/api/v1/ingress/${encodeURIComponent(requestId)}/cancel`, { method: "POST" });

export const getDeliveryWebhooks = (systemId: string, signal?: AbortSignal) =>
  api<DeliveryWebhookRecord[]>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/delivery-webhooks`, { signal });

export const createDeliveryWebhook = (systemId: string, payload: {
  project_id?: string;
  target_url: string;
  event_types: string[];
  secret_ref: string;
  auth_kind?: "hmac-sha256" | "bearer";
  enabled?: boolean;
  max_attempts?: number;
  backoff_seconds?: number;
  timeout_seconds?: number;
}) => api<DeliveryWebhookRecord>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/delivery-webhooks`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
});

export const updateDeliveryWebhook = (id: string, patch: { enabled?: boolean; target_url?: string; event_types?: string[] }) =>
  api<DeliveryWebhookRecord>(`/api/v1/delivery-webhooks/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
  });

export const deleteDeliveryWebhook = (id: string) =>
  api<{ deleted: boolean; id: string }>(`/api/v1/delivery-webhooks/${encodeURIComponent(id)}`, { method: "DELETE" });

export const getBusinessDeliveries = (systemId: string, signal?: AbortSignal) =>
  api<DeliverySummaryRecord[]>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/deliveries`, { signal });

export const retryDelivery = (id: string) =>
  api<DeliverySummaryRecord>(`/api/v1/deliveries/${encodeURIComponent(id)}/retry`, { method: "POST" });

export const cancelDelivery = (id: string) =>
  api<DeliverySummaryRecord>(`/api/v1/deliveries/${encodeURIComponent(id)}/cancel`, { method: "POST" });

export async function getBusinessRuns(systemId: string, signal?: AbortSignal): Promise<BusinessRunSummary[]> {
  const result = await api<BusinessRunSummary[] | { items: BusinessRunSummary[] }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/runs`, { signal });
  return Array.isArray(result) ? result : result.items;
}
export async function getRecentBusinessRuns(systemId: string, pinned?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ limit: "8" });
  if (pinned) query.set("pinned", pinned);
  const result = await api<BusinessRunSummary[] | { items: BusinessRunSummary[]; total?: number; pinned?: BusinessRunSummary }>(
    `/api/v1/business-systems/${encodeURIComponent(systemId)}/runs?${query}`, { signal });
  const page = Array.isArray(result) ? { items: result } : result;
  return { items: page.items, total: page.total ?? page.items.length, pinned: page.pinned };
}
export const getRunInputCandidates = (systemId: string, signal?: AbortSignal) =>
  api<{ items: RunInputCandidate[]; raw_inputs: AssetRecord[] }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/run-input-candidates`, { signal });
export const getBusinessRun = (runId: string, signal?: AbortSignal) =>
  api<BusinessRun>(`/api/v1/runs/${encodeURIComponent(runId)}`, { signal });
export const getBusinessRunDiagnosis = (systemId: string, runId: string, signal?: AbortSignal) =>
  api<BusinessRunDiagnosis>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/runs/${encodeURIComponent(runId)}/diagnosis`, { signal });
export const cancelBusinessRunFaultRecheck = (systemId: string, runId: string, target: { unitRunId: string; attempt: number; waitId: string }) =>
  api<{ status: "cancelled"; wait: BusinessRunFaultRecheck }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/runs/${encodeURIComponent(runId)}/fault-wait/cancel`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
  });
export const getRunWorkLog = (systemId: string, runId: string, signal: AbortSignal, cursor?: { direction: "before" | "after"; seq: number }) =>
  api<RunWorkLogPage>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/runs/${encodeURIComponent(runId)}/work-log${cursor ? `?${cursor.direction}=${cursor.seq}` : ""}`, { signal });

async function downloadFile(path: string, name: string, fallback: string, showServerError = false): Promise<void> {
  const target = new URL(path, window.location.origin);
  if (target.origin !== window.location.origin) throw new Error(tr(documentLocale(), "文件下载地址无效"));
  const response = await fetch(target, { headers: authHeaders(), redirect: "error" });
  if (!response.ok) {
    const payload = showServerError ? await response.json().catch(() => null) : null;
    const message = localizedApiMessage(documentLocale(), payload, response.headers.get(apiMessageHeader))
      ?? (typeof payload?.message === "string" ? payload.message : fallback);
    throw new ApiError(message, response.status, payload);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plainName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  const serverName = encodedName ? decodeURIComponent(encodedName) : plainName;
  const blob = await response.blob();
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const downloadName = await completeDownloadName(name, serverName, contentType, blob);
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = downloadName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

async function downloadArchive(path: string, init: RequestInit = {}): Promise<BusinessBundleExportSummary | undefined> {
  const { download, summary } = await api<{ download: string; summary?: BusinessBundleExportSummary }>(path, { ...init, redirect: "error" });
  const target = new URL(download, window.location.origin);
  if (target.origin !== window.location.origin || !target.pathname.startsWith("/api/archive-downloads/")) throw new Error(tr(documentLocale(), "归档下载地址无效"));
  const link = document.createElement("a");
  link.href = target.href;
  link.download = "";
  link.rel = "noreferrer";
  document.body.append(link);
  link.click();
  link.remove();
  return summary;
}

type ArchiveUploadTicket = { id: string; token: string };
type ArchiveUpload = ArchiveUploadTicket & { offset: number; chunkSize: number };
type ArchiveType = "zip" | "tar";
const archiveUploads = "/api/v1/business-bundles/uploads";

const archiveFileType = (file: File): ArchiveType =>
  file.name.toLowerCase().endsWith(".zip") || file.type === "application/zip" ? "zip" : "tar";
const archiveUploadKey = (type: ArchiveType, sha256: string) => "mao-archive-" + type + "-sha256-" + sha256;
// A File is an immutable snapshot. Reuse its digest across credential cards only.
const pendingArchiveKeys = new WeakMap<File, string>();

function readArchiveUpload(key: string): ArchiveUploadTicket | undefined {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? "null") as Partial<ArchiveUploadTicket> | null;
    if (typeof saved?.id === "string" && typeof saved.token === "string") return { id: saved.id, token: saved.token };
  } catch {
    // An unavailable or invalid local cache must not prevent uploading a file.
  }
}

function clearArchiveUpload(key: string, installationId: string) {
  try {
    if (readArchiveUpload(key)?.id === installationId) window.localStorage.removeItem(key);
  } catch {
    // The server can reissue the completion result if the cache is still present.
  }
}

async function uploadArchive<T extends PendingArchiveCredentials | ImportedZip | ImportedTar>(
  file: File, type: ArchiveType, progress?: (offset: number, size: number) => void,
): Promise<T> {
  const sha256 = await archiveSha256(file);
  const key = archiveUploadKey(type, sha256);
  const saved = readArchiveUpload(key);
  let upload: ArchiveUpload | undefined;
  if (saved) {
    try {
      const { id, token } = saved;
      upload = { ...await api<ArchiveUpload>(archiveUploads + "/" + encodeURIComponent(id), {
        headers: { "x-mao-upload-token": token, "x-mao-upload-sha256": sha256 },
      }), token };
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      clearArchiveUpload(key, saved.id);
    }
  }
  if (!upload) {
    upload = await api<ArchiveUpload>(archiveUploads, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, size: file.size, sha256 }),
    });
    try {
      window.localStorage.setItem(key, JSON.stringify({ id: upload.id, token: upload.token }));
    } catch {
      // Continue this import even when the browser cannot keep a resume ticket.
    }
  }
  const endpoint = archiveUploads + "/" + encodeURIComponent(upload.id);
  const tokenHeader = { "x-mao-upload-token": upload.token, "x-mao-upload-sha256": sha256 };
  let offset = upload.offset;
  progress?.(offset, file.size);
  while (offset < file.size) {
    const chunk = file.slice(offset, offset + upload.chunkSize);
    const checksum = chunk.size === file.size ? sha256 : await archiveSha256(chunk);
    try {
      const result = await api<{ offset: number }>(endpoint, {
        method: "PUT",
        headers: {
          ...tokenHeader,
          "Content-Type": "application/octet-stream",
          "x-mao-upload-offset": String(offset),
          "x-mao-chunk-size": String(chunk.size),
          "x-mao-chunk-sha256": checksum,
        },
        body: chunk,
      });
      offset = result.offset;
      progress?.(offset, file.size);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) throw error;
      const current = await api<{ offset: number }>(endpoint, { headers: tokenHeader }).catch(() => undefined);
      if (!current || current.offset <= offset) throw error;
      offset = current.offset;
      progress?.(offset, file.size);
    }
  }
  try {
    const result = await api<T>(endpoint + "/complete", { method: "POST", headers: tokenHeader });
    if ("pendingCredentials" in result) pendingArchiveKeys.set(file, key);
    else clearArchiveUpload(key, upload.id);
    return result;
  } catch (error) {
    if (error instanceof ApiError && [400, 404, 410].includes(error.status)) clearArchiveUpload(key, upload.id);
    throw error;
  }
}

const DOWNLOAD_EXTENSION_BY_MEDIA_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "text/html": "html",
  "application/xhtml+xml": "html",
  "application/json": "json",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "audio/mpeg": "mp3",
};

function hasFileExtension(name: string): boolean {
  return /\.[a-z0-9]{1,12}$/i.test(name);
}

async function sniffDownloadExtension(blob: Blob): Promise<string | undefined> {
  const bytes = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") return "pdf";
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "").trimStart();
  if (/^<!doctype\s+html(?:\s|>)/i.test(text) || /^<html(?:\s|>)/i.test(text)) return "html";
  return undefined;
}

async function completeDownloadName(name: string, serverName: string | undefined, contentType: string | undefined, blob: Blob): Promise<string> {
  const candidate = hasFileExtension(name) ? name : serverName || name || tr(documentLocale(), "下载文件");
  if (hasFileExtension(candidate)) return candidate;
  const extension = (contentType && DOWNLOAD_EXTENSION_BY_MEDIA_TYPE[contentType]) ?? await sniffDownloadExtension(blob);
  return extension ? `${candidate}.${extension}` : candidate;
}

export const downloadAssetFile = (path: string, name: string) => downloadFile(path, name, tr(documentLocale(), "无法下载资产文件"));
export const fetchAssetFile = async (path: string): Promise<Blob> => {
  const target = new URL(path, window.location.origin);
  if (target.origin !== window.location.origin) throw new Error(tr(documentLocale(), "文件预览地址无效"));
  const response = await fetch(target, { headers: authHeaders(), redirect: "error" });
  if (!response.ok) throw new ApiError(tr(documentLocale(), "无法读取资产文件"), response.status, null);
  return response.blob();
};
export const downloadBusinessPackage = (systemId: string) =>
  downloadArchive(`/api/v1/business-systems/${encodeURIComponent(systemId)}/package`);
export const downloadBusinessBundle = (targets: BusinessBundleTarget[]) =>
  downloadArchive("/api/v1/business-bundles/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ targets }),
  });
type ImportedTar = { system: { id: string; name: string }; acceptance: "needs_acceptance" };
type ImportedZip = Omit<BusinessBundleInstallation, "members" | "state"> & {
  state?: BusinessBundleInstallation["state"];
  members?: BusinessBundleInstallation["members"];
  systems?: Array<{ id: string; name: string; sourceId?: string; kind?: string }>;
};

function normalizeBundleImport(result: PendingArchiveCredentials | ImportedZip): PendingArchiveCredentials | BusinessBundleInstallation {
  if ("pendingCredentials" in result) return result;
  return {
    installationId: result.installationId,
    state: result.state ?? "needs_acceptance",
    members: result.members ?? (result.systems ?? []).map((system) => ({ id: system.id, name: system.name, sourceId: system.sourceId, sourceKind: system.kind, state: "needs_acceptance" })),
    rollbackAvailable: result.rollbackAvailable ?? true,
    message: result.message,
  };
}

export const importBusinessArchive = (file: File, progress?: (offset: number, size: number) => void) =>
  archiveFileType(file) === "zip"
    ? uploadArchive<PendingArchiveCredentials | ImportedZip>(file, "zip", progress).then(normalizeBundleImport)
    : uploadArchive<PendingArchiveCredentials | ImportedTar>(file, "tar", progress);
export const submitArchiveCredential = async (file: File, installationId: string, id: string, value: string) => {
  const key = pendingArchiveKeys.get(file) ?? archiveUploadKey(archiveFileType(file), await archiveSha256(file));
  try {
    const result = await api<PendingArchiveCredentials | ImportedTar | ImportedZip>(`/api/v1/business-bundles/${encodeURIComponent(installationId)}/credentials`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, value }),
    });
    if (!("pendingCredentials" in result)) clearArchiveUpload(key, installationId);
    return "system" in result ? result : normalizeBundleImport(result);
  } catch (error) {
    if (error instanceof ApiError && error.status === 410) clearArchiveUpload(key, installationId);
    throw error;
  }
};
export const getBusinessBundleInstallation = (installationId: string, signal?: AbortSignal) =>
  api<BusinessBundleInstallation>(`/api/v1/business-bundles/${encodeURIComponent(installationId)}`, { signal });
export type BundleAcceptanceBindings = {
  run_key?: string;
  members: Record<string, {
    registry_root?: string;
    kernel_inputs?: unknown;
    inputs?: string[];
    parameters?: Record<string, BusinessRunParameterValue>;
  }>;
};
/** Checking an existing attempt must not parse edits made after it started. */
export function acceptanceSnapshot<T extends object>(start: boolean, previous: (T & { run_key?: string }) | undefined,
  readForm: () => T): T & { run_key?: string } {
  if (!start && previous) return previous;
  const bindings = readForm();
  return start ? { ...bindings, run_key: crypto.randomUUID() } : bindings;
}
export const acceptBusinessBundle = (installationId: string, bindings: BundleAcceptanceBindings) =>
  api<BusinessBundleInstallation>(`/api/v1/business-bundles/${encodeURIComponent(installationId)}/accept`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(bindings),
});
export const rollbackBusinessBundle = (installationId: string) =>
  api<BusinessBundleInstallation>(`/api/v1/business-bundles/${encodeURIComponent(installationId)}/rollback`, { method: "POST" });
export const acceptBusinessPackage = (systemId: string, bindings: {
  registry_root?: string;
  kernel_inputs?: unknown;
  inputs?: string[];
  parameters?: Record<string, BusinessRunParameterValue>;
  run_key?: string;
}) =>
  api<{ state: "accepted"; admitted: number; acceptanceRunId?: string }
    | { state: "needs_acceptance"; runStatus: "not_started" | "queued" | "running" | "completed" | "failed" | "cancelled"; runId?: string }>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/accept`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(bindings),
  });

export const createBusinessRun = (systemId: string, options: {
  mode: BusinessRunMode;
  continuation?: { sourceRunId: string };
  rawInputs?: string[];
  upstreamInputs?: string[];
  parameters?: Record<string, BusinessRunParameterValue>;
}) =>
  api<BusinessRun>(`/api/v1/business-systems/${encodeURIComponent(systemId)}/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      trigger: "web",
      mode: options.mode,
      continuation: options.continuation,
      parameters: options.parameters,
      raw_inputs: options.rawInputs,
      upstream_inputs: options.upstreamInputs,
    }),
  });

export const dispatchBusinessRun = (runId: string) =>
  api<{ state: string; run_id: string }>(`/api/v1/runs/${encodeURIComponent(runId)}/dispatch`, { method: "POST" });

export const cancelBusinessRun = (runId: string) =>
  api<BusinessRun>(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });

export const pauseBusinessRun = (runId: string) =>
  api<BusinessRun>(`/api/v1/runs/${encodeURIComponent(runId)}/pause`, { method: "POST" });

export const resumeBusinessRun = (runId: string) =>
  api<BusinessRun>(`/api/v1/runs/${encodeURIComponent(runId)}/resume`, { method: "POST" });

export const retryBusinessRun = (runId: string) =>
  api<BusinessRun>(`/api/v1/runs/${encodeURIComponent(runId)}/retry`, { method: "POST" });

export const requestProjectSecret = (payload: { project_id: string; name: string; purpose?: string; scope?: string }) =>
  api<{ request_id: string; state: string }>("/api/v1/secrets/requests", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

export const putProjectSecret = (request_id: string, value: string, replace = false) => api<{ request_id: string; state: string; restarted_units?: number }>(`/api/v1/secrets/requests/${encodeURIComponent(request_id)}/value`, {
  method: replace ? "PUT" : "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ value }),
});

export const markProjectResourceReady = (request_id: string) => api<{ request_id: string; state: string }>(`/api/v1/secrets/requests/${encodeURIComponent(request_id)}/ready`, {
  method: "POST",
});

// A scoped stream still owns the canvas and log updates. For the drawer,
// replay only conversation changes from the factory cursor, exactly once.
const conversationEvents = new Set([
  "talk.message.created", "talk.foreman.replied", "foreman.reply.delta",
  "foreman.message.queued", "foreman.message.claim", "foreman.message.claimed",
  "foreman.message.paused", "foreman.message.resumed", "foreman.message.requeued",
  "foreman.message.done", "foreman.message.completed", "foreman.message.failed", "foreman.message.cancelled",
  "foreman.runtime.blocked", "foreman.session.failed", "foreman.plan.updated", "foreman.plan-mode.updated",
  "human-action.created", "human-action.updated", "human-action.resolved",
  "operator.fault.external_wait", "operator.fault.external_wait_cancelled", "operator.fault.external_woke",
  "operator.signal.recovered", "operator.permission.responded", "business.resource.bound", "business.resource.revoked",
]);

export function subscribeToWorkspaceEvents(
  scope: WebScope | undefined, cursor: number, foremanCursor: { current: number | null },
  onEvent: (event: StreamEvent) => void, onActivity: (event: StreamEvent) => void,
  onError: (detail?: { fatal?: boolean; status?: number }) => void, onOpen: () => void,
): () => void {
  const resume = foremanCursor.current ?? cursor;
  // When returning from a busy unit, an older conversation cursor must
  // never cause the full factory log to be downloaded again.
  const separate = Boolean(scope) || resume !== cursor;
  const close = subscribeToEvents(event => {
    onActivity(event);
    if (separate && conversationEvents.has(String(event.data?.type ?? event.type))) return;
    if (!separate && event.id) foremanCursor.current = Number(event.id);
    onEvent(event);
  }, onError, String(cursor), scope, onOpen);
  if (!separate) return close;
  const closeConversation = subscribeToEvents(event => {
    if (event.id) foremanCursor.current = Number(event.id);
    onEvent(event);
  }, onError, String(resume), undefined, undefined, conversationEvents);
  return () => {
    close();
    closeConversation();
  };
}

export function subscribeToEvents(
  onEvent: (event: StreamEvent) => void,
  onError?: (detail?: { fatal?: boolean; status?: number }) => void,
  cursor?: string,
  scope?: WebScope,
  onOpen?: () => void,
  eventTypes?: ReadonlySet<string>,
): () => void {
  const controller = new AbortController();
  let closed = false;
  let nextCursor = cursor;
  let retryTimer: number | undefined;
  let retryDelayMs = 1_000;
  const scheduleRetry = () => {
    if (closed) return;
    retryTimer = window.setTimeout(connect, retryDelayMs);
    retryDelayMs = Math.min(retryDelayMs * 2, 30_000);
  };
  const parse = (frame: string) => {
    let id = "";
    let event = "message";
    const data: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) return;
    try {
      const payload = JSON.parse(data.join("\n")) as Record<string, unknown>;
      if (id && nextCursor && /^\d+$/.test(id) && /^\d+$/.test(nextCursor) && Number(id) <= Number(nextCursor)) return;
      if (id) nextCursor = id;
      retryDelayMs = 1_000;
      onEvent({ id: id || undefined, type: event, data: payload, at: typeof payload.at === "string" ? payload.at : undefined });
    } catch { onError?.(); }
  };
  const connect = () => {
    if (closed) return;
    const filter = eventTypes?.size ? `&event_types=${encodeURIComponent([...eventTypes].join(","))}` : "";
    const query = `?cursor=${encodeURIComponent(nextCursor ?? "0")}${scopeQuery(scope)}${filter}`;
    void fetch(`/api/v1/events${query}`, { headers: { ...authHeaders(), Accept: "text/event-stream" }, signal: controller.signal }).then(async (response) => {
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        const clientError = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429;
        if (clientError) {
          onError?.({ fatal: true, status: response.status });
          return;
        }
        throw new Error(`event stream failed: ${response.status}`);
      }
      if (closed || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
        await response.body.cancel();
        if (closed) return;
        throw new Error("invalid event stream content type");
      }
      const reader = response.body.getReader();
      const openedAt = performance.now();
      const decoder = new TextDecoder();
      let pending = "";
      try {
        onOpen?.();
        while (!closed) {
          const chunk = await reader.read();
          if (chunk.done) break;
          pending += decoder.decode(chunk.value, { stream: true });
          const frames = pending.split(/\r?\n\r?\n/);
          pending = frames.pop() ?? "";
          for (const frame of frames) parse(frame);
        }
        if (!closed) throw new Error("event stream closed");
      } finally {
        if (performance.now() - openedAt >= 10_000) retryDelayMs = 1_000;
        reader.releaseLock();
      }
    }).catch(() => {
      if (!closed) {
        onError?.();
        scheduleRetry();
      }
    });
  };
  connect();
  return () => { closed = true; if (retryTimer !== undefined) window.clearTimeout(retryTimer); controller.abort(); };
}
