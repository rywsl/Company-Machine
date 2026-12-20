export type Page = "dashboard" | "compose" | "assets" | "logs" | "settings" | "browser";
export type Scope = "factory" | "workarea";
export type ThemeMode = "light" | "dark";
export type InspectorTab = "node" | "releases" | "conversions" | "integrations" | "package";
export type BottomDockTab = "runs" | "actions" | "changes";

export interface ContextReference {
  kind: "workarea" | "operator" | "machine" | "run" | "unit_run" | "artifact" | "material" | "release" | "harness" | "constitution" | "setting" | string;
  id: string;
  label: string;
  summary?: string;
  details?: Record<string, unknown>;
  businessSystemId?: string;
  projectId?: string;
}

export interface OperatorBindingView {
  businessSystemId: string;
  harnessRuntime?: string;
  requestedProfileId?: string;
  model?: string;
  effectiveModel?: string;
  profileId?: string;
  reason?: string;
  requiredRuntime?: string;
  configuredRuntimes?: string[];
}

export interface GraphNode {
  id: string;
  type: "workarea" | "operator" | "machine";
  group: string;
  label: string;
  position: { x: number; y: number };
  status?: string;
  metadata?: Record<string, unknown>;
  operatorBinding?: OperatorBindingView;
  production?: { station: ProductionStation; machine?: ProductionMachine; stacked: boolean };
}

type ProductionResource = { name: string; kind: "browser_account" | "secret" | "machine"; machineId?: string };
type ProductionPort = { id: string; label: string; kind?: string; required: boolean };
export type ProductionStation = {
  id: string; operatorId: string; operatorName?: string; operatorStatus?: string;
  machineId: string; purpose: string; ready: boolean; problem?: string; agentOnlyReason?: string;
  design?: { rationale: string; failurePolicy: string; validation: string; changeNote: string };
  inputs: ProductionPort[];
  outputs: (ProductionPort & { phaseKey?: string; acceptance: unknown[] })[];
  resources: ProductionResource[];
  skills: { name: string; version: string }[];
  inactiveSkills?: { name: string; version: string; createdAt: string }[];
};
export type ProductionMachine = {
  id: string; name: string; status: string; kind: "authored" | "browser" | "other";
  usage?: string; version?: string; tools: string[]; resources: ProductionResource[];
};
export type ProductionView = { revisionId: string; stations: ProductionStation[]; machines: ProductionMachine[] };
export type FrozenDesign = {
  name: string; purpose: string; revisionId: string; design?: ProductionStation["design"];
  automation?: { agentOnlyReason?: string };
  inputs: { portId: string; required: boolean }[];
  outputs: { portId: string; required: boolean; requiredFiles?: string[] }[];
};

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: "material" | "condition" | "default" | "aggregate" | string;
  condition?: string | null;
  status?: string;
  metadata?: Record<string, unknown>;
}

export interface Graph {
  scope: Scope;
  id: string;
  title: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  metadata?: Record<string, unknown> & { inputParameters?: BusinessRunParameter[]; productionView?: ProductionView };
}

export interface EventRecord {
  exception?: boolean;
  id: string;
  kind: string;
  seq?: number;
  at?: string;
  run_id?: string;
  job_id?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export type BusinessRunStatus = "queued" | "running" | "paused" | "completed" | "failed" | "cancelled" | string;
export type BusinessRunMode = "debug" | "start";
export type FactoryJoin = "per_source" | "all_success" | "any_success";
export interface FactoryContinuation {
  sourceRunId: string;
  sourceRunIds: string[];
  sourceSystemId: string;
  sourceSystemName: string;
  targetSystemId: string;
  rootRunId: string;
  policy: FactoryJoin;
  status: "pending" | "waiting_join" | "waiting_inputs" | "started" | "failed" | "skipped";
  reason?: string;
  childRunId?: string;
  sourceStatus: string;
}
export type BusinessRunParameterValue = string | number | boolean;
export interface BusinessRunParameter {
  key: string;
  label: string;
  type: "string" | "date" | "integer" | "number" | "boolean";
  required: boolean;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  choices?: BusinessRunParameterValue[];
}
export type UnitRunStatus = "queued" | "running" | "paused" | "waiting_resources" | "completed" | "failed" | "blocked" | string;

export interface UnitRun {
  id: string;
  runId: string;
  unitId: string;
  attempt?: number;
  status: UnitRunStatus;
  sessionId?: string;
  inputs: string[];
  outputs: string[];
  error?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface RunWorkEvent {
  id: string;
  seq: number;
  unitRunId: string;
  at: string;
  phase: "started" | "finished";
  type: "tool" | "script" | "machine" | "message";
  attempt?: number;
  sessionId?: string;
  callId?: string;
  name?: string;
  machineId?: string;
  status: "running" | "completed" | "failed";
  input?: unknown;
  output?: unknown;
  exitCode?: number;
}

export interface RunWorkLogPage {
  items: RunWorkEvent[];
  olderCursor: number | null;
  cursor?: number;
  hasMore?: boolean;
}

export interface BusinessRun {
  id: string;
  recovery?: { phase: "processing" | "verifying" | "waiting" | "needs_input" | "verified" | "unresolved" | "cancelled"; replacementRunId?: string; recheckCancelled?: boolean };
  businessSystemId: string;
  status: BusinessRunStatus;
  trigger: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  units: UnitRun[];
}

export type BusinessRunSummary = Omit<BusinessRun, "units"> & { units?: UnitRun[] };

export interface RunInputCandidate {
  ref: string;
  title: string;
  kind: string;
  record_type: "artifact" | "material";
  created_at: string;
  source_system_id: string;
  source_system_name: string;
  asset: AssetRecord;
}

export interface BusinessRunFaultRecheck {
  waitId?: string;
  status?: "pending" | "woken" | "cancelled";
  cancellable?: boolean;
  responsible: string;
  dependency: string;
  wakeAt: string;
  wakeOnEvidenceChange: boolean;
  registeredAt: string;
  wokenAt?: string;
  cancelledAt?: string;
  wakeReason?: "deadline" | "evidence_changed";
}

export type ScheduledTask = {
  id: string;
  scheduledAt: string;
  cancellable: boolean;
} & (
  | {
    kind: "fault_followup";
    systemId: string;
    systemName: string;
    runId: string;
    unitRunId: string;
    unitName: string;
    attempt: number;
    dependency: string;
    wakeOnEvidenceChange: boolean;
  }
  | { kind: "foreman_patrol" }
);

export interface BusinessRunWaitAction {
  id?: string;
  summary?: string;
  resource?: string;
  detail?: string;
  requestedAction?: string;
  foremanStatus?: string;
  foremanReason?: string;
  externalWait?: BusinessRunFaultRecheck;
  receipt?: { outcome: string; reason?: string; decision?: string; nextStep?: string };
}

export interface BusinessRunWait {
  code?: string;
  unitKind?: string;
  actions: BusinessRunWaitAction[];
}

export interface BusinessRunDiagnosis {
  units: Array<{ id: string; attempt?: number; frozenPrimaryMachineId?: string; currentPrimaryMachineId?: string;
    evidence?: { attempt: number; risks: string[]; truncated: boolean; lastFailure?: { name?: string; output?: unknown; exitCode?: number; seq: number } };
    replacementRunId?: string; rebuiltFrom?: string; frozenDesign?: FrozenDesign; wait?: BusinessRunWait; dispatchHistory?: Array<{ seq?: number; type: string; status?: string; phase?: string;
    attempt?: number | null; requestedRuntime?: string; selectedProfileId?: string | null; effectiveModel?: string; reason?: string; officialSessionId?: string; credentialGrant?: string }> }>;
}

export interface StreamEvent {
  id?: string;
  type: string;
  data?: Record<string, unknown>;
  at?: string;
}

export interface AssetRecord {
  id: string;
  has_content?: boolean;
  business_system_id?: string;
  project_id?: string;
  type: string;
  record_type?: "artifact" | "material" | string;
  ref?: string;
  title?: string;
  description?: string;
  summary?: string;
  purpose?: string;
  status?: string;
  validation_epoch?: string;
  files?: Array<{ ref: string; path?: string; mediaType?: string; digest?: string; download?: string }>;
  inputs?: string[];
  outputs?: string[];
  lineage?: string[];
  sealed: boolean;
  expired: boolean;
  created_at?: string;
  meta?: Record<string, unknown>;
  project_source?: ProjectSourceDetails;
  source?: { run?: string; node?: string } | null;
}

export interface AssetContent {
  id: string;
  content: Record<string, unknown>;
  truncated: boolean;
}

export interface ProjectSourceDetails {
  project_id: string;
  project_name: string;
  requirements?: string;
  metadata: Record<string, unknown>;
  sources: Array<{
    id: string;
    kind: string;
    repoUrl?: string;
    fileRef?: string;
    metadata: Record<string, unknown>;
    createdAt?: string;
  }>;
  created_at?: string;
  updated_at?: string;
}

export interface AssetPageData {
  items: AssetRecord[];
  total: number;
  olderCursor?: string | null;
  newerCursor?: string | null;
}

export interface LogPageData {
  items: EventRecord[];
  olderCursor?: string | null;
  newerCursor?: string | null;
}

export interface HarnessRecord {
  id: string;
  name: string;
  version?: string | number | null;
  kind?: string;
  source?: string;
  roles?: string[];
  available?: boolean;
  host_available?: boolean;
  container_configured?: boolean;
  container_available?: boolean;
  enabled?: boolean;
  execution_scope?: "container" | "local";
  transport?: "acp";
  state?: string;
  cli?: { state: string; executable?: string; path?: string; reason?: string };
  acp?: { state: string; executable?: string; path?: string; adapter?: string; reason?: string };
  effective_transport?: "acp" | "official-cli" | "none";
  capabilities?: Record<string, boolean>;
  configuration?: HarnessProfile | null;
}

export interface DependencyStatus {
  state: string;
  provider?: string;
  version?: string | number | null;
  message?: string;
  id?: string;
  name?: string;
  available?: boolean;
  integrity?: Record<string, boolean>;
  cli?: {
    state: string;
    executable?: string;
    path?: string;
    reason?: string;
  };
  acp?: {
    state: string;
    executable?: string;
    path?: string;
    adapter?: string;
    reason?: string;
  };
  effective_transport?: "acp" | "official-cli" | "none";
}

export interface StorageProviderStatus {
  kind?: string;
  mode?: string;
  available?: boolean;
  code?: string;
  reason?: string;
}

export interface HarnessProfile {
  id: string;
  runtime: string;
  role: "operator" | "foreman" | string;
  interface_type?: "openai" | "anthropic" | "gemini" | string;
  base_url: string;
  model: string;
  thinking_effort?: string;
  context?: number;
  api_key_configured: boolean;
  local_configured?: boolean;
  api_key_preview?: string;
  image?: string;
  network?: string;
  max_turns?: number;
  mode?: string;
  execution_mode?: "trusted_container" | "native_host" | string;
  harness_access?: "standard" | "full_container" | string;
  runtime_state?: string;
  runtime_reason?: string;
  verification?: { state?: string; reason?: string; reasonCode?: string; responseKind?: string; responseText?: string; checked_at?: string | null; checkedAt?: string; request_id?: string };
  updated_at?: string;
}

export interface ModelHarnessCandidate {
  runtime: string;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export interface ModelCatalogEntry {
  id: string;
  displayName: string;
  releasedAt?: string;
  interfaceType: "openai" | "anthropic" | "gemini";
  candidates: ModelHarnessCandidate[];
}

export interface ModelCatalog {
  interfaceType: "openai" | "anthropic" | "gemini";
  source: string;
  fetchedAt: string;
  models: ModelCatalogEntry[];
}

export interface SecretRecord {
  id: string;
  key: string;
  masked_value?: string;
  configured: boolean;
  usage_scope?: string;
  bound_objects?: string[];
  last_used?: string | null;
  expires_at?: string | null;
  expired?: boolean;
  status?: string;
  kind?: string;
  source_tool?: string;
  request?: { id?: string; project_id?: string; project_name?: string; status?: string; purpose?: string; scope?: string } | null;
  agent_generated_checks?: string[];
}

export interface OperatorSignal {
  internal?: boolean;
  id: string;
  runId: string;
  unitRunId: string;
  unitId: string;
  businessSystemId: string;
  projectId?: string;
  kind: string;
  severity: string;
  summary: string;
  detail?: string;
  requiredResource?: string;
  requestedAction?: string;
  refs: string[];
  source: string;
  requiresAction: boolean;
  status: string;
  createdAt: string;
}

export interface HarnessCredentialOption {
  profile_id: string;
  base_url: string;
  model: string;
  delegation?: {
    system_id: string;
    system_name: string;
    unit_id: string;
    unit_name: string;
    profile_id: string;
  };
}

export interface HumanActionCard {
  id: string;
  correlationId?: string;
  kind: "secret_request" | "foreman_unavailable" | "foreman_failed" | "foreman_question" | "capability_resolution" | "constitution_request" | "harness_credential" | "constitution_proposal" | string;
  status: "open" | "claimed" | "answered" | "validated" | "applied" | "cancelled" | "expired" | "rejected" | string;
  businessSystemId?: string;
  projectId?: string;
  sourceRef?: string;
  title: string;
  summary: string;
  detail?: string;
  payload: Record<string, unknown>;
  answerSchema: Record<string, unknown>;
  idempotencyKey: string;
  expiresAt?: string;
  claimExpiresAt?: string;
  claimToken?: string;
  claimedBy?: string;
  answer?: Record<string, unknown>;
  answeredBy?: string;
  createdAt: string;
  updatedAt: string;
  priority?: "normal" | "important" | "blocking";
  presentation?: "inline" | "modal" | "inbox";
  deferredUntil?: string;
  affectedRoutes?: Array<{ label: string; page: string; params?: Record<string, string> }>;
}

export interface HumanActionEvidence {
  card: HumanActionCard;
  actionRequests: Array<{ id: string; correlationId?: string; kind?: string; status?: string; summary?: string; createdAt?: string; updatedAt?: string }>;
  receipts: Array<{ id: string; actionId: string; outcome: string; reason?: string; createdAt: string }>;
  validatorRuns: Array<{ id: string; validatorId: string; requestId: string; cardId?: string; status: string; verificationDigest?: string; reason?: string; createdAt: string; updatedAt: string }>;
  events: Array<{ id: string; seq: number; type: string; createdAt: string; correlationId?: string; cardId?: string; status?: string }>;
}

export interface HarnessRuntimeOverride {
  executable?: string;
  acpExecutable?: string;
  acpArgs?: string[];
  transportPreference?: "acp" | "official-cli";
}

export interface PlatformSettings {
  uiLocale: import("../../shared/locales").Locale;
  promptLocale: import("../../shared/locales").Locale;
  runtime: {
    provider: "local" | "podman" | "kiri";
    podmanExecutable?: string;
    kiriMode?: "auto" | "linux-socket" | "wsl";
    kiriSocket?: string;
    dockerhubMirror?: string;
  };
  sandbox: {
    egressRelayImage?: string;
    egressAllowedHosts: string[];
    defaultOperatorNetwork: "none" | "egress";
    foremanClaimTimeoutSeconds: number;
    foremanUnavailableGraceSeconds: number;
  };
  acp: {
    npmRegistry?: string;
    enableSessionResume: boolean;
    enabled: Record<string, boolean>;
    scope: Record<string, "local" | "container">;
    overrides: Record<string, HarnessRuntimeOverride>;
  };
  autonomy: {
    foremanPatrolEnabled: boolean;
    experienceReviewIntervalHours: number;
    mode: "standard" | "bypass";
    changesets: {
      T0: "auto" | "review" | "human";
      T1: "auto" | "review" | "human";
      T2: "auto" | "review" | "human";
      T3: "auto" | "review" | "human";
    };
  };
  updatedAt?: string;
}

export interface ConstitutionView {
  naturalText?: string;
  available?: boolean;
  status?: string;
  version?: string | number | null;
  epoch?: string | null;
  recent_change?: Record<string, unknown> | null;
  source?: string;
  source_kind?: "governed_registry" | "factory_custom" | "builtin_reference" | string;
  digest?: string;
  limits?: Array<{ name: string; value: number | string }>;
  rules?: number;
  relations?: number;
  updatedAt?: string | null;
  draft?: ConstitutionDraft;
}

export interface ConstitutionDraft {
  id?: string;
  naturalText: string;
  variables: Array<{ name: string; label?: string; type?: string; value?: unknown; editable?: boolean }>;
  references?: ContextReference[];
  compiledMrl?: string;
  compiledDigest?: string;
  diagnostics?: Array<{ code: string; message: string; line?: number; col?: number }>;
  status?: "draft" | "valid" | "pending_review" | "applied" | "rejected" | string;
  sourceRevision?: string;
  foremanReconciledAt?: string;
}

export interface ConstitutionValidationResult {
  ok: boolean;
  digest: string;
  relations: number;
  rules: number;
  limits: Array<{ name: string; value: number | string }>;
  warnings: Array<{ code: string; message: string; line?: number }>;
  diagnostics: Array<{ code: string; message: string; line?: number; col?: number }>;
}

export interface MrlEvaluationResult {
  ok: boolean;
  mode?: "eval" | "template" | "rules";
  value?: unknown;
  type?: string;
  digest?: string;
  relations?: number;
  rules?: number;
  limits?: Array<{ name: string; value: number | string }>;
  warnings?: Array<{ code: string; message: string; line?: number }>;
  diagnostics?: Array<{ code: string; message: string; line?: number; col?: number }>;
  error?: { code: string; message: string };
}

export interface IngressRouteRecord {
  id: string;
  businessSystemId?: string;
  business_system_id?: string;
  projectId?: string;
  project_id?: string;
  route: string;
  sourceKind?: string;
  targetLine?: string;
  inputPort?: string;
  authKind?: "bearer" | "hmac-sha256";
  auth_kind?: "bearer" | "hmac-sha256";
  secret_ref: string;
  authHeader?: string;
  bodyLimit?: number;
  body_limit?: number;
  rateLimit?: number;
  rate_limit?: number;
  replayWindowSeconds?: number;
  replay_window_seconds?: number;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface IngressRequestRecord {
  id: string;
  routeId: string;
  businessSystemId: string;
  projectId: string;
  externalId?: string;
  idempotencyKey?: string;
  status: string;
  materialRef?: string;
  runId?: string;
  contentType?: string;
  bodyDigest?: string;
  bodySize: number;
  error?: string;
  receivedAt: string;
  updatedAt: string;
}

export interface DeliveryWebhookRecord {
  id: string;
  businessSystemId: string;
  projectId?: string;
  targetUrl: string;
  eventTypes: string[];
  secretRef: string;
  authKind: "hmac-sha256" | "bearer";
  enabled: boolean;
  maxAttempts: number;
  backoffSeconds: number;
  timeoutSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeliverySummaryRecord {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  status: "queued" | "delivering" | "delivered" | "failed" | "cancelled" | string;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  responseStatus?: number;
  responseSummary?: string;
  targetUrl?: string;
  projectId?: string;
  runId?: string;
  artifactRefs?: string[];
  materialRefs?: string[];
  fileRefs?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  businessSystemId?: string;
  name: string;
  sources?: Array<{ id?: string; kind: string; repoUrl?: string; fileRef?: string; metadata?: Record<string, unknown> }>;
  createdAt?: string;
}

export interface BusinessSystemDetail {
  id: string;
  name: string;
  description?: string;
  status: string;
  metadata?: Record<string, unknown>;
  projects: ProjectSummary[];
  artifacts?: AssetRecord[];
  materials?: AssetRecord[];
}

export type BusinessBundleTargetKind = "business_system" | "registry_line" | string;

export interface BusinessBundleTarget {
  id: string;
  kind: BusinessBundleTargetKind;
  label?: string;
}

export interface BusinessBundleExportSummary {
  systems: number;
  units: number;
  records: number;
  files: number;
  omitted: number;
}

export interface PendingArchiveCredentials {
  pendingCredentials: true;
  installationId: string;
  code?: "ARCHIVE_CREDENTIAL_KEY_CONFLICT";
  message?: string;
  credentials: Array<{ id: string; name: string; projectName?: string }>;
}

export interface BusinessBundleMember {
  id: string;
  name: string;
  sourceId?: string;
  sourceKind?: BusinessBundleTargetKind;
  state?: string;
  missing?: string[];
  projectIds?: string[];
  unitIds?: string[];
  acceptanceRunId?: string;
  runStatus?: string;
}

export interface BusinessBundleInstallation {
  installationId: string;
  state: "needs_acceptance" | "configuring" | "accepting" | "accepted" | "failed" | "rolled_back" | string;
  members: BusinessBundleMember[];
  rollbackAvailable?: boolean;
  message?: string;
}

export interface HiddenWorkarea {
  id: string;
  name: string;
  description?: string;
  status: string;
  hidden: boolean;
}

export type WorkareaDeletionScope = "unit_only" | "unit_and_projects";

export interface RecycledWorkarea {
  id: string;
  name: string;
  scope: WorkareaDeletionScope;
  deletedAt: string;
  expiresAt: string;
  projectCount: number;
}

export interface Bootstrap {
  version: string;
  a2aAdmin?: boolean;
  businessPackages?: {
    import: boolean;
    export: string[];
    accept: string[];
    exportTargets?: BusinessBundleTarget[];
  };
  eventCursor?: number;
  pendingForemanReplies?: Record<string, string>;
  foremanTurns?: ForemanTurn[];
  foremanPlans?: ForemanPlan[];
  connection: { state: string; message?: string };
  status: {
    at?: string;
    runs?: Record<string, number>;
    alerts?: unknown[];
    jobs?: Record<string, unknown>;
    [key: string]: unknown;
  };
  dashboard?: {
    observedAt?: string;
    running?: number;
    completed?: number;
    workareas?: number;
    exceptions?: number;
    pendingActions?: number;
    routes?: Record<string, { page: string; filter?: string }>;
  };
  graph: { factory: Graph; workarea?: Graph | null };
  hidden_workareas?: HiddenWorkarea[];
  assets: AssetRecord[];
  improvements?: ImprovementRequest[];
  runtime_revisions?: RuntimeRevisionView[];
  runtime_controls?: RuntimeControlView[];
  operator_signals?: OperatorSignal[];
  human_action_cards?: HumanActionCard[];
  assetTotal?: number;
  assetOlderCursor?: string | null;
  logs: EventRecord[];
  talk: TalkMessage[];
  harnesses: HarnessRecord[];
  harness_profiles?: HarnessProfile[];
  dependencies?: {
    harnesses: DependencyStatus[];
    local?: DependencyStatus;
    podman?: DependencyStatus;
    kiri?: DependencyStatus;
    docker?: DependencyStatus;
    storage?: {
      mode?: string;
      state?: StorageProviderStatus;
      blob?: StorageProviderStatus;
      secret?: StorageProviderStatus;
      kms?: StorageProviderStatus;
    };
  };
  foreman: {
    configured?: boolean;
    planMode?: boolean;
    setup_required?: boolean;
    runtime?: string | null;
    model?: string | null;
    mode?: string | null;
    runtime_state?: string;
    runtime_reason?: string;
    runtime_provider?: string;
    profile?: HarnessProfile | null;
  };
  platform_settings?: PlatformSettings;
  languagePreferences?: Pick<PlatformSettings, "uiLocale" | "promptLocale"> & { canManage: boolean };
  trusted_foreman_image?: {
    image: string | null;
    source: "platform_default" | "user_override" | string;
    architectures: string[];
    verifiedAt: string | null;
    version: string | null;
    status: "ready" | "pending_installation" | string;
  };
  secrets: SecretRecord[];
  constitution: ConstitutionView;
}

export interface MentionNode {
  kind: string;
  id: string;
  label: string;
  summary?: string;
  businessSystemId?: string;
  projectId?: string;
  children?: MentionNode[];
  capabilities?: string[];
}

export interface TalkMessage {
  id?: string;
  role?: string;
  body?: string;
  state?: string;
  at?: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
  card?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ForemanPlan {
  inboxId: string;
  executionInboxId?: string;
  version: number;
  body: string;
  entries: Array<{ content: string; status: "pending" | "in_progress" | "completed"; priority: "high" | "medium" | "low" }>;
  status: "draft" | "ready" | "withdrawn" | "executing";
  nativeReview: boolean;
}

export interface ForemanHistoryItem {
  /** Browser-only cursor for refreshing an older selected page. */
  pageCursor?: string;
  foremanTurn: ForemanTurn;
  executionTurn?: ForemanTurn;
  plan?: ForemanPlan;
  message: TalkMessage;
  messages: TalkMessage[];
  retryAvailable: boolean;
  retryReason?: string;
}

export interface ForemanTurn {
  id: string;
  messageId: string;
  status: "queued" | "claimed" | "processing" | "paused" | "done" | "completed" | "failed" | "cancelled" | "blocked" | "waiting_foreman" | "waiting_foreman_runtime";
  cancellable: boolean;
  createdAt?: string;
  queuedAt?: string;
  startedAt?: string;
  lastEventAt?: string;
  completedAt?: string;
  elapsedMs?: number;
  error?: string;
  businessStatus?: string;
  businessReason?: string;
  runtimeBlock?: { count: number; firstAt: string; lastAt: string; executionMode: "native_host" | "trusted_container" };
}

export interface ImprovementRequest {
  id: string;
  businessSystemId: string;
  projectId?: string;
  sourceRunId?: string;
  artifactRefs: string[];
  materialRefs: string[];
  feedback: string;
  decision?: string;
  targetRunId?: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface RuntimeRevisionView {
  id: string;
  businessSystemId: string;
  targetKind: "machine" | "operator" | string;
  targetId: string;
  patchSummary: string;
  status: string;
  createdAt?: string;
  activatedAt?: string;
}

export interface RuntimeControlView {
  id: string;
  businessSystemId: string;
  targetKind: "machine" | "operator" | string;
  targetId: string;
  kind: "patch" | "restart" | string;
  scope: "future" | "queued" | "running" | string;
  reason: string;
  status: string;
  createdAt?: string;
}

export interface LayoutGraph {
  nodes: Record<string, { x: number; y: number }>;
  viewport: { x: number; y: number; zoom: number };
}

export interface LayoutState {
  theme?: ThemeMode;
  showCatBackground?: boolean;
  uiLocale?: import("../../shared/locales").Locale;
  sidebarDock?: "left" | "right";
  sidebarCollapsed?: boolean;
  foremanOpen?: boolean;
  bottomDockOpen?: boolean;
  inspectorOpen?: boolean;
  maoTop?: number;
  graphs?: Record<string, LayoutGraph>;
}
