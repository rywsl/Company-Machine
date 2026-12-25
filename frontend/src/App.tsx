import { byLocale, constitutionText, itemCount, tr } from "./translations";
import { actionMessages } from "./action-messages";
import { documentLocale, useLocale } from "./locale";
import { thinkingLabel, useThinkingOptions } from "./useThinkingOptions";
import { containerNetwork, harnessChanged, harnessDraft, visibleVerification, type HarnessForm } from "./harness-settings";
import { pendingActions } from "../../backend/src/pending-actions";
import { basicConstitutionText } from "../../backend/src/constitution-text";
import { faultReviewEvent, faultReviewLocation, webLogCategories, type WebLogCategory } from "../../backend/src/web-log-category";
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type OnNodesChange,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import {
  ApiError,
  LOG_PAGE_SIZE,
  cancelBusinessRun,
  cancelBusinessRunFaultRecheck,
  cancelForemanTurn,
  configureHarness,
  discoverHarnessModels,
  createBusinessRun,
  dispatchBusinessRun,
  downloadAssetFile,
  executeForemanPlan,
  fetchAssetFile,
  getAssetsPage,
  getBootstrap,
  getBusinessRun,
  getBusinessRunDiagnosis,
  getRecentBusinessRuns,
  getFactoryContinuations,
  getForemanHistory,
  getForemanPlan,
  getGraph,
  getLogs,
  getLogsPage,
  getRunInputCandidates,
  getTalk,
  markProjectResourceReady,
  pauseBusinessRun,
  putProjectSecret,
  recycleWorkarea,
  retryBusinessRun,
  resumeBusinessRun,
  resetForemanSessions,
  sendArtifactFeedback,
  sendConstitutionToForeman,
  sendTalk,
  setForemanPlanMode,
  subscribeToWorkspaceEvents,
  updateBusinessSystemControl,
  updateProjectSource,
  verifyHarness,
  type WebScope,
} from "./api";
import { OperatorBindingForm } from "./OperatorBindingForm";
import { WorkareaConversions } from "./WorkareaConversions";
import { WorkareaGraphReleases, type GraphCanvasEditor } from "./WorkareaGraphReleases";
import { BusinessBundleExport, BusinessPackageExport, BusinessPackagePanel } from "./WorkareaBusinessPackage";
import { describeOperatorHarnessMismatch, operatorHarnessMismatch } from "./operator-harness";
import { orderCatalogModels } from "./model-catalog-order";
import { ForemanCopilotDock } from "./components/ForemanCopilotDock";
import { createForemanDrafts } from "./foreman-draft";
import { changeSession, sessionScope, type Session } from "./components/ForemanSessions";
import { FaultRefresh, faultUpdates, foremanAppendScope, recoveryEvent } from "./foreman-talk-history";
import { faultThreadKey, foremanReasonLabel, foremanTurnStatus, mergeForemanTurn, runRecoveryLabel, waitActionReason } from "./foreman-turn-presentation";
import { isProjectUploadCard } from "./project-upload";
import { ForemanResizeHandle } from "./components/ForemanResizeHandle";
import { ActionCardModal } from "./components/ActionCardModal";
import { PassiveActionCard, PassiveSecretRequestCard } from "./components/PassiveActionCard";
import { AskForemanButton } from "./components/ReferenceChipBar";
import { BrowserNavigation, BrowserPreferences, ChromeWorkbench, MonitorIcon, useBrowserPreferences } from "./components/BrowserWorkbench";
import { SettingsPage } from "./components/SettingsPage";
import { A2AProvider } from "./components/A2AConnections";
import { RecoveryInbox } from "./components/RecoveryInbox";
import { ResourceLineage } from "./components/ResourceLineage";
import { ReadonlyMonacoEditor } from "./components/ReadonlyMonacoEditor";
import { WorkareaIntegrations } from "./components/WorkareaIntegrations";
import { WorkareaDelete } from "./components/WorkareaRecycle";
import { LoadingIndicator } from "./components/LoadingIndicator";
import { AssetContentPreview, AssetPreviewDialog, StructuredPreview } from "./components/AssetPreview";
import { RunWorkLog } from "./components/RunWorkLog";
import { ProductionCard, ProductionDetails, RunDesign, useProductionCanvas } from "./components/ProductionGraph";
import { BusinessRunParameters, readBusinessRunParameters } from "./components/BusinessRunParameters";
import { FactoryJoinSettings, FactoryRunRecords } from "./components/FactoryJoin";
import type {
  AssetPageData,
  AssetRecord,
  Bootstrap,
  BusinessRun,
  BusinessRunDiagnosis,
  BusinessRunFaultRecheck,
  BusinessRunMode,
  BusinessRunParameter,
  BusinessRunSummary,
  BusinessRunWait,
  ContextReference,
  EventRecord,
  FactoryContinuation,
  ForemanPlan,
  ForemanTurn,
  Graph,
  GraphNode,
  HarnessProfile,
  HumanActionCard,
  LayoutGraph,
  LayoutState,
  LogPageData,
  ModelCatalog,
  ModelCatalogEntry,
  OperatorBindingView,
  Page,
  ProjectSourceDetails,
  RunInputCandidate,
  Scope,
  SecretRecord,
  TalkMessage,
  ThemeMode,
  WorkareaDeletionScope,
} from "./types";
import { t, formatMessage, type Locale, type TranslationKey } from "./i18n";
import { LocaleContext } from "./locale";
import { isLocale } from "../../shared/locales";
import { improvementDecisionLabel, runTriggerLabel, statusLabel } from "./status-labels";
import catBrand from "./assets/cat-brand.png";

type FlowNodeData = { source: GraphNode };
type FlowNode = Node<FlowNodeData>;

const FACTORY_RUN_FILTERS = [
  { value: "all", label: "factoryFilterAll" },
  { value: "running", label: "factoryFilterRunning" },
  { value: "idle", label: "factoryFilterIdle" },
] as const;
type FactoryRunFilter = typeof FACTORY_RUN_FILTERS[number]["value"];

const LAYOUT_KEY = "mao-m18-web-layout";
const NAV: Array<{ id: Page; key: "navDashboard" | "navCompose" | "navAssets" | "navLogs" | "navSettings"; hint: "dashboardHint" | "composeHint" | "assetsHint" | "logsHint" | "settingsHint"; glyph: string }> = [
  { id: "dashboard", key: "navDashboard", hint: "dashboardHint", glyph: "◉" },
  { id: "compose", key: "navCompose", hint: "composeHint", glyph: "⌘" },
  { id: "assets", key: "navAssets", hint: "assetsHint", glyph: "◇" },
  { id: "logs", key: "navLogs", hint: "logsHint", glyph: "≡" },
  { id: "settings", key: "navSettings", hint: "settingsHint", glyph: "⚙" },
];

function readLayout(): LayoutState {
  try {
    const parsed = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function statusTone(status: unknown): "good" | "warn" | "bad" | "quiet" {
  const value = String(status ?? "").toLowerCase();
  if (["connected", "running", "ready", "done", "sealed"].includes(value)) return "good";
  if (["repairing", "validating", "degraded", "waiting", "pending"].includes(value)) return "warn";
  if (["exception", "failed", "blocked", "missing", "crashed", "disabled", "archived"].includes(value)) return "bad";
  return "quiet";
}
function display(value: unknown, fallback = "—"): string {
  if (value === null || value === undefined || value === "") return fallback;
  if (Array.isArray(value)) return value.map((item) => display(item, "")).filter(Boolean).join(" · ") || fallback;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key, item]) => item !== null && item !== undefined && item !== "" && !/secret|token|password|api[_-]?key/i.test(key))
      .slice(0, 5)
      .map(([key, item]) => `${key} ${display(item, "")}`);
    return entries.join(" · ") || fallback;
  }
  return String(value);
}

function semanticEntries(value: Record<string, unknown> | undefined): Array<[string, string]> {
  if (!value) return [];
  return Object.entries(value)
    .filter(([key, item]) => item !== null && item !== undefined && item !== "" && !/secret|token|password|api[_-]?key/i.test(key))
    .slice(0, 12)
    .map(([key, item]) => [key.replaceAll("_", " "), display(item)]);
}

function workareaActivity(metadata: GraphNode["metadata"], locale = documentLocale()): string {
  const active = tr(locale, "{0} 个运行中工位", display(metadata?.active, "—"));
  return typeof metadata?.project_count === "number" ? tr(locale, "{0} · {1} 个关联项目", active, metadata.project_count) : active;
}

function runningWorkstationCount(node: GraphNode): number {
  return typeof node.metadata?.active === "number" ? node.metadata.active : 0;
}

function graphKey(graph: Graph | null): string {
  const suffix = graph?.nodes[0]?.production?.stacked ? ":production:stacked" : graph?.metadata?.productionView ? ":production" : "";
  return graph ? `${graph.scope}:${graph.id}${suffix}` : "factory:factory";
}
function graphLayout(layout: LayoutState, graph: Graph): LayoutGraph {
  return layout.graphs?.[graphKey(graph)] ?? { nodes: {}, viewport: { x: 0, y: 0, zoom: 1 } };
}

function defaultGraphPosition(graph: Graph, node: GraphNode, index: number): { x: number; y: number } {
  if (graph.scope !== "workarea" || node.type === "workarea") {
    const columnSpacing = graph.scope === "factory" ? 326 : 270;
    return { x: 80 + (index % 3) * columnSpacing, y: 80 + Math.floor(index / 3) * 150 };
  }

  const groups = [...new Set(graph.nodes.filter((item) => item.type !== "workarea").map((item) => item.group || item.id))];
  const row = Math.max(0, groups.indexOf(node.group || node.id));
  return { x: node.type === "operator" ? 170 : 470, y: 130 + row * 180 };
}

function makeFlowNodes(graph: Graph, layout: LayoutState): FlowNode[] {
  const saved = graphLayout(layout, graph);
  return graph.nodes.map((source, index) => {
    const savedPosition = saved.nodes[source.id];
    if (source.production) return { id: source.id, type: source.type, position: savedPosition ?? source.position,
      data: { source }, draggable: true, selectable: true };
    const peerType = source.type === "operator" ? "machine" : source.type === "machine" ? "operator" : undefined;
    const peer = peerType ? graph.nodes.find((item) => item.group === source.group && item.type === peerType) : undefined;
    const peerPosition = peer ? saved.nodes[peer.id] : undefined;
    const columnsReversed = Boolean(
      source.type !== "workarea" &&
        savedPosition &&
        peerPosition &&
        (source.type === "operator" ? savedPosition.x > peerPosition.x : savedPosition.x < peerPosition.x),
    );
    const position = columnsReversed
      ? defaultGraphPosition(graph, source, index)
      : savedPosition ?? defaultGraphPosition(graph, source, index);
    return {
      id: source.id,
      type: source.type,
      position:
        Number.isFinite(position?.x) && Number.isFinite(position?.y)
          ? position
          : defaultGraphPosition(graph, source, index),
      data: { source },
      draggable: true,
      selectable: true,
    };
  });
}

function edgeColor(kind: string): string {
  if (kind === "binding") return "#489f8d";
  if (kind === "condition") return "#8a71e7";
  if (kind === "default") return "#6e8795";
  if (kind === "aggregate") return "#a7b6be";
  return "#6390c8";
}
function makeFlowEdges(graph: Graph, locale: Locale, openLink: (id: string) => void): Edge[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  return graph.edges.map((edge) => {
    const factoryLink = graph.scope === "factory" && edge.metadata?.factory_link === true;
    const color = factoryLink ? "var(--blue)" : edgeColor(edge.kind);
    const sourceNode = nodes.get(edge.source);
    const targetNode = nodes.get(edge.target);
    const operatorMachineEdge = !sourceNode?.production && sourceNode?.type === "machine" && targetNode?.type === "operator";
    const directOperatorMachineEdge = operatorMachineEdge || sourceNode?.type === "operator" && targetNode?.type === "machine";
    return {
      id: edge.id,
      source: operatorMachineEdge ? edge.target : edge.source,
      target: operatorMachineEdge ? edge.source : edge.target,
      type: directOperatorMachineEdge ? "straight" : "smoothstep",
      animated: edge.status === "running",
      ...(sourceNode?.production && { markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14, markerUnits: "userSpaceOnUse" },
        ariaLabel: `${sourceNode.label} → ${targetNode?.label ?? edge.target}` }),
      ...(factoryLink && {
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 16, height: 16, markerUnits: "userSpaceOnUse" },
        ariaLabel: `${t(locale, "factoryLinkDetails")} · ${sourceNode?.label ?? edge.source} → ${targetNode?.label ?? edge.target}`,
        ariaRole: "button" as const,
        domAttributes: { onKeyDown: (event: React.KeyboardEvent<SVGGElement>) => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openLink(edge.id); }
        } },
      }),
      label: edge.condition || undefined,
      labelStyle: { fill: "#6c7a84", fontSize: 10, fontWeight: 600 },
      labelBgStyle: { fill: "var(--bg-surface-strong)", fillOpacity: 0.96, color: "#dce4e8" },
      labelBgPadding: [6, 3],
      labelBgBorderRadius: 5,
      style: { stroke: color, strokeWidth: factoryLink || edge.kind === "condition" ? 1.8 : 1.45 },
    };
  });
}

function GraphNodeCard({ data, selected }: NodeProps<FlowNode>): ReactElement {
  const locale = useLocale();
  const node = data.source;
  if (node.production) return (
    <div className={`production-card production-${node.type} ${selected ? "is-selected" : ""}`}>
      <Handle type="target" position={node.production.stacked ? Position.Top : Position.Left} className="flow-handle" />
      <ProductionCard node={node} tone={statusTone(node.status)} />
      <Handle type="source" position={node.production.stacked ? Position.Bottom : Position.Right} className="flow-handle" />
    </div>
  );
  const metadata = node.metadata ?? {};
  const kindLabel = node.type === "workarea" ? tr(locale, "生产单元") : node.type === "operator" ? "Operator" : "Machine";
  const secondary =
    node.type === "operator"
      ? display(metadata.project, tr(locale, "职责由 Operator 管理"))
      : node.type === "machine"
        ? display(metadata.project, tr(locale, "开源项目待识别"))
        : display(metadata.brief, tr(locale, "由现有产线聚合"));
  const effectiveHarness = node.operatorBinding?.harnessRuntime ?? metadata.harness;
  const effectiveModel = node.operatorBinding?.effectiveModel ?? node.operatorBinding?.model ?? metadata.model;
  return (
    <div className={`graph-node graph-node-${node.type} ${selected ? "is-selected" : ""}`}>
      <Handle type="target" position={Position.Left} className="flow-handle" />
      <div className="node-cap">
        <span className={`node-icon ${node.type}`}>
          {node.type === "workarea" ? "W" : node.type === "operator" ? "O" : "M"}
        </span>
        <span className="node-type">{kindLabel}</span>
        <span className={`status-dot ${statusTone(node.status)}`} />
      </div>
      <strong className="node-title">{node.label}</strong>
      <span className="node-secondary">{secondary}</span>
      <div className="node-meta">
        {node.type === "operator" && (
          <span>
            {display(effectiveHarness, tr(locale, "Harness 待选择"))}
            {effectiveModel ? ` · ${display(effectiveModel)}` : ""}
          </span>
        )}
        {node.type === "machine" && <span>{display(metadata.repo, projectSourceKindLabel(display(metadata.source_kind, tr(locale, "项目来源待识别")), locale))}</span>}
        {node.type === "workarea" && <span>{workareaActivity(metadata, locale)}</span>}
      </div>
      <Handle type="source" position={Position.Right} className="flow-handle" />
    </div>
  );
}
const nodeTypes = { workarea: GraphNodeCard, operator: GraphNodeCard, machine: GraphNodeCard };

function ConnectionState({ state, message, locale }: { state: string; message?: string; locale: Locale }): ReactElement {
  return (
    <span className={`connection-pill ${statusTone(state)}`} title={message}>
      <span className={`status-dot ${statusTone(state)}`} />
      {statusLabel(state, locale)}
    </span>
  );
}

function Sidebar({
  open,
  docking,
  dock,
  page,
  connection,
  theme,
  pendingCount,
  onClose,
  onNavigate,
  onToggleTheme,
  onToggleForeman,
  locale,
}: {
  open: boolean;
  docking?: boolean;
  dock: "left" | "right";
  page: Page;
  connection: string;
  theme: ThemeMode;
  pendingCount: number;
  onClose: () => void;
  onNavigate: (page: Page) => void;
  onToggleTheme: () => void;
  onToggleForeman: () => void;
  locale: Locale;
}): ReactElement {
  return (
    <aside id="main-navigation" className={`sidebar sidebar-${dock} ${open ? "is-open" : ""} ${docking ? "is-docking" : ""}`}
      aria-label={tr(locale, "主导航")} inert={!open} onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}>
      <div className="sidebar-brand">
        <div className="brand-mark"><img src={catBrand} alt="" /></div>
        <div>
          <strong>MAO</strong>
          <small>machine agent org</small>
        </div>
        <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭侧边栏")}>
          ×
        </button>
      </div>
      <nav className="nav-list">
        {NAV.map((item) => (
          <button
            className={`nav-item ${page === item.id ? "active" : ""}`}
            aria-current={page === item.id ? "page" : undefined}
            key={item.id}
            onClick={() => onNavigate(item.id)}
          >
            <span className="nav-glyph">{item.glyph}</span>
            <span>
              <strong>{t(locale, item.key)}</strong>
              <small>{t(locale, item.hint)}</small>
            </span>
            {item.id === "dashboard" && pendingCount > 0 && <span className="nav-badge warn">{pendingCount}</span>}
          </button>
        ))}
      </nav>
      <div className="sidebar-foot">
        <span className={`status-dot ${statusTone(connection)}`} />
        <span>{statusLabel(connection, locale)}</span>
        <span className="mono">{t(locale, "runtimeLocal")}</span>
      </div>
    </aside>
  );
}

function TopActions({ theme, openBrowser, browserActive, pendingCount, foremanOpen, onToggleTheme, onToggleForeman }: { openBrowser?:()=>void; browserActive:boolean; theme: ThemeMode; pendingCount: number; foremanOpen: boolean; onToggleTheme: () => void; onToggleForeman: () => void }): ReactElement {
  const locale = useLocale();
  const [scrolled, setScrolled] = useState(() => window.scrollY > 0);
  useEffect(() => {
    const syncScroll = () => setScrolled(window.scrollY > 0);
    window.addEventListener("scroll", syncScroll, { passive: true });
    syncScroll();
    return () => window.removeEventListener("scroll", syncScroll);
  }, []);
  return <header className={scrolled ? "top-bar scrolled" : "top-bar"}>
    {scrolled && (
      <div className="top-bar-wordmark"><span className="top-bar-initials">MAO</span></div>
    )}
    <div className="top-actions" role="group" aria-label={tr(locale, "全局操作")}>
      {openBrowser && (
        <button type="button" className={`top-action-icon top-action-browser ${browserActive ? "active" : ""}`}
          aria-label={tr(locale, "打开浏览器工作台")} title={tr(locale, "浏览器工作台")} onClick={openBrowser}>
          <MonitorIcon />
        </button>
      )}
      <button type="button" className={`top-action-icon ${foremanOpen ? "active" : ""}`} onClick={onToggleForeman} aria-label={tr(locale, "打开厂长副驾")} title={tr(locale, "打开厂长副驾（Ctrl+J）")}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v4M10 3h4M4 12H2v4h2m16-4h2v4h-2" />
          <rect x="4" y="7" width="16" height="13" rx="3" />
          <path d="M9 12v1m6-1v1m-5 3h4" />
        </svg>
        {pendingCount > 0 && <em>{pendingCount}</em>}
      </button>
      <button type="button" className="top-action-icon" onClick={onToggleTheme} aria-label={tr(locale, "切换主题")} title={theme === "dark" ? tr(locale, "切换浅色主题") : tr(locale, "切换深色主题")}>
        <span className="top-action-symbol">{theme === "dark" ? "☼" : "☾"}</span>
      </button>
    </div>
  </header>;
}

const compactNavigation = () => window.matchMedia("(max-width: 720px)").matches;
function visibleMaoTop(top?: number) {
  const height = window.innerHeight;
  const inset = Math.min(44, height / 2);
  const desired = typeof top === "number" && Number.isFinite(top) ? top : height - 82;
  return Math.max(inset, Math.min(height - inset, desired));
}

function MaoButton({
  dock,
  top,
  badgeCount,
  onToggle,
  onDock,
}: {
  dock: "left" | "right";
  top: number;
  badgeCount?: number;
  onToggle: () => void;
  onDock: (dock: "left" | "right", top: number) => void;
}): ReactElement {
  const locale = useLocale();
  const pointer = useRef<{ startX: number; startY: number; top: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number } | null>(null);
  const [previewDock, setPreviewDock] = useState(dock);
  const previewDockRef = useRef(dock);
  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    suppressClick.current = false;
    if (compactNavigation()) return;
    pointer.current = { startX: event.clientX, startY: event.clientY, top, moved: false };
    setPreviewDock(dock);
    previewDockRef.current = dock;
    setDragPoint({ x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const current = pointer.current;
    if (!current) return;
    const distance = Math.abs(event.clientX - current.startX) + Math.abs(event.clientY - current.startY);
    current.moved ||= distance > 4;
    if (!current.moved) return;
    suppressClick.current = true;
    setDragging(true);
    setPreviewDock(event.clientX < window.innerWidth / 2 ? "left" : "right");
    previewDockRef.current = event.clientX < window.innerWidth / 2 ? "left" : "right";
    setDragPoint({ x: event.clientX, y: event.clientY });
  };
  const handlePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const current = pointer.current;
    pointer.current = null;
    setDragging(false);
    setDragPoint(null);
    if (!current || !current.moved) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick.current = true;
    onDock(
      previewDockRef.current,
      visibleMaoTop(current.top + event.clientY - current.startY),
    );
  };
  return (
    <button
      className={`mao-float mao-${dragging ? previewDock : dock} ${dragging ? "is-dragging" : ""}`}
      style={dragging && dragPoint
        ? { left: dragPoint.x, right: "auto", top: dragPoint.y, transform: "translate(-50%, -50%)" }
        : { top: `var(--mao-compact-top, ${top}px)` }}
      aria-grabbed={dragging}
      data-dock-preview={dragging ? previewDock : undefined}
      onContextMenu={(event) => event.preventDefault()}
      aria-label={tr(locale, "打开 MAO 侧边栏")}
      aria-controls="main-navigation"
      aria-expanded={false}
      title={tr(locale, "打开 MAO 侧边栏")}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onClick={(event) => {
        if (!suppressClick.current) {
          onToggle();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }}
      onPointerCancel={() => {
        if (pointer.current?.moved) suppressClick.current = true;
        pointer.current = null;
        setDragging(false);
        setDragPoint(null);
      }}
    >
      <span>MAO</span>
      {badgeCount && badgeCount > 0 ? <em className="mao-badge">{badgeCount}</em> : <svg className="mao-cat" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11C3 8 3.5 3 5.5 2.5 7 2.1 10.1 4.6 12 5.8c1.9-1.2 5-3.7 6.5-3.3C20.5 3 21 8 21 11c0 6-3.6 10.5-9 10.5S3 17 3 11Z" /></svg>}
    </button>
  );
}

function ErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }): ReactElement {
  const locale = useLocale();
  return (
    <div className="error-banner">
      <span className="signal bad" aria-hidden="true" />
      <div className="error-banner-message" role="alert">
        <strong>{tr(locale, "本地服务异常")}</strong>{" "}{message}
      </div>
      <button className="error-banner-close" type="button" aria-label={tr(locale, "关闭警告")} onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}
function MetricCard({ label, value, note, tone }: { label: string; value: string | number; note: string; tone: string }): ReactElement {
  return (
    <div className="metric-card">
      <span className="eyebrow">{label}</span>
      <strong className={`metric-value ${tone}`}>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
function MetricActionCard({ label, value, note, tone, onClick }: { label: string; value: string | number; note: string; tone: string; onClick: () => void }): ReactElement {
  return <button type="button" className="metric-card metric-action" onClick={onClick}>
    <span className="eyebrow">{label}</span>
    <strong className={`metric-value ${tone}`}>{value}</strong>
    <small>{note}</small>
  </button>;
}
function SummaryItem({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function EmptyState({ text }: { text: string }): ReactElement {
  return <div className="empty-state">{text}</div>;
}

function HumanActionCardsPanel({
  cards,
  locale,
  secrets = [],
  onChanged,
  onConfigureForeman,
  onOpenSettings,
  onAskForeman,
  onOpenCard,
}: {
  cards: HumanActionCard[];
  locale: Locale;
  secrets?: SecretRecord[];
  onChanged: () => Promise<void>;
  onConfigureForeman: () => void;
  onOpenSettings?: (section?: string) => void;
  onAskForeman?: (ref: ContextReference) => void;
  onOpenCard: (id: string) => void;
}): ReactElement | null {
  const { active, standaloneSecrets, count } = pendingActions(cards, secrets);
  const history = cards
    .filter((card) => ["answered", "validated", "applied", "cancelled", "expired", "rejected"].includes(card.status))
    .slice(0, 8);
  if (!active.length && !history.length && !standaloneSecrets.length) return null;

  return (
    <section className="panel human-actions-panel">
      <div className="panel-head">
        <div>
          <span className="eyebrow">{tr(locale, "事项收件箱")}</span>
          <h2>{tr(locale, "待处理事项")}</h2>
        </div>
        <span className="count-badge">{itemCount(locale, count)}</span>
      </div>
      {(active.length > 0 || standaloneSecrets.length > 0) && (
        <div className="human-actions-list human-actions-summary-list">
          {active.map((card) => {
            const { title, summary } = actionMessages(card, locale);
            return <button type="button" className="human-action-summary" key={card.id} onClick={() => onOpenCard(card.id)}>
              <span className={`status-badge ${card.priority === "blocking" ? "bad" : "warn"}`}>{card.priority === "blocking" ? tr(locale, "阻塞") : t(locale, "foremanPlanPending")}</span>
              <div><strong>{isProjectUploadCard(card) ? tr(locale, "上传本地项目") : title}</strong><small>{summary}</small></div>
              <span className="chevron">›</span>
            </button>;
          })}
          {standaloneSecrets.map((sec) => (
            <PassiveSecretRequestCard key={sec.id} secret={sec} onSaved={onChanged} onAskForeman={onAskForeman} />
          ))}
        </div>
      )}
      {history.length > 0 && (
        <details className="human-actions-history">
          <summary>{tr(locale, "最近已处理事项（{0} 项）", history.length)}</summary>
          <div className="human-actions-history-list">
            {history.map((card) => (
              <PassiveActionCard
                key={card.id}
                locale={locale}
                card={card}
                onChanged={onChanged}
                onConfigureForeman={onConfigureForeman}
                onOpenSettings={onOpenSettings}
                onAskForeman={onAskForeman}
              />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function Dashboard({
  bootstrap,
  locale,
  onCompose,
  onImportPackage,
  onSecrets,
  onConstitution,
  onWorkarea,
  onForemanConfig,
  onOpenSettings,
  onAskForeman,
  onRefresh,
  onOpenLogs,
  onOpenRunning,
  onOpenCompleted,
  onOpenWorkareas,
  onOpenCard,
}: {
  bootstrap: Bootstrap;
  locale: Locale;
  onCompose: () => void;
  onImportPackage: () => void;
  onSecrets: () => void;
  onConstitution: () => void;
  onWorkarea: (id: string) => void;
  onForemanConfig: () => void;
  onOpenSettings: (section?: string) => void;
  onAskForeman: (ref: ContextReference) => void;
  onRefresh: () => Promise<void>;
  onOpenLogs: () => void;
  onOpenRunning: () => void;
  onOpenCompleted: () => void;
  onOpenWorkareas: () => void;
  onOpenCard: (id: string) => void;
}): ReactElement {
  const status = bootstrap.status ?? {};
  const runs = status.runs;
  const completed = bootstrap.dashboard?.completed ?? (runs ? (runs.completed ?? runs.SUCCEEDED ?? 0) : undefined);
  const exceptions = bootstrap.dashboard?.exceptions ?? status.alerts?.length ?? (runs ? runs.failed ?? runs.FAILED ?? 0 : undefined);
  const secrets = bootstrap.secrets ?? [];
  const configuredSecrets = secrets.filter((item) => item.configured).length;
  const factory = bootstrap.graph.factory;
  const runningWorkstations = factory.nodes.reduce((total, node) => total + runningWorkstationCount(node), 0);

  return (
    <section className="page dashboard-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{t(locale, "dashboardHint")}</span>
          <h1>{t(locale, "navDashboard")}</h1>
          <p>{tr(locale, "工厂由 Foreman 驱动，人管理边界和方向。默认只呈现核心运行态势，任何细节均可按需展开或引用给厂长。")}</p>
        </div>
        <div className="compose-actions">
          {bootstrap.businessPackages?.import && (
            <button className="secondary-button" onClick={onImportPackage}>
              {tr(locale, "导入业务包")}
            </button>
          )}
          <ConnectionState state={bootstrap.connection.state} message={bootstrap.connection.message} locale={locale} />
        </div>
      </div>

      {!bootstrap.foreman.configured && (
        <div className="setup-banner">
          <div>
            <strong>{tr(locale, "先配置厂长 Harness")}</strong>
            <span>{tr(locale, "Foreman 是本项目的自治入口，缺少配置时会主动提出后续依赖。")}</span>
          </div>
          <div className="compose-actions">
            <button className="primary-button" onClick={onForemanConfig}>
              {tr(locale, "进入编排配置")}
            </button>
            <button className="secondary-button" onClick={() => onOpenSettings("harness")}>
              {tr(locale, "底层保险箱直配")}
            </button>
          </div>
        </div>
      )}

      <RecoveryInbox locale={locale} onReviewed={()=>void onRefresh()} />
      <HumanActionCardsPanel
        locale={locale}
        cards={bootstrap.human_action_cards ?? []}
        secrets={bootstrap.secrets}
        onChanged={onRefresh}
        onConfigureForeman={onForemanConfig}
        onOpenSettings={onOpenSettings}
        onAskForeman={onAskForeman}
        onOpenCard={onOpenCard}
      />

      <div className="metric-grid">
        <MetricActionCard
          label={tr(locale, "当前运行")}
          value={runningWorkstations}
          note={runningWorkstations ? tr(locale, "运行中的工位") : tr(locale, "当前无运行")}
          tone={runningWorkstations ? "running" : "blue"}
          onClick={onOpenRunning}
        />
        <MetricActionCard label={tr(locale, "完成运行")} value={completed ?? tr(locale, "待观测")} note={tr(locale, "已完成的业务运行")} tone="blue" onClick={onOpenCompleted} />
        <MetricActionCard label={tr(locale, "生产单元")} value={bootstrap.dashboard?.workareas ?? factory.nodes.length} note={tr(locale, "查看工厂编排")} tone="violet" onClick={onOpenWorkareas} />
        <MetricActionCard
          label={t(locale, "logsException")}
          value={exceptions ?? tr(locale, "待观测")}
          note={status.alerts ? tr(locale, "当前告警") : runs ? tr(locale, "失败的业务运行") : tr(locale, "等待异常汇总")}
          tone={exceptions === undefined ? "blue" : exceptions ? "bad" : "good"}
          onClick={onOpenLogs}
        />
        {secrets.length
          ? <MetricActionCard label={tr(locale, "项目资源")} value={`${configuredSecrets}/${secrets.length}`} note={tr(locale, "查看项目资源请求")} tone="violet" onClick={onSecrets} />
          : <MetricCard label={tr(locale, "项目资源")} value="0" note={tr(locale, "暂无资源请求")} tone="violet" />}
      </div>

      <div className="dashboard-columns">
        <section className="panel overview-panel">
          <div className="panel-head">
            <div>
              <span className="eyebrow">{tr(locale, "生产单元")}</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title={tr(locale, "引用全部生产单元向厂长提问")}
                  reference={{ kind: "workarea", id: "factory:workareas", label: tr(locale, "全部生产单元"), summary: tr(locale, "{0} 个生产单元", factory.nodes.length) }}
                  onAsk={onAskForeman}
                />
                <h2>{tr(locale, "生产单元")}</h2>
              </div>
            </div>
            <div className="compose-actions">
              <button className="text-button" onClick={onCompose}>{tr(locale, "打开编排")} <span>→</span></button>
            </div>
          </div>
          {factory.nodes.length ? (
            <div className="workarea-list">
              {factory.nodes.map((node) => (
                <div className="workarea-row-wrap" key={node.id}>
                  <AskForemanButton
                    compact
                    reference={{
                      kind: "workarea",
                      id: node.id,
                      label: node.label,
                      summary: tr(locale, "状态 {0}", statusLabel(node.status, locale)),
                      businessSystemId: node.id,
                    }}
                    onAsk={onAskForeman}
                  />
                  <button className="workarea-row" onClick={() => onWorkarea(node.id)}>
                    <span className={`status-ring ${statusTone(node.status)}`} />
                    <span className="row-main">
                      <strong>{node.label}</strong>
                      <small>{display(node.metadata?.brief ?? node.metadata?.description, tr(locale, "现有产线聚合"))}</small>
                      <small>{workareaActivity(node.metadata, locale)}</small>
                    </span>
                    <span className={`row-state ${statusTone(node.status)}`}>{statusLabel(node.status, locale)}</span>
                    <span className="chevron">›</span>
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState text={tr(locale, "当前 Registry 没有可展示的生产单元。")} />
          )}
        </section>

        <button type="button" className="panel constitution-panel" onClick={onConstitution} aria-label={tr(locale, "修改宪法")}>
          <strong className="constitution-title">{tr(locale, "宪法")}</strong>
          <span className="constitution-text">{constitutionText(locale, bootstrap.constitution.source_kind, bootstrap.constitution.naturalText)}</span>
        </button>
      </div>

      <section className="panel recent-panel">
        <div className="panel-head">
          <div>
            <span className="eyebrow">{tr(locale, "近期活动")}</span>
              <div className="inline-reference-title">
                <AskForemanButton
                  compact
                  title={tr(locale, "引用最近活动向厂长提问")}
                  reference={{ kind: "setting", id: "factory:recent-activity", label: tr(locale, "最近活动"), summary: tr(locale, "{0} 条日志，{1} 项资产", bootstrap.logs.length, bootstrap.assetTotal ?? bootstrap.assets.length) }}
                  onAsk={onAskForeman}
                />
                <h2>{tr(locale, "最近运行")}</h2>
              </div>
          </div>
          <div className="compose-actions">
            <button className="text-button" onClick={onCompose}>{tr(locale, "进入编排")}</button>
          </div>
        </div>
        <div className="recent-strip">
          <SummaryItem label={tr(locale, "最近日志")} value={tr(locale, "{0} 条", bootstrap.logs.length)} />
          <SummaryItem label={t(locale, "navAssets")} value={tr(locale, "{0} 项", bootstrap.assetTotal ?? bootstrap.assets.length)} />
          <SummaryItem label="Foreman" value={bootstrap.foreman.configured ? tr(locale, "可用") : tr(locale, "待配置")} />
          <SummaryItem label={tr(locale, "宪法")} value={bootstrap.constitution.recent_change?.kind === "constitution.updated" ? tr(locale, "自定义宪法") : tr(locale, "基本宪法")} />
        </div>
      </section>
    </section>
  );
}

function CanvasLoadingMask({ label }: { label: string }): ReactElement {
  return <div className="canvas-loading-mask"><LoadingIndicator label={label} /></div>;
}

function InitialCanvasLoading({ label }: { label: string }): ReactElement | null {
  const measured = useNodesInitialized();
  const { viewportInitialized } = useReactFlow();
  const ready = measured && viewportInitialized;
  const [hasRendered, setHasRendered] = useState(false);
  useEffect(() => {
    if (ready) setHasRendered(true);
  }, [ready]);
  return ready || hasRendered ? null : <CanvasLoadingMask label={label} />;
}

function CanvasView({
  graph,
  locale,
  layout,
  onLayout,
  onSelect,
  selectedNodeIds,
  onToggleSelection,
  onSetSelection,
  onOpenWorkarea,
  editor,
  factoryRunFilter = "all",
  visibleNodeIds,
  emptyText = tr(locale, "没有可展示的产线结构"),
  loadingLabel,
}: {
  graph: Graph;
  layout: LayoutState;
  onLayout: (graph: Graph, nodes: FlowNode[], viewport: Viewport) => void;
  onSelect: (node: GraphNode | null) => void;
  selectedNodeIds: string[];
  onToggleSelection: (node: GraphNode) => void;
  onSetSelection: (node: GraphNode | null) => void;
  onOpenWorkarea: (id: string) => void;
  editor?: GraphCanvasEditor;
  factoryRunFilter?: FactoryRunFilter;
  visibleNodeIds?: ReadonlySet<string>;
  emptyText?: string;
  loadingLabel: string;
  locale: Locale;
}): ReactElement {
  const saved = graphLayout(layout, graph);
  const [linkId, setLinkId] = useState<string>();
  const link = !editor && graph.scope === "factory" && linkId
    ? graph.edges.find(edge => edge.id === linkId && edge.metadata?.factory_link === true) : undefined;
  const selection = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds]);
  const [nodes, setNodes] = useState<FlowNode[]>(() => makeFlowNodes(graph, layout).map((node) => ({ ...node, selected: selection.has(node.id) })));
  const [flow, setFlow] = useState<ReactFlowInstance<FlowNode, Edge> | null>(null);
  const [filteredZoom, setFilteredZoom] = useState(1);
  const filtered = factoryRunFilter !== "all";
  useEffect(() => {
    setNodes((current) => {
      // Keep React Flow's measurements so a selection update does not briefly hide the cards.
      const measurements = new Map(current.map(({ id, measured }) => [id, measured]));
      return makeFlowNodes(graph, layout).map((node) => ({
        ...node,
        measured: measurements.get(node.id),
        selected: selection.has(node.id),
      }));
    });
  }, [graph, layout, selection]);
  const visibleNodes = useMemo(() => visibleNodeIds
    ? nodes.map((node) => ({ ...node, hidden: !visibleNodeIds.has(node.id) }))
    : nodes, [nodes, visibleNodeIds]);
  const edges = useMemo(() => makeFlowEdges(graph, locale, setLinkId).filter((edge) =>
    !visibleNodeIds || visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target)), [graph, locale, visibleNodeIds]);
  const handleNodesChange: OnNodesChange<FlowNode> = useCallback((changes) => {
    setNodes((current) => changes.applyTo(current));
  }, []);
  const handleNodeDragStop = useCallback(() => {
    if (flow) onLayout(graph, nodes, filtered && saved.viewport ? saved.viewport : flow.getViewport());
  }, [flow, graph, nodes, onLayout, filtered, saved.viewport]);
  const handleMoveEnd = useCallback(
    (_: unknown, viewport: Viewport) => {
      if (filtered) setFilteredZoom(viewport.zoom);
      else onLayout(graph, nodes, viewport);
    },
    [graph, nodes, onLayout, filtered],
  );
  const handleNodeClick = useCallback((event: React.MouseEvent, node: FlowNode) => {
    if (graph.scope === "factory" && node.data.source.type === "workarea") {
      if (event.shiftKey) {
        onToggleSelection(node.data.source);
        onSelect(null);
        return;
      }
      onSetSelection(node.data.source);
    }
    onSelect(node.data.source);
  }, [graph.scope, onSelect, onSetSelection, onToggleSelection]);
  const handleNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: FlowNode) => {
      if (graph.scope === "factory" && node.data.source.type === "workarea") onOpenWorkarea(node.id);
    },
    [graph.scope, onOpenWorkarea],
  );
  return (
    <div className={editor ? "canvas-panel canvas-editing" : graph.metadata?.productionView ? "canvas-panel production-canvas" : "canvas-panel"}>
      <div className="canvas-tools">
        {editor && (
          <button type="button" onClick={editor.onReturn}>
            {tr(locale, "返回编排版本")}
          </button>
        )}
        <span className="zoom-readout">{Math.round((filtered ? filteredZoom : saved.viewport?.zoom ?? 1) * 100)}%</span>
        <button onClick={() => flow?.zoomOut()} aria-label={tr(locale, "缩小")}>
          −
        </button>
        <button onClick={() => flow?.zoomIn()} aria-label={tr(locale, "放大")}>
          ＋
        </button>
        <button onClick={() => flow?.fitView({ padding: 0.2 })} aria-label={tr(locale, "适应画布")}>
          {tr(locale, "适应")}
        </button>
      </div>
      {editor?.error && (
        <p className="canvas-edit-error" role="status">
          {editor.error}
        </p>
      )}
      <div className="flow-shell">
        {graph.nodes.length > 0 && (
          <ReactFlow<FlowNode, Edge>
            key={`${graph.id}:${factoryRunFilter}`}
            nodes={visibleNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onInit={setFlow}
            onNodesChange={handleNodesChange}
            onNodeDragStop={handleNodeDragStop}
            onMoveEnd={handleMoveEnd}
            onNodeClick={editor ? undefined : handleNodeClick}
            onEdgeClick={!editor && graph.scope === "factory" ? (_, edge) => setLinkId(edge.id) : undefined}
            onNodeDoubleClick={handleNodeDoubleClick}
            defaultViewport={saved.viewport}
            minZoom={0.35}
            maxZoom={1.8}
            fitView={filtered || Boolean(graph.metadata?.productionView && !layout.graphs?.[graphKey(graph)])}
            fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
            nodesConnectable={Boolean(editor)}
            edgesReconnectable={Boolean(editor)}
            onConnect={editor?.onConnect}
            onReconnect={editor && ((edge, connection) => editor.onReconnect(edge.id, connection))}
            panOnDrag
            selectionOnDrag={false}
            selectionKeyCode="Shift"
            multiSelectionKeyCode="Shift"
            zoomOnScroll
            zoomOnPinch
            zoomOnDoubleClick={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background color="var(--flow-dot)" gap={28} size={1} />
            <Controls showInteractive={false} position="bottom-right" />
            {(visibleNodeIds?.size ?? graph.nodes.length) > 0 && <InitialCanvasLoading label={loadingLabel} />}
          </ReactFlow>
        )}
        {!(visibleNodeIds?.size ?? graph.nodes.length) && (
          <div className="canvas-empty-state"><EmptyState text={emptyText} /></div>
        )}
      </div>
      {link && createPortal(
        <DetailDrawer title={t(locale, "factoryLinkDetails")} onClose={() => setLinkId(undefined)}>
          <FactoryJoinSettings key={link.id} targetId={link.target} locale={locale}
            source={graph.nodes.find(node => node.id === link.source)?.label ?? link.source}
            target={graph.nodes.find(node => node.id === link.target)?.label ?? link.target} />
        </DetailDrawer>, document.body)}
      <div className="canvas-legend">
        <span>
          <i className="legend-dot good" />
          {tr(locale, "运行状态")}
        </span>
        <span>
          <i className="legend-line" />
          {tr(locale, "物料流转")}
        </span>
        <span>
          {graph.metadata?.productionView ? <><i className="legend-line binding" />{tr(locale, "主 Machine 绑定")}</> : <><i className="legend-line condition" />{tr(locale, "条件表达")}</>}
        </span>
        {graph.scope === "factory" && graph.edges.some((edge) => edge.metadata?.factory_link === true) && (
          <span><i className="legend-line factory-trigger" />{tr(locale, "完成后启动")}</span>
        )}
      </div>
    </div>
  );
}

function harnessVerificationLabel(state: string | undefined, locale: Locale) {
  return t(locale, state === "verified" ? "harnessVerified" : state === "failed" ? "harnessFailed"
    : state === "requested" ? "harnessVerifying" : "harnessPending");
}

function HarnessConfigPanel({
  role,
  locale,
  bootstrap,
  initialRuntime,
  onClose,
  onSaved,
  onAskForeman,
}: {
  role: "foreman" | "operator";
  locale: Locale;
  bootstrap: Bootstrap;
  initialRuntime?: string;
  onClose: () => void;
  onSaved: (profile: HarnessProfile, foreman: Bootstrap["foreman"]) => void;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement | null {
  const profiles = (bootstrap.harness_profiles ?? []).filter(item => item.role === role && bootstrap.harnesses.some(h => h.id === item.runtime && h.enabled));
  const presetProfiles = (bootstrap.harness_profiles ?? []).filter((item) =>
    bootstrap.harnesses.some(h => h.id === item.runtime && h.enabled) && (item.role === role || role === "operator") && (item.api_key_configured || Boolean(item.base_url) || item.local_configured || item.execution_mode === "native_host"),
  );
  const runtimes = bootstrap.harnesses.filter(item => item.enabled && item.roles?.includes(role));
  const localRuntime = bootstrap.platform_settings?.runtime.provider === "local";
  const initialRuntimeId = runtimes.find(item => item.id === initialRuntime)?.id || profiles[0]?.runtime || runtimes[0]?.id || "";
  const initialProfile = profiles.find((item) => item.runtime === initialRuntimeId);
  const [savedProfile, setSavedProfile] = useState<HarnessProfile | null>(initialProfile ?? null);
  const [draft, setDraft] = useState(() => harnessDraft(bootstrap, role, initialRuntimeId, initialProfile));
  const { form, profileName, localMode, apiKeySource } = draft;
  const [newVaultKey, setNewVaultKey] = useState("");
  const network = containerNetwork(role, localRuntime, form);
  const thinkingOptions = useThinkingOptions(form);
  const effort = thinkingOptions?.includes(form.thinking_effort) ? form.thinking_effort : "";
  useEffect(() => {
    if (thinkingOptions && form.thinking_effort && !thinkingOptions.includes(form.thinking_effort)) {
      setDraft(current => ({ ...current, form: { ...current.form, thinking_effort: "" } }));
    }
  }, [thinkingOptions, form.thinking_effort]);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const modelPickerRef = useRef<HTMLDivElement | null>(null);
  const persistedProfile = profiles.find((item) => item.id === savedProfile?.id);
  const changed = harnessChanged(harnessDraft(bootstrap, role, form.runtime, persistedProfile ?? savedProfile), draft, newVaultKey);
  const verification = visibleVerification(changed, persistedProfile?.verification, savedProfile?.verification);

  useEffect(() => {
    if (!modelPickerOpen) return;
    const closePicker = (event: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(event.target as globalThis.Node)) setModelPickerOpen(false);
    };
    document.addEventListener("mousedown", closePicker);
    return () => document.removeEventListener("mousedown", closePicker);
  }, [modelPickerOpen]);

  const update = (key: keyof HarnessForm, value: string) => setDraft(current => ({
    ...current, form: { ...current.form, [key]: value },
  }));
  const loadProfile = (runtime: string, profile?: HarnessProfile) => {
    setSavedProfile(profile ?? null);
    setDraft(harnessDraft(bootstrap, role, runtime, profile));
    setNewVaultKey("");
    setMessage("");
    setCatalog(null);
    setModelPickerOpen(false);
    setModelQuery("");
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || checking || !thinkingOptions) return;
    setSaving(true);
    setMessage("");
    try {
      const result = await configureHarness({
        ...form,
        network,
        thinking_effort: effort || null,
        role,
        profile_id: role === "operator" && profileName ? `operator:${form.runtime}:${profileName}` : undefined,
        base_url: localMode ? "" : form.base_url,
        execution_mode: localRuntime || localMode ? "native_host" : form.execution_mode,
        image: network === undefined ? "" : form.image,
        harness_access: role === "operator" ? network === undefined ? "standard" : form.harness_access : undefined,
        api_key: localMode ? undefined : newVaultKey.trim() || undefined,
        api_key_profile_id: localMode ? undefined : selectedCredential?.id,
        context: Number(form.context),
      });
      loadProfile(result.profile.runtime, result.profile);
      setMessage(t(locale, "harnessSaved"));
      onSaved(result.profile, result.foreman);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "配置保存失败"));
    } finally {
      setSaving(false);
    }
  };
  const discover = async () => {
    if (localMode) {
      setMessage(tr(locale, "本地 Harness 会继承本机配置，无需填写 Base URL 或 API Key。"));
      return;
    }
    if (!form.base_url.trim() || (!newVaultKey.trim() && !selectedCredential)) {
      setMessage(tr(locale, "发现模型前需要填写接口类型、Base URL 和 API Key"));
      return;
    }
    setDiscoveringModels(true);
    setMessage("");
    try {
      const result = await discoverHarnessModels({
        interface_type: form.interface_type,
        base_url: form.base_url.trim(),
        api_key: newVaultKey.trim() || undefined,
        api_key_profile_id: newVaultKey.trim() ? undefined : selectedCredential?.id,
      });
      setCatalog(result);
      try { window.localStorage.setItem("mao.harness.model-catalog", JSON.stringify(result.models)); } catch { /* model choices remain available in this panel */ }
      const first = orderCatalogModels(result.models)[0];
      if (first && (!form.model || form.model === "default")) {
        update("model", first.id);
      }
      setMessage(tr(locale, "已发现 {0} 个模型，请选择要使用的模型", result.models.length));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "模型目录请求失败"));
    } finally {
      setDiscoveringModels(false);
    }
  };
  const selectModel = (value: string) => {
    setMessage("");
    update("model", value);
    setModelQuery("");
    setModelPickerOpen(false);
  };
  const selectInterface = (value: HarnessForm["interface_type"]) => {
    update("interface_type", value);
    setCatalog(null);
  };
  const verify = async () => {
    if (saving || checking || changed || !savedProfile) return;
    setChecking(true);
    try {
      const result = await verifyHarness(savedProfile.id);
      setSavedProfile(result.profile);
      setMessage(result.profile.verification ? "" : t(locale, "harnessVerificationRequested"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "验证请求失败"));
    } finally {
      setChecking(false);
    }
  };
  const baseUrls = Array.from(new Set(presetProfiles.map((item) => item.base_url).filter(Boolean)));
  const models = Array.from(new Set(profiles.filter((item) => item.runtime === form.runtime).map((item) => item.model).filter(Boolean)));
  const endpoint = (url: string) => url.trim().replace(/\/+$/, "");
  const credentialProfiles = presetProfiles.filter((item) => item.role === role && item.api_key_configured && endpoint(item.base_url) === endpoint(form.base_url));
  const selectedCredential = credentialProfiles.find((item) => item.id === apiKeySource);
  const storedModelOptions: ModelCatalogEntry[] = (() => {
    try {
      const value = JSON.parse(window.localStorage.getItem("mao.harness.model-catalog") ?? "[]");
      return Array.isArray(value)
        ? value.filter((item): item is ModelCatalogEntry => Boolean(item && typeof item.id === "string" && typeof item.displayName === "string" && Array.isArray(item.candidates)))
        : [];
    } catch {
      return [];
    }
  })();
  const modelOptions = orderCatalogModels<ModelCatalogEntry>(catalog?.models ?? storedModelOptions,
    catalog ? [] : models.map(id => ({ id, displayName: id, interfaceType: form.interface_type, candidates: [] })))
    .filter(item => item.interfaceType === form.interface_type || !item.candidates.length);
  const normalizedModelQuery = modelQuery.trim().toLowerCase();
  const filteredModelOptions = normalizedModelQuery
    ? modelOptions.filter((item) => `${item.displayName} ${item.id}`.toLowerCase().includes(normalizedModelQuery))
    : modelOptions;
  return (
    <aside className="detail-panel harness-config-panel">
      <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭 Harness 配置")}>
        ×
      </button>
      <span className="eyebrow">{tr(locale, "Harness 配置")}</span>
      <div className="config-panel-title">
        <AskForemanButton
          compact
          title={tr(locale, "引用当前 Harness 配置向厂长提问")}
          reference={{ kind: "harness", id: `harness:${role}:${form.runtime || "new"}`, label: tr(locale, "{0} Harness 配置", role === "foreman" ? tr(locale, "厂长") : "Operator"), summary: `${form.runtime || tr(locale, "未选择运行器")} · ${form.model || tr(locale, "未填写模型")}` }}
          onAsk={onAskForeman}
        />
        <h2>{role === "foreman" ? tr(locale, "配置厂长 Harness") : tr(locale, "配置 Operator Harness")}</h2>
      </div>
      <p className="config-intro">{tr(locale, "配置连接方式和访问凭据。运行上下文压缩与对话轮数由底层 Harness 管理。")}</p>
      {profiles.length > 0 && (
        <label className="config-field">
          <span>{tr(locale, "已保存配置")}</span>
          <select value={savedProfile?.id ?? ""} disabled={saving || checking} onChange={(event) => {
            const profile = profiles.find(item => item.id === event.target.value);
            loadProfile(profile?.runtime ?? form.runtime, profile);
          }}>
            <option value="">{tr(locale, "新建配置")}</option>
            {profiles.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id.split(":")[2] || item.runtime} · {item.model}
              </option>
            ))}
          </select>
        </label>
      )}
      <form onSubmit={save} autoComplete="off" onChange={() => setMessage("")}>
        <fieldset disabled={saving || checking} style={{ display: "contents" }}>
        {role === "operator" && <label className="config-field">
          <span>{tr(locale, "配置名称")}</span>
          <input value={profileName} onChange={(event) => setDraft({ ...draft, profileName: event.target.value })} placeholder={tr(locale, "留空使用共享配置")}
            maxLength={64} pattern="[a-z0-9][a-z0-9._\-]*" title={tr(locale, "使用小写英文字母、数字、点、下划线或连字符")} />
        </label>}
        <label className="config-field">
          <span>Harness</span>
          <select value={form.runtime} onChange={(event) => {
            const runtime = event.target.value;
            if (runtime) loadProfile(runtime, profiles.find(item => item.runtime === runtime));
          }} required>
            <option value="">{tr(locale, "选择启用的 Harness")}</option>
            {runtimes.map((item) => (
              <option key={item.id} value={item.id}>{item.name}{item.execution_scope === "local" ? " " + tr(locale, "· 本机配置") : ""}</option>
            ))}
          </select>
          <small className="field-hint">{tr(locale, "先选择 Harness，再从该 Harness 可用的模型中选择。")}</small>
        </label>
        {(localRuntime || form.execution_mode === "native_host") && (
          <label className="config-field">
            <span>{tr(locale, "凭据来源")}</span>
            <select value={localMode ? "login" : "key"} onChange={event => {
              const login = event.target.value === "login";
              setNewVaultKey("");
              setCatalog(null);
              setModelQuery("");
              setDraft({ ...draft, localMode: login, form: { ...form, execution_mode: "native_host", image: "", harness_access: "standard",
                model: login ? "default" : form.model === "default" ? "" : form.model } });
            }}>
              <option value="login">{tr(locale, "使用本机登录")}</option>
              <option value="key">{tr(locale, "配置 API Key")}</option>
            </select>
          </label>
        )}
        {localMode && <div className="context-note">{tr(locale, "使用 {0} 的本机登录信息。", runtimes.find((item) => item.id === form.runtime)?.name ?? form.runtime)}</div>}
        {!localMode && (
          <label className="config-field">
            <span>{tr(locale, "接口类型")}</span>
            <select value={form.interface_type} onChange={(event) => selectInterface(event.target.value as HarnessForm["interface_type"])}>
              <option value="openai">{tr(locale, "兼容 OpenAI")}</option>
              <option value="anthropic">{tr(locale, "兼容 Anthropic")}</option>
              <option value="gemini">{tr(locale, "兼容 Gemini")}</option>
            </select>
          </label>
        )}
        {!localMode && <label className="config-field">
          <span className="field-label-row">
            <span title={tr(locale, "可选的 Harness 服务入口地址")}>{tr(locale, "服务地址（Base URL）")}</span>
            <strong className={form.base_url.trim() ? "field-configured" : "field-unconfigured"}>{form.base_url.trim() ? tr(locale, "已填写") : tr(locale, "未填写")}</strong>
          </span>
          <input
            name="harness-base-url"
            autoComplete="off"
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore="true"
            list="harness-base-urls"
            value={form.base_url}
            onChange={(event) => update("base_url", event.target.value)}
            placeholder={tr(locale, "留空使用官方 Harness 默认地址")}
          />
          <datalist id="harness-base-urls">
            {baseUrls.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </label>}
        {!localMode && <label className="config-field">
          <span className="field-label-row">
            <span>{tr(locale, "API Key 来源")}</span>
            <strong className={selectedCredential ? "field-configured" : "field-unconfigured"}>{selectedCredential ? tr(locale, "已填写") : tr(locale, "未填写")}</strong>
          </span>
          <select value={selectedCredential?.id ?? ""} onChange={(event) => setDraft({ ...draft, apiKeySource: event.target.value })}>
            <option value="">{tr(locale, "等待项目资源请求")}</option>
            {credentialProfiles
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {tr(locale, "已配置 ·")} {item.role === "foreman" ? "Foreman" : "Operator"} · {item.runtime} · {item.model}
                </option>
              ))}
          </select>
          <small className="field-hint">
            {selectedCredential?.api_key_preview ? tr(locale, "已保存密钥：{0}", selectedCredential.api_key_preview) : selectedCredential ? tr(locale, "已保存密钥（已脱敏）") : tr(locale, "Foreman 可以为项目发起资源申请，也可以由你在下方主动写入 Vault。")}
          </small>
        </label>}
        {!localMode && <label className="config-field">
          <span>{tr(locale, "主动写入 API Key")}</span>
          <input
            type="password"
            name="harness-api-key"
            value={newVaultKey}
            autoComplete="new-password"
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            onChange={(e) => setNewVaultKey(e.target.value)}
            placeholder={tr(locale, "填写则自动加密写入 Vault 并绑定此配置")}
          />
          <small className="field-hint">{tr(locale, "密钥只写入本地 Vault，页面和日志不会显示原文。")}</small>
        </label>}
        {!localMode && <button type="button" className="secondary-button" onClick={() => void discover()} disabled={discoveringModels}>
          {discoveringModels ? tr(locale, "同步模型中…") : tr(locale, "同步可用模型")}
        </button>}
        <div className="config-field">
          <span>{tr(locale, "模型")}</span>
          <div className={`model-picker ${modelPickerOpen ? "is-open" : ""}`} ref={modelPickerRef}>
            <div className="model-picker-control">
              <input
                role="combobox"
                aria-expanded={modelPickerOpen}
                aria-controls="harness-model-options"
                value={form.model}
                onFocus={() => { setModelQuery(""); setModelPickerOpen(true); }}
                onChange={(event) => { update("model", event.target.value); setModelQuery(event.target.value); setModelPickerOpen(true); }}
                placeholder={tr(locale, "例如 claude-sonnet-5-5")}
                required
              />
              <button type="button" aria-label={tr(locale, "展开模型列表")} onClick={() => { setModelQuery(""); setModelPickerOpen((current) => !current); }}>
                {modelPickerOpen ? "⌃" : "⌄"}
              </button>
            </div>
            {modelPickerOpen && (
              <div className="model-picker-menu" id="harness-model-options" role="listbox">
                <div className="model-picker-summary">
                  <strong>{filteredModelOptions.length}</strong> / {modelOptions.length} {tr(locale, "个模型可用")}
                </div>
                {filteredModelOptions.length > 0 ? filteredModelOptions.map((item) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={form.model === item.id}
                    className={`model-picker-option ${form.model === item.id ? "is-selected" : ""}`}
                    key={item.id}
                    onClick={() => selectModel(item.id)}
                  >
                    <span className="model-picker-option-main">
                      <strong>{item.displayName || item.id}</strong>
                      <code>{item.id}</code>
                    </span>
                    <span className="model-picker-option-meta">
                      {item.interfaceType}
                    </span>
                  </button>
                )) : <div className="model-picker-empty">{tr(locale, "没有匹配的模型")}</div>}
              </div>
            )}
          </div>
          <small className="field-hint">{tr(locale, "共 {0} 个候选模型，可搜索或输入完整模型 ID。", modelOptions.length)}</small>
        </div>
        <div className="context-note">{tr(locale, "项目缺少密钥时，Foreman 会创建项目资源请求并在此处显示状态。")}</div>
        <details className="config-advanced">
          <summary>
            {tr(locale, "高级运行参数")} <span>{tr(locale, "只有底层 Harness 支持的参数才会生效")}</span>
          </summary>
          {role === "foreman" && !localRuntime && (
            <label className="config-field">
              <span>{tr(locale, "Foreman 执行环境")}</span>
              <select value={form.execution_mode} onChange={(event) => setDraft({
                ...draft, localMode: false, form: { ...form, execution_mode: event.target.value },
              })}>
                <option value="trusted_container">{t(locale, "runtimeContainer")}</option>
                <option value="native_host">{t(locale, "runtimeLocal")}</option>
              </select>
            </label>
          )}
          {role === "operator" && !localRuntime && form.execution_mode === "trusted_container" && (
            <label className="config-field">
              <span>{tr(locale, "Harness 能力")}</span>
              <select value={form.harness_access} onChange={(event) => update("harness_access", event.target.value as HarnessForm["harness_access"])}>
                <option value="full_container">{tr(locale, "完整容器能力")}</option>
                <option value="standard">{tr(locale, "标准沙箱")}</option>
              </select>
            </label>
          )}
          <div className="config-grid">
            {Boolean(thinkingOptions?.length) && <label className="config-field">
              <span title={tr(locale, "控制底层 Harness 的效果。可用值取决于 Harness。")}>{tr(locale, "效果")}</span>
              <select title={tr(locale, "控制底层 Harness 的效果")} value={effort} onChange={(event) => update("thinking_effort", event.target.value)}>
                <option value="">{tr(locale, "模型默认")}</option>
                {thinkingOptions?.map((item) => (
                  <option key={item} value={item}>{thinkingLabel(item, locale)}</option>
                ))}
              </select>
            </label>}
            <label className="config-field">
              <span title={tr(locale, "Harness 支持的上下文窗口大小。压缩由 Harness 自己处理。")}>{tr(locale, "上下文窗口（tokens）")}</span>
              <input title={tr(locale, "Harness 支持的上下文窗口大小")} type="number" min="1" value={form.context} onChange={(event) => update("context", event.target.value)} />
            </label>
          </div>
          <div className="config-grid">
            {network !== undefined && <label className="config-field">
              <span>{t(locale, "harnessNetwork")}</span>
              {role === "foreman" ? <output>{t(locale, "harnessBridged")}</output> :
                <select value={network} onChange={(event) => update("network", event.target.value)}>
                  <option value="bridge">{t(locale, "harnessBridgeDefault")}</option>
                  <option value="egress">{t(locale, "harnessEgress")}</option>
                  <option value="none">{t(locale, "harnessOffline")}</option>
                </select>}
            </label>}
            <label className="config-field">
              <span title={tr(locale, "session 是单次前台会话，resident 是 Foreman 长期值守并消费邮箱。")}>{tr(locale, "会话方式")}</span>
              <select title={tr(locale, "选择会话方式")} value={form.mode} onChange={(event) => update("mode", event.target.value)}>
                <option value="session">{tr(locale, "单轮会话（session）")}</option>
                {role === "foreman" && <option value="resident">{tr(locale, "常驻值守（resident）")}</option>}
              </select>
            </label>
          </div>
        </details>
        </fieldset>
        <div className="config-actions">
          <button className="primary-button" type="submit" disabled={saving || checking || !thinkingOptions}>
            {t(locale, saving ? "harnessSaving" : "harnessSave")}
          </button>
          <button className="secondary-button" type="button" onClick={() => void verify()} disabled={saving || checking || changed || !savedProfile}>
            {t(locale, checking ? "harnessChecking" : "harnessCheck")}
          </button>
        </div>
      </form>
      {changed && <div role="status" className="context-note">{t(locale, "harnessUnsaved")}</div>}
      {message && <div className="context-note">{message}</div>}
      {verification && (
        <div className="context-line">
          <span>{t(locale, "harnessVerification")}</span>
          <strong className={`status-badge ${verification.state === "verified" ? "good" : verification.state === "failed" ? "bad" : "warn"}`}>
            {harnessVerificationLabel(verification.state, locale)}
          </strong>
          {verification.reason && <small className="field-hint">{verification.reason}</small>}
        </div>
      )}
    </aside>
  );
}


function readForemanTurn(input: unknown): ForemanTurn | undefined {
  if (!input || typeof input !== "object") return;
  const value = input as Record<string, unknown>;
  const { id, messageId, status, cancellable } = value;
  if (typeof id !== "string" || typeof messageId !== "string" || typeof status !== "string" || !Object.hasOwn(foremanTurnStatus, status))
    return;
  const timestamp = (camel: string, snake: string) => {
    const candidate = value[camel] ?? value[snake];
    return typeof candidate === "string" ? candidate : undefined;
  };
  const elapsed = value.elapsedMs ?? value.elapsed_ms;
  return {
    id,
    messageId,
    status: status as ForemanTurn["status"],
    cancellable: cancellable === true || (cancellable === undefined && status === "queued"),
    createdAt: timestamp("createdAt", "created_at"),
    queuedAt: timestamp("queuedAt", "queued_at"),
    startedAt: timestamp("startedAt", "started_at"),
    lastEventAt: timestamp("lastEventAt", "last_event_at"),
    completedAt: timestamp("completedAt", "completed_at"),
    elapsedMs: typeof elapsed === "number" && Number.isFinite(elapsed) ? elapsed : undefined,
    error: typeof value.error === "string" ? value.error : undefined,
    businessStatus:
      typeof value.businessStatus === "string"
        ? value.businessStatus
        : typeof value.business_status === "string"
          ? value.business_status
          : undefined,
    businessReason:
      typeof value.businessReason === "string"
        ? value.businessReason
        : typeof value.business_reason === "string"
          ? value.business_reason
          : undefined,
  };
}

const runWaitLabels = byLocale((locale): Record<string, string> => ({
  "project-source": tr(locale, "项目源码"),
  "project-source-unavailable": tr(locale, "Machine 目前无法读取已配置的项目源码。"),
  SESSION_TIMEOUT: tr(locale, "厂长处理超时"),
  queued: tr(locale, "排队中"),
  claimed: tr(locale, "处理中"),
  processing: tr(locale, "处理中"),
  paused: tr(locale, "已暂停"),
  running: tr(locale, "处理中"),
  done: tr(locale, "已结束"),
  failed: tr(locale, "处理失败"),
  cancelled: tr(locale, "已取消"),
  applied: tr(locale, "已应用"),
  no_change: tr(locale, "未产生变更"),
  returned: tr(locale, "已退回工位"),
  revise: tr(locale, "请补充申请"),
  denied: tr(locale, "未批准"),
  platform: tr(locale, "由平台处理"),
}));

function runWaitText(value: string | undefined, locale: Locale) {
  return value ? runWaitLabels[locale][value] ?? foremanReasonLabel(value, locale) : undefined;
}

function RunFaultRecheck({ wait, systemId, runId, unitRunId, attempt, locale, onRefresh }: {
  wait: BusinessRunFaultRecheck;
  systemId: string;
  runId: string;
  unitRunId: string;
  attempt?: number;
  locale: Locale;
  onRefresh: () => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<BusinessRunFaultRecheck>();
  const [invalidated, setInvalidated] = useState<BusinessRunFaultRecheck>();
  const refreshRecovery = useContext(FaultRefresh);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const current = receipt ?? wait;
  const { waitId } = current;
  const status = current.status ?? (current.cancelledAt ? "cancelled" : current.wokenAt ? "woken" : "pending");
  const time = status === "cancelled" ? current.cancelledAt : status === "woken" ? current.wokenAt : current.wakeAt;

  const cancel = async () => {
    if (pending.current || !waitId || attempt === undefined) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await cancelBusinessRunFaultRecheck(systemId, runId, { unitRunId, attempt, waitId });
      setReceipt(result.wait);
      refreshRecovery();
      onRefresh();
    } catch (cause) {
      const conflict = cause instanceof ApiError && (cause.status === 409 || cause.status === 404);
      if (conflict || (cause instanceof ApiError && cause.status === 403)) {
        setInvalidated(wait);
        refreshRecovery();
        onRefresh();
      }
      setError(conflict ? t(locale, "faultRecheckChanged") : cause instanceof Error ? cause.message : t(locale, "faultRecheckCancelError"));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return <>
    <dt>{t(locale, "faultRecheckDependency")}</dt><dd>{current.dependency}</dd>
    <dt>{t(locale, "faultRecheckOwner")}</dt><dd>{current.responsible}</dd>
    <dt>{t(locale, status === "cancelled" ? "faultRecheckCancelled" : status === "woken" ? "faultRecheckWoken" : "faultRecheckWakeAt")}</dt>
    <dd>
      <div className="run-wait-time" aria-live="polite">
        <span>{time ? new Date(time).toLocaleString(locale) : "—"}
          {status === "woken" && current.wakeReason === "evidence_changed" ? ` · ${t(locale, "faultRecheckEvidenceChanged")}`
            : status === "pending" && current.wakeOnEvidenceChange ? ` · ${t(locale, "faultRecheckEarly")}` : ""}
        </span>
        {status === "pending" && current.cancellable && waitId && attempt !== undefined && wait !== invalidated && (
          <button type="button" className="text-button" disabled={busy} onClick={() => void cancel()}>
            {t(locale, busy ? "faultRecheckCancelling" : "faultRecheckCancel")}
          </button>
        )}
      </div>
      {error && status === "pending" && <div className="field-hint" role="alert">{error}</div>}
    </dd>
  </>;
}

function RunWaitEvidence({ wait, systemId, runId, unitRunId, attempt, locale, onRefresh }: {
  wait: BusinessRunWait;
  systemId: string;
  runId: string;
  unitRunId: string;
  attempt?: number;
  locale: Locale;
  onRefresh: () => void;
}): ReactElement | null {
  if (!wait.actions.length) return null;
  return (
    <section className="run-wait-evidence" aria-label={tr(locale, "等待详情")}>
      {wait.actions.map((action, index) => {
        const outcome = action.receipt?.decision ?? action.receipt?.outcome;
        const reason = runWaitText(waitActionReason(action, locale), locale);
        return (
          <div className="context-note run-wait-action" key={action.id ?? index}>
            {action.summary && <strong className="breakable">{action.summary}</strong>}
            <dl>
              {action.resource && <><dt>{tr(locale, "所需资源")}</dt><dd>{runWaitText(action.resource, locale)}</dd></>}
              {action.detail && <><dt>{tr(locale, "具体原因")}</dt><dd>{runWaitText(action.detail, locale)}</dd></>}
              {action.requestedAction && <><dt>{tr(locale, "待处理动作")}</dt><dd>{action.requestedAction}</dd></>}
              {action.externalWait && <RunFaultRecheck key={action.externalWait.waitId ?? action.externalWait.registeredAt}
                wait={action.externalWait} systemId={systemId} runId={runId} unitRunId={unitRunId} attempt={attempt} locale={locale} onRefresh={onRefresh} />}
              {action.foremanStatus && <><dt>{tr(locale, "厂长轮次")}</dt><dd>{runWaitText(action.foremanStatus, locale)}</dd></>}
              {outcome && <><dt>{tr(locale, "处理回执")}</dt><dd>{runWaitText(outcome, locale)}{reason && ` · ${reason}`}</dd></>}
              {!outcome && reason && <><dt>{tr(locale, "处理原因")}</dt><dd>{reason}</dd></>}
              {action.receipt?.nextStep && <><dt>{tr(locale, "下一步")}</dt><dd>{action.receipt.nextStep}</dd></>}
            </dl>
          </div>
        );
      })}
    </section>
  );
}

function BusinessRunDetails({
  initialUnitRunId,
  onOpenLinkedRun,
  businessSystemId,
  run,
  revision,
  locale,
  assets,
  onClose,
  onOpenAsset,
  onAskForeman,
}: {
  businessSystemId: string;
  run: BusinessRunSummary;
  revision: number;
  locale: Locale;
  assets: AssetRecord[];
  onClose: () => void;
  onOpenAsset: (asset: AssetRecord) => void;
  onAskForeman: (ref: ContextReference) => void;
  initialUnitRunId?: string;
  onOpenLinkedRun?: (runId: string) => void;
}): ReactElement {
  const [details, setDetails] = useState<BusinessRun>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [diagnosis, setDiagnosis] = useState<BusinessRunDiagnosis>();
  const [diagnosisError, setDiagnosisError] = useState("");
  const [diagnosisRevision, setDiagnosisRevision] = useState(0);
  const [openUnits, setOpenUnits] = useState<Record<string, boolean>>(initialUnitRunId ? { [initialUnitRunId]: true } : {});
  const detailsRequest = useRef<AbortController | null>(null);
  const latest = details ?? run;
  // The list refreshes its own summary. A direct Foreman link has no list behind it.
  const recovery = onOpenLinkedRun ? details?.recovery : run.recovery;
  const hasDiagnosticUnits = Boolean(latest.units?.length);
  const unitRevision = JSON.stringify(run.units);
  const refresh = useCallback(
    async (showLoading = false) => {
      detailsRequest.current?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      detailsRequest.current = controller;
      if (showLoading) setLoading(true);
      try {
        const next = await getBusinessRun(run.id, signal);
        if (signal.aborted) return;
        setDetails(next);
        setError("");
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : tr(locale, "无法读取运行详情"));
      } finally {
        if (detailsRequest.current === controller) {
          detailsRequest.current = null;
          setLoading(false);
        }
      }
    },
    [run.id],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 80);
    return () => window.clearTimeout(timer);
  }, [refresh, revision, run.status, run.updatedAt, unitRevision]);
  const linked = Boolean(onOpenLinkedRun);
  useEffect(() => {
    if (!linked) return;
    const timer = window.setInterval(() => {
      if (!detailsRequest.current) void refresh();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [linked, refresh]);
  useEffect(() => () => {
    detailsRequest.current?.abort();
    detailsRequest.current = null;
  }, [refresh]);

  useEffect(() => {
    if (!hasDiagnosticUnits) {
      setDiagnosis(undefined);
      setDiagnosisError("");
      return;
    }
    const controller = new AbortController();
    void getBusinessRunDiagnosis(businessSystemId, run.id, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      setDiagnosis(value);
      setDiagnosisError("");
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      setDiagnosisError(cause instanceof Error ? cause.message : tr(locale, "无法读取等待详情"));
    });
    return () => controller.abort();
  }, [businessSystemId, hasDiagnosticUnits, diagnosisRevision, revision, run.id, run.status, run.updatedAt, unitRevision,
    details?.updatedAt, recovery?.phase, recovery?.replacementRunId]);
  const unitDiagnoses = new Map(diagnosis?.units.map((row) => [row.id, row]));

  const materialRefs = (label: string, refs: string[]) => (
    <div className="context-line">
      <span>{label}</span>
      {refs.length ? (
        <ul className="check-list">
          {refs.map((ref) => {
            const asset = assets.find((item) => item.ref === ref || `${item.record_type}://${item.id}` === ref);
            return (
              <li key={ref} className="breakable">
                {asset ? (
                  <button
                    className="text-button"
                    onClick={() => {
                      onClose();
                      onOpenAsset(asset);
                    }}
                  >
                    {assetTitle(asset)}
                  </button>
                ) : (
                  <span>{ref}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <strong>—</strong>
      )}
    </div>
  );

  return (
    <DetailDrawer title={tr(locale, "业务运行详情")} eyebrow={tr(locale, "业务运行")} className="run-detail-drawer" contentClassName="run-detail-content" onClose={onClose}>
      {recovery && <div className="context-line">
        <span>{tr(locale, "业务恢复")}</span><strong>{runRecoveryLabel(recovery, locale)}</strong>
      </div>}
      {onOpenLinkedRun && recovery?.replacementRunId && <button type="button" className="text-button"
        onClick={() => onOpenLinkedRun(recovery.replacementRunId!)}>{tr(locale, "查看恢复运行")}</button>}
      <div className="context-line">
        <span>{recovery ? tr(locale, "本次执行状态") : tr(locale, "状态")}</span>
        <strong>{statusLabel(latest.status, locale)}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "运行标识")}</span>
        <strong className="breakable">{latest.id}</strong>
      </div>
      <ResourceLineage id={"run:" + latest.id} businessId={latest.businessSystemId} locale={locale} />
      <div className="context-line">
        <span>{tr(locale, "触发方式")}</span>
        <strong>{runTriggerLabel(latest.trigger, locale)}</strong>
      </div>
      <div className="passive-card-actions">
        <AskForemanButton
          label={tr(locale, "引用该运行向厂长提问")}
          reference={{
            kind: "run",
            id: latest.id,
            label: tr(locale, "运行 {0}", latest.id),
            summary: tr(locale, "状态 {0}", statusLabel(latest.status, locale)),
            businessSystemId: latest.businessSystemId,
          }}
          onAsk={onAskForeman}
        />
      </div>
      {error && (
        <div role="status" className="context-note">
          {error}
          <button className="text-button" onClick={() => void refresh(true)}>
            {t(locale, "recycleRetry")}
          </button>
        </div>
      )}
      {loading && <LoadingIndicator label={tr(locale, "正在读取运行详情…")} />}
      <RunWorkLog key={run.id} systemId={businessSystemId} runId={run.id} units={latest.units ?? []} active={["queued", "running"].includes(latest.status)} />
      {latest.units?.map((unit) => {
        const waiting = unit.status === "waiting_resources";
        const canShowWait = waiting || unit.status === "failed" || unit.status === "blocked";
        const unitDiagnosis = unitDiagnoses.get(unit.id);
        const matchesAttempt = unitDiagnosis?.attempt === undefined || unit.attempt === undefined || unitDiagnosis.attempt === unit.attempt;
        const wait = canShowWait && matchesAttempt ? unitDiagnosis?.wait : undefined;
        const evidence = canShowWait && matchesAttempt ? unitDiagnosis?.evidence : undefined;
        const failure = evidence?.lastFailure;
        const waitsForForeman = waiting && (unit.error === "waiting-foreman-action" || wait?.code === "waiting-foreman-action");
        const unitKind = wait?.unitKind === "operator" || unitDiagnosis?.frozenPrimaryMachineId || unit.unitId.endsWith(":operator") ? "Operator"
          : wait?.unitKind === "machine" || unit.unitId.endsWith(":machine") ? "Machine" : tr(locale, "业务工位");
        const activity = waitsForForeman ? tr(locale, "等待厂长处理")
          : unit.status === "running" ? tr(locale, "正在执行") : unit.status === "queued" ? tr(locale, "等待调度")
            : statusLabel(unit.status, locale);
        const history = unitDiagnosis?.dispatchHistory ?? [];
        const actions = wait?.actions ?? [];
        const waitSummary = actions[0]?.summary;
        const waitReason = actions[0] && waitActionReason(actions[0], locale);
        const open = openUnits[unit.id] ?? (waiting || Boolean(unit.error) || unit.status === "running");
        return (
          <details key={unit.id} className="run-unit-card" open={open}>
            <summary onClick={(event) => {
              event.preventDefault();
              setOpenUnits((current) => ({ ...current, [unit.id]: !open }));
            }}>
              <span className="run-unit-heading">
                <strong>{unitKind}</strong>
                <small>{unit.unitId}</small>
              </span>
              <span className={`status-badge ${unit.status === "completed" ? "good" : unit.status === "failed" || unit.status === "blocked" ? "bad" : "warn"}`}>{activity}</span>
            </summary>
            <div className="context-line">
              <span>{tr(locale, "工位状态")}</span>
              <strong>{activity}</strong>
            </div>
            {unitDiagnosis?.frozenPrimaryMachineId && <div className="context-line">
              <span>{tr(locale, "本次运行的主 Machine")}</span><strong className="breakable">{unitDiagnosis.frozenPrimaryMachineId}</strong>
            </div>}
            {unitDiagnosis?.currentPrimaryMachineId && unitDiagnosis.currentPrimaryMachineId !== unitDiagnosis.frozenPrimaryMachineId &&
              <div className="context-line"><span>{tr(locale, "当前主 Machine")}</span><strong className="breakable">{unitDiagnosis.currentPrimaryMachineId}</strong></div>}
            {unitDiagnosis?.replacementRunId && <div className="context-line">
              <span>{tr(locale, "重建后的运行")}</span><strong className="breakable">{unitDiagnosis.replacementRunId}</strong>
            </div>}
            {unitDiagnosis?.rebuiltFrom && <div className="context-line">
              <span>{tr(locale, "原运行")}</span><strong className="breakable">{unitDiagnosis.rebuiltFrom}</strong>
            </div>}
            {unitDiagnosis?.frozenDesign && <RunDesign summary={unitDiagnosis.frozenDesign} />}
            {unit.sessionId && (
              <div className="context-line">
                <span>{tr(locale, "运行会话")}</span>
                <strong className="breakable">{unit.sessionId}</strong>
              </div>
            )}
            {history.length > 0 && <details className="run-dispatch-history">
              <summary>{tr(locale, "调度记录 ·")} {itemCount(locale, history.length)}</summary>
              <ul className="check-list">{history.map(fact => <li key={fact.seq ?? `fault-${fact.attempt}`}>
                {fact.attempt ? tr(locale, "第 {0} 次 ·", fact.attempt) : ""}
                {fact.type === "factory.fault" ? ({ resolved: tr(locale, "已验证恢复"), queued: tr(locale, "待厂长处理"), diagnosing: tr(locale, "正在诊断"), repair_recorded: tr(locale, "已执行修复，等待验证"),
                  verifying: tr(locale, "正在验证业务结果"), awaiting_evidence: tr(locale, "等待新证据"), open: tr(locale, "待验证恢复"), waiting_human: tr(locale, "等待人工输入"), cancelled: tr(locale, "已取消") }[fact.phase ?? fact.status ?? ""] ?? statusLabel(fact.status, locale, ""))
                  : fact.type === "operator.harness.opened" ? tr(locale, "会话已启动 · {0}", fact.officialSessionId ?? "")
                  : fact.type === "operator.credential.checked" ? tr(locale, "模型凭据委派 · {0}", ({ authorized: tr(locale, "已授权"), revoked: tr(locale, "已撤销"), unavailable: tr(locale, "不可用") })[fact.credentialGrant ?? ""] ?? tr(locale, "未知"))
                  : [fact.requestedRuntime, fact.selectedProfileId === null ? tr(locale, "无匹配 profile") : fact.selectedProfileId,
                    fact.effectiveModel, fact.reason && foremanReasonLabel(fact.reason, locale)].filter(Boolean).join(" · ")}
              </li>)}</ul>
            </details>}
            {wait && <RunWaitEvidence wait={wait} systemId={businessSystemId} runId={run.id} unitRunId={unit.id}
              attempt={unitDiagnosis?.attempt} locale={locale} onRefresh={() => setDiagnosisRevision((value) => value + 1)} />}
            {canShowWait && diagnosisError && (
              <div className="context-note breakable">{tr(locale, "无法读取等待详情 ·")} {diagnosisError}</div>
            )}
            {waitsForForeman && !actions.length && !diagnosisError && (
              <div className="context-note">
                {diagnosis ? tr(locale, "当前工位等待厂长处理，暂无等待请求或回执记录。") : tr(locale, "正在读取厂长处理记录…")}
              </div>
            )}
            {failure && <div className="context-note breakable">
              <strong>{tr(locale, "最近失败的工具调用")}</strong>
              {failure.name && <div>{failure.name}</div>}
              {failure.output != null && <div>{typeof failure.output === "string" ? failure.output : JSON.stringify(failure.output)}</div>}
              {failure.exitCode != null && <small>{tr(locale, "退出码")} {failure.exitCode}</small>}
            </div>}
            {evidence?.risks?.map(risk => <div className="context-note" key={risk}>{risk}</div>)}
            {unit.error && !waitsForForeman && (
              <div className="context-note breakable">
                {unit.error === operatorHarnessMismatch ? describeOperatorHarnessMismatch(undefined, undefined, locale) : unit.error}
              </div>
            )}
            {materialRefs(tr(locale, "输入"), unit.inputs)}
            {materialRefs(tr(locale, "产物"), unit.outputs)}
            <div className="passive-card-actions">
              <AskForemanButton
                label={tr(locale, "让厂长排查此工位")}
                reference={{
                  kind: "unit_run",
                  id: unit.id,
                  label: tr(locale, "工位 {0}", unit.unitId),
                  summary: [activity, waitSummary, runWaitText(waitReason, locale) ?? (!waitsForForeman ? unit.error : undefined)].filter(Boolean).join(" · "),
                  businessSystemId: latest.businessSystemId,
                }}
                onAsk={onAskForeman}
              />
            </div>
          </details>
        );
      })}
    </DetailDrawer>
  );
}

type JsonPreviewState = { status: "idle" | "loading" | "ready" | "error"; value?: unknown; message?: string };

function jsonPreviewText(value: unknown, locale = documentLocale()): string {
  if (value === null || value === undefined) return tr(locale, "空");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return tr(locale, "无法显示");
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function jsonPreviewFile(asset: AssetRecord, locale = documentLocale()): NonNullable<AssetRecord["files"]>[number] | undefined {
  return asset.files?.find((file, index) => {
    const name = assetFileName(file, index, locale);
    const mediaType = assetFileMediaType(file) ?? MEDIA_TYPE_BY_EXTENSION[fileExtension(name)];
    return mediaType === "application/json" || fileExtension(name) === "json";
  });
}

function JsonInputPreview({ asset }: { asset: AssetRecord }): ReactElement {
  const locale = useLocale();
  const [state, setState] = useState<JsonPreviewState>({ status: "idle" });
  const file = jsonPreviewFile(asset, locale);
  useEffect(() => {
    if (!file?.download || !artifactFileDownload.test(file.download)) {
      setState({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    setState({ status: "loading" });
    void fetchAssetFile(file.download)
      .then((blob) => blob.text())
      .then((text) => {
        if (controller.signal.aborted) return;
        try {
          setState({ status: "ready", value: JSON.parse(text) });
        } catch {
          setState({ status: "error", message: tr(locale, "JSON 内容无法解析") });
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setState({ status: "error", message: cause instanceof Error ? cause.message : tr(locale, "JSON 读取失败") });
      });
    return () => controller.abort();
  }, [file?.download]);

  if (!file) return <div className="material-preview-note">{tr(locale, "未发现 JSON 文件")}</div>;
  if (!file.download || !artifactFileDownload.test(file.download)) return <div className="material-preview-note">{tr(locale, "JSON 文件尚未提供可读取地址")}</div>;
  if (state.status === "loading") return <LoadingIndicator label={tr(locale, "正在读取结构化字段…")} />;
  if (state.status === "error") return <div className="material-preview-note bad">{state.message}</div>;
  if (state.status !== "ready") return <div className="material-preview-note">{tr(locale, "等待读取结构化字段")}</div>;

  const value = state.value;
  if (Array.isArray(value) && value.every(isJsonObject)) {
    const rows = value.slice(0, 8);
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 8);
    return (
      <div className="material-json-preview">
        <div className="material-preview-caption">{tr(locale, "JSON 表格 · {0} 条记录", value.length)}</div>
        <div className="material-json-table-wrap">
          <table className="material-json-table">
            <thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead>
            <tbody>
              {rows.map((row, index) => <tr key={index}>{columns.map((column) => <td key={column}>{jsonPreviewText(row[column], locale)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
        {value.length > rows.length && <small className="material-preview-note">{tr(locale, "仅显示前")} {rows.length} {tr(locale, "条，打开物料可查看完整内容。")}</small>}
      </div>
    );
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value).slice(0, 12);
    return (
      <div className="material-json-preview">
        <div className="material-preview-caption">{tr(locale, "JSON 字段 · {0} 项", Object.keys(value).length)}</div>
        <div className="material-json-fields">
          {entries.map(([key, item]) => <div key={key}><span>{key}</span><strong>{jsonPreviewText(item, locale)}</strong></div>)}
        </div>
        {Object.keys(value).length > entries.length && <small className="material-preview-note">{tr(locale, "仅显示前")} {entries.length} {tr(locale, "项，打开物料可查看完整内容。")}</small>}
      </div>
    );
  }
  return <pre className="material-json-value">{jsonPreviewText(value, locale)}</pre>;
}

function MaterialInputCard({
  asset,
  inputRef,
  disabled,
  selected,
  onToggle,
  onOpenAsset,
  onAskForeman,
}: {
  asset: AssetRecord;
  inputRef: string;
  disabled: boolean;
  selected: boolean;
  onToggle: (selected: boolean) => void;
  onOpenAsset: (asset: AssetRecord) => void;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement {
  const locale = useLocale();
  const jsonFile = jsonPreviewFile(asset, locale);
  const fileNames = (asset.files ?? []).slice(0, 4).map((file, index) => assetFileName(file, index, locale));
  return (
    <article className={`material-input-card ${selected ? "is-selected" : ""}`}>
      <div className="material-input-card-head">
        <label className="material-input-select">
          <input type="checkbox" disabled={disabled} checked={selected} onChange={(event) => onToggle(event.target.checked)} />
          <span>
            <strong>{assetTitle(asset)}</strong>
            <small>{asset.type} · {inputRef}</small>
          </span>
        </label>
        {selected && <span className="status-badge good">{tr(locale, "本次运行已选")}</span>}
      </div>
      <p className="material-input-summary">{display(asset.summary || asset.description, tr(locale, "暂无物料说明"))}</p>
      <div className="material-input-meta">
        <span>{jsonFile ? tr(locale, "JSON 结构化物料") : tr(locale, "文件物料")}</span>
        <span>{fileNames.length ? fileNames.join(" · ") : tr(locale, "无文件附件")}</span>
      </div>
      {jsonFile && <JsonInputPreview asset={asset} />}
      <div className="material-input-actions">
        <button type="button" className="text-button" onClick={() => onOpenAsset(asset)}>{tr(locale, "查看物料")}</button>
        <AskForemanButton
          label={tr(locale, "引用给 Foreman")}
          reference={{ kind: "material", id: asset.ref ?? inputRef, label: assetTitle(asset), summary: display(asset.summary || asset.description, tr(locale, "输入物料")), businessSystemId: asset.business_system_id, projectId: asset.project_id }}
          onAsk={onAskForeman}
        />
      </div>
    </article>
  );
}

function BusinessRunsPanel({
  businessSystemId,
  locale,
  inputParameters,
  revision,
  upstreamRevision,
  inputAssetRevision,
  bootstrap,
  onOpenAsset,
  onAskForeman,
}: {
  businessSystemId: string;
  locale: Locale;
  inputParameters?: BusinessRunParameter[];
  revision: number;
  upstreamRevision: number;
  inputAssetRevision: number;
  bootstrap: Bootstrap;
  onOpenAsset: (asset: AssetRecord) => void;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement {
  const [runs, setRuns] = useState<BusinessRunSummary[]>([]);
  const [continuations, setContinuations] = useState<FactoryContinuation[]>([]);
  const [continuationError, setContinuationError] = useState(false);
  const [resumeSource, setResumeSource] = useState<string>();
  const inputPanel = useRef<HTMLDivElement>(null);
  const pendingSource = continuations.find(item => item.sourceRunId === resumeSource && item.status === "waiting_inputs");
  const [runCount, setRunCount] = useState(0);
  const [pinnedRun, setPinnedRun] = useState<BusinessRunSummary>();
  const [openRunId, setOpenRunId] = useState<string>();
  const [selectedInputs, setSelectedInputs] = useState<string[]>([]);
  const [upstream, setUpstream] = useState<{
    revision: number;
    items: RunInputCandidate[];
    rawInputs: AssetRecord[];
    selected: string[];
    selectionCleared?: boolean;
    error?: string;
  }>();
  const [upstreamOpen, setUpstreamOpen] = useState(false);
  const [upstreamReload, setUpstreamReload] = useState(0);
  const [parameterValues, setParameterValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [expanded, setExpanded] = useState(true);
  const [creatingMode, setCreatingMode] = useState<BusinessRunMode | null>(null);
  const [busyRunAction, setBusyRunAction] = useState<{ id: string; action: "dispatch" | "pause" | "resume" | "cancel" | "retry" } | null>(null);
  const runsRequest = useRef<AbortController | null>(null);
  const materials = useMemo(() => (upstream?.rawInputs ?? []).map((asset) => ({
    ...asset,
    inputRef: `material://${asset.id}`,
  })), [upstream?.rawInputs]);
  const currentUpstream = upstream?.revision === upstreamRevision ? upstream : undefined;
  const selectedUpstream = currentUpstream?.selected ?? [];
  const checkingSelectedUpstream = !currentUpstream && Boolean(upstream?.selected.length);

  useEffect(() => {
    const valid = new Set(materials.map(({ inputRef }) => inputRef));
    setSelectedInputs((current) => current.every((ref) => valid.has(ref)) ? current : current.filter((ref) => valid.has(ref)));
  }, [materials]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const refreshUpstream = async () => {
      try {
        const { items, raw_inputs: rawInputs } = await getRunInputCandidates(businessSystemId, controller.signal);
        if (controller.signal.aborted) return;
        const valid = new Set(items.map(({ ref }) => ref));
        setUpstream((previous) => {
          const selected = previous?.revision === upstreamRevision ? previous.selected.filter((ref) => valid.has(ref)) : [];
          return {
            revision: upstreamRevision,
            items,
            rawInputs,
            selected,
            selectionCleared: previous?.selectionCleared || (previous?.selected.length ?? 0) > selected.length,
          };
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        setUpstream((previous) => previous?.revision === upstreamRevision && !previous.error ? previous : {
          revision: upstreamRevision,
          items: [],
          rawInputs: previous?.rawInputs ?? [],
          selected: [],
          selectionCleared: previous?.selectionCleared || Boolean(previous?.selected.length),
          error: error instanceof Error ? error.message : tr(locale, "无法读取上游产物"),
        });
      } finally {
        // Upstream asset events belong to their own workareas.
        if (upstreamOpen && !controller.signal.aborted) timer = window.setTimeout(() => void refreshUpstream(), 10_000);
      }
    };
    void refreshUpstream();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [businessSystemId, inputAssetRevision, upstreamRevision, upstreamOpen, upstreamReload]);

  const refresh = useCallback(
    async (replaceRequest = false) => {
      if (runsRequest.current && !replaceRequest) return;
      runsRequest.current?.abort();
      const controller = new AbortController();
      const { signal } = controller;
      runsRequest.current = controller;
      try {
        const [next, links] = await Promise.all([
          getRecentBusinessRuns(businessSystemId, openRunId, signal),
          getFactoryContinuations(businessSystemId, signal).catch(error => error instanceof ApiError && error.status === 403 ? { items: [] } : undefined),
        ]);
        if (!signal.aborted) {
          setContinuationError(!links);
          if (links) setContinuations(links.items);
          setRuns(next.items);
          setRunCount(next.total);
          setPinnedRun(next.pinned);
          setLoadError("");
        }
      } catch (error) {
        if (!signal.aborted) setLoadError(error instanceof Error ? error.message : tr(locale, "运行状态读取失败"));
      } finally {
        if (runsRequest.current === controller) {
          runsRequest.current = null;
          setLoading(false);
        }
      }
    },
    [businessSystemId, openRunId],
  );

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => {
      window.clearInterval(timer);
      runsRequest.current?.abort();
      runsRequest.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(true), 80);
    return () => window.clearTimeout(timer);
  }, [refresh, revision]);

  const runAction = async (action: "dispatch" | "pause" | "resume" | "cancel" | "retry", run: BusinessRunSummary) => {
    if (busyRunAction) return;
    setBusyRunAction({ id: run.id, action });
    setMessage("");
    try {
      if (action === "dispatch") await dispatchBusinessRun(run.id);
      else if (action === "pause") await pauseBusinessRun(run.id);
      else if (action === "resume") await resumeBusinessRun(run.id);
      else if (action === "cancel") await cancelBusinessRun(run.id);
      else await retryBusinessRun(run.id);
      setMessage(action === "retry" ? tr(locale, "重试已提交，正在重新派发运行。") : action === "pause" ? tr(locale, "会话已暂停，可从当前会话继续。") : action === "resume" ? tr(locale, "会话已继续，正在恢复当前会话。") : tr(locale, "操作已提交。"));
      void refresh(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "运行操作失败"));
    } finally {
      setBusyRunAction(null);
    }
  };

  const create = async (mode: BusinessRunMode) => {
    if (creatingMode || checkingSelectedUpstream) return;
    if (resumeSource && (mode !== "start" || !pendingSource)) return;
    setCreatingMode(mode);
    setMessage("");
    setExpanded(true);
    try {
      const inputs = selectedInputs.filter((ref) => materials.some(({ inputRef }) => inputRef === ref));
      const parameters = readBusinessRunParameters(inputParameters ?? [], parameterValues, inputs.length > 0 || Boolean(resumeSource && selectedUpstream.length));
      await createBusinessRun(businessSystemId, {
        mode,
        continuation: resumeSource ? { sourceRunId: resumeSource } : undefined,
        parameters,
        rawInputs: inputs.length ? inputs : undefined,
        upstreamInputs: selectedUpstream.length ? selectedUpstream : undefined,
      });
      setSelectedInputs([]);
      setResumeSource(undefined);
      setUpstream((current) => current && { ...current, selected: [], selectionCleared: false });
      setParameterValues({});
      await refresh(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const code = (error.payload as { code?: string } | null)?.code;
        if (code === "FACTORY_CONTINUATION_CHANGED") {
          await refresh(true);
          setMessage(t(locale, "factoryJoinChanged"));
          return;
        } else if (code === "UPSTREAM_INPUT_UNAVAILABLE") {
          setUpstream((current) => current && { ...current, revision: -1 });
          setUpstreamReload((current) => current + 1);
        } else if (code === "RAW_INPUT_UNAVAILABLE") {
          setUpstream((current) => current && { ...current, rawInputs: [] });
          setUpstreamReload((current) => current + 1);
        }
      }
      setMessage(error instanceof Error ? error.message : tr(locale, "无法创建运行"));
    } finally {
      setCreatingMode(null);
    }
  };

  const improvements = (bootstrap.improvements ?? []).filter((item) => item.businessSystemId === businessSystemId).slice(-4).reverse();
  const revisions = (bootstrap.runtime_revisions ?? []).filter((item) => item.businessSystemId === businessSystemId).slice(-4).reverse();
  const controls = (bootstrap.runtime_controls ?? []).filter((item) => item.businessSystemId === businessSystemId).slice(-4).reverse();
  const signals = (bootstrap.operator_signals ?? []).filter((item) => !item.internal && item.businessSystemId === businessSystemId).slice(-5).reverse();
  const openRun = runs.find(({ id }) => id === openRunId) ?? (pinnedRun?.id === openRunId ? pinnedRun : undefined);
  const launchDisabled = creatingMode !== null || checkingSelectedUpstream;
  const launchActions = resumeSource ? (
    <div className="compose-actions business-run-launch">
      <small className="business-run-id" title={resumeSource}>
        {pendingSource ? `${t(locale, "factoryJoinSource")} · ${resumeSource}` : t(locale, "factoryJoinChanged")}
      </small>
      <button type="button" className="secondary-button" disabled={creatingMode !== null} onClick={() => { setResumeSource(undefined); setMessage(""); }}>
        {t(locale, "factoryJoinCancel")}
      </button>
      <button type="button" className="primary-button" disabled={launchDisabled || !pendingSource} onClick={() => void create("start")}>
        {t(locale, creatingMode ? "factoryJoinResuming" : "factoryJoinResume")}
      </button>
    </div>
  ) : (
    <div className="compose-actions business-run-launch">
      <button type="button" className="secondary-button" title={tr(locale, "仅运行当前生产单元")} onClick={() => void create("debug")} disabled={launchDisabled}>
        {creatingMode === "debug" ? tr(locale, "调试中…") : tr(locale, "调试")}
      </button>
      <button type="button" className="primary-button" title={tr(locale, "当前生产单元成功完成后启动下游")} onClick={() => void create("start")} disabled={launchDisabled}>
        {creatingMode === "start" ? tr(locale, "启动中…") : tr(locale, "启动")}
      </button>
    </div>
  );

  return (
    <section className={`panel business-runs-panel ${expanded ? "is-expanded" : "is-collapsed"}`}>
      <div className="panel-head">
        <div className="compose-actions">
          <h2>{tr(locale, "业务运行")}{!loading && `（${runCount}）`}</h2>
          <button type="button" className="text-button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? tr(locale, "收起控制台 ▾") : tr(locale, "展开控制台 ▴")}
          </button>
          {!expanded && launchActions}
        </div>
      </div>

      {expanded && (
        <div className="business-run-console has-setup">
          <div className="business-run-setup" role="region" aria-label={tr(locale, "运行输入")} tabIndex={0} ref={inputPanel}>
            {inputParameters && inputParameters.length > 0 && (
              <BusinessRunParameters
                fields={inputParameters}
                values={parameterValues}
                disabled={creatingMode !== null}
                onChange={(key, value) => {
                  setParameterValues((current) => ({ ...current, [key]: value }));
                  setMessage("");
                }}
              />
            )}
            {launchActions}
            {materials.length > 0 && (
              <details className="detail-collapse business-run-inputs">
                <summary>{tr(locale, "选择输入物料")}{selectedInputs.length ? tr(locale, "· 已选 {0} 项", selectedInputs.length) : ""}</summary>
                <div className="material-input-list">
                  {materials.map((asset) => (
                    <MaterialInputCard
                      key={asset.id}
                      asset={asset}
                      inputRef={asset.inputRef}
                      disabled={creatingMode !== null}
                      selected={selectedInputs.includes(asset.inputRef)}
                      onToggle={(checked) => setSelectedInputs((current) => checked ? [...current, asset.inputRef] : current.filter((value) => value !== asset.inputRef))}
                      onOpenAsset={onOpenAsset}
                      onAskForeman={onAskForeman}
                    />
                  ))}
                </div>
              </details>
            )}
            <details className="detail-collapse business-run-inputs" open={upstreamOpen} onToggle={(event) => setUpstreamOpen(event.currentTarget.open)}>
              <summary>{tr(locale, "上游产物")}{selectedUpstream.length ? tr(locale, "· 已选 {0} 项", selectedUpstream.length) : ""}</summary>
              {upstreamOpen && (
                currentUpstream?.error ? (
                  <div className="context-note" role="status">
                    {currentUpstream.error}{" "}
                    <button type="button" className="text-button" onClick={() => setUpstreamReload((current) => current + 1)}>{t(locale, "recycleRetry")}</button>
                  </div>
                ) : !currentUpstream ? (
                  <LoadingIndicator label={tr(locale, "正在读取上游产物…")} />
                ) : currentUpstream.items.length ? (
                  <div className="material-input-list">
                    {currentUpstream.items.map((item) => {
                      const checked = selectedUpstream.includes(item.ref);
                      return (
                        <article key={item.ref} className={`material-input-card${checked ? " is-selected" : ""}`}>
                          <label className="material-input-select">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={creatingMode !== null}
                              onChange={(event) => {
                                const nextChecked = event.currentTarget.checked;
                                setUpstream((current) => current?.revision === upstreamRevision ? {
                                  ...current,
                                  selected: nextChecked ? [...current.selected, item.ref] : current.selected.filter((ref) => ref !== item.ref),
                                  selectionCleared: false,
                                } : current);
                              }}
                            />
                            <span>
                              <strong title={item.title}>{item.title}</strong>
                              <small>{item.source_system_name} · {item.kind}</small>
                            </span>
                          </label>
                          <div className="material-input-actions">
                            <button type="button" className="text-button" onClick={() => onOpenAsset(item.asset)}>{tr(locale, "查看产物")}</button>
                            <AskForemanButton
                              compact
                              reference={{ kind: item.record_type, id: item.ref, label: item.title, summary: item.kind, businessSystemId: item.source_system_id, projectId: item.asset.project_id }}
                              onAsk={onAskForeman}
                            />
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <p className="context-note">{tr(locale, "暂无可用的上游产物。")}</p>
                )
              )}
            </details>
            {currentUpstream?.selectionCleared && <p className="context-note" role="status">{tr(locale, "上游产物已变化，请重新确认选择。")}</p>}
          </div>
          <div className="business-runs-content" role="region" aria-label={tr(locale, "业务运行记录")} tabIndex={0}>
            {loading && <LoadingIndicator label={tr(locale, "正在读取运行记录…")} />}
            {(message || loadError) && (
              <div className="context-note" role="status">
                {message || loadError}
              </div>
            )}
            {continuationError && <p className="context-note" role="status">{t(locale, "factoryJoinError")}</p>}
            <FactoryRunRecords items={continuations} locale={locale}
              disabled={Boolean(resumeSource || creatingMode)} onSelect={item => {
                setResumeSource(item.sourceRunId);
                setMessage("");
                const panel = inputPanel.current;
                if (panel) {
                  panel.scrollTop = 0;
                  (panel.querySelector<HTMLElement>(".business-run-parameters input, .business-run-parameters select") ?? panel).focus();
                }
              }} />
            {runs.length === 0 && !loading && !continuations.some(item => item.status === "waiting_inputs") ? (
              <EmptyState text={tr(locale, "当前生产单元还没有运行记录。")} />
            ) : (
              <div className="business-run-list">
                {runs
                  .slice(-8)
                  .reverse()
                  .map((run) => {
                    const active = run.status === "queued" || run.status === "running";
                    const recovery = run.recovery;
                    const label = recovery ? runRecoveryLabel(recovery, locale) : statusLabel(run.status, locale);
                    const tone = recovery ? recovery.phase === "verified" ? "good" : recovery.phase === "unresolved" ? "bad" : "warn"
                      : run.status === "completed" ? "good" : run.status === "failed" ? "bad" : "warn";
                    const mode = run.metadata?.factoryMode;
                    const modeLabel = mode === "debug" ? tr(locale, "调试") : mode === "start" ? tr(locale, "启动") : undefined;
                    const initiatedAt = run.createdAt ? new Date(run.createdAt) : undefined;
                    const mismatchedUnits = run.units?.filter(({ error }) => error === operatorHarnessMismatch) ?? [];
                    return (
                      <article className="business-run-card" key={run.id}>
                        <div className="business-run-card-head">
                          <strong>{modeLabel ? `${modeLabel} · ${label}` : label}</strong>
                          {run.units && (
                            <span className={`status-badge ${tone}`}>
                              {tr(locale, "{0} 个单元", run.units.length)}
                            </span>
                          )}
                        </div>
                        {initiatedAt && !Number.isNaN(initiatedAt.getTime()) && (
                          <time className="business-run-time" dateTime={run.createdAt}>
                            {tr(locale, "发起时间")} {initiatedAt.toLocaleString(locale, {
                              year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
                            })}
                          </time>
                        )}
                        <small className="business-run-id" title={run.id}>{run.id}</small>
                        {mismatchedUnits.length > 0 && (
                          <small className="breakable">
                            {describeOperatorHarnessMismatch(undefined, undefined, locale)} {mismatchedUnits.map(({ unitId }) => unitId).join("、")}
                          </small>
                        )}
                        <div className="business-run-actions">
                          <button type="button" className="text-button" onClick={() => setOpenRunId(run.id)}>
                            {tr(locale, "详情")}
                          </button>
                          {run.status === "queued" && (
                            <button type="button" className="text-button" disabled={busyRunAction !== null} onClick={() => void runAction("dispatch", run)}>
                              {busyRunAction?.id === run.id && busyRunAction.action === "dispatch" ? tr(locale, "派发中…") : tr(locale, "派发")}
                            </button>
                          )}
                          {active && (
                            <button type="button" className="text-button" disabled={busyRunAction !== null} onClick={() => void runAction("pause", run)}>
                              {busyRunAction?.id === run.id && busyRunAction.action === "pause" ? tr(locale, "暂停中…") : tr(locale, "暂停")}
                            </button>
                          )}
                          {(run.status === "queued" || run.status === "running" || run.status === "paused") && (
                            <button type="button" className="text-button" disabled={busyRunAction !== null} onClick={() => void runAction("cancel", run)}>
                              {busyRunAction?.id === run.id && busyRunAction.action === "cancel" ? t(locale, "scheduledPatrolCancelling") : t(locale, "recycleCancel")}
                            </button>
                          )}
                          {run.status === "paused" && (
                            <button type="button" className="text-button" disabled={busyRunAction !== null} onClick={() => void runAction("resume", run)}>
                              {busyRunAction?.id === run.id && busyRunAction.action === "resume" ? tr(locale, "继续中…") : tr(locale, "继续会话")}
                            </button>
                          )}
                          {recovery?.replacementRunId && (
                            <button type="button" className="text-button" onClick={() => setOpenRunId(recovery.replacementRunId)}>{tr(locale, "查看恢复运行")}</button>
                          )}
                          {run.status === "failed" && (!recovery || recovery.phase === "cancelled" || recovery.phase === "unresolved") && (
                            <button type="button" className="text-button" disabled={busyRunAction !== null} onClick={() => void runAction("retry", run)}>
                              {busyRunAction?.id === run.id && busyRunAction.action === "retry" ? tr(locale, "重试中…") : t(locale, "recycleRetry")}
                            </button>
                          )}
                          <AskForemanButton
                            compact
                            label={tr(locale, "引用该运行向厂长提问")}
                            reference={{
                              kind: "run",
                              id: run.id,
                              label: tr(locale, "运行 {0}", run.id),
                              summary: tr(locale, "状态 {0}", label),
                              businessSystemId,
                            }}
                            onAsk={onAskForeman}
                          />
                        </div>
                      </article>
                    );
                  })}
              </div>
            )}
            {openRun && (
              createPortal(
                <BusinessRunDetails
                  key={openRun.id}
                  businessSystemId={businessSystemId}
                  run={openRun}
                  revision={revision}
                  locale={locale}
                  assets={bootstrap.assets}
                  onOpenAsset={onOpenAsset}
                  onAskForeman={onAskForeman}
                  onClose={() => setOpenRunId(undefined)}
                />,
                document.body,
              )
            )}
            {(improvements.length > 0 || revisions.length > 0 || controls.length > 0 || signals.length > 0) && (
              <div className="runtime-observation">
                <div className="panel-head">
                  <h3>{tr(locale, "产线调整")}</h3>
                </div>
                <div className="runtime-groups">
                  {improvements.length > 0 && (
                    <div className="runtime-group">
                      <strong>{tr(locale, "产物反馈")}</strong>
                      {improvements.map((item) => (
                        <div className="runtime-row" key={item.id}>
                          <span>{item.feedback}</span>
                          <small>
                            {item.decision ? t(locale, "foremanDecision").replace("{decision}", improvementDecisionLabel(item.decision, locale))
                              : t(locale, "foremanDecisionPending")} · {statusLabel(item.status, locale)}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}
                  {revisions.length > 0 && (
                    <div className="runtime-group">
                        <strong>{tr(locale, "机器与 Operator 调整")}</strong>
                      {revisions.map((item) => (
                        <div className="runtime-row" key={item.id}>
                          <span>
                            {item.targetKind === "machine" ? tr(locale, "机器") : "Operator"} · {item.patchSummary}
                          </span>
                          <small>{item.status === "active" ? (tr(locale, "已生效")) : statusLabel(item.status, locale)}</small>
                        </div>
                      ))}
                    </div>
                  )}
                  {controls.length > 0 && (
                    <div className="runtime-group">
                      <strong>{tr(locale, "运行控制")}</strong>
                      {controls.map((item) => (
                        <div className="runtime-row" key={item.id}>
                          <span>
                            {item.kind === "restart" ? tr(locale, "重启") : tr(locale, "热补丁")} · {item.targetKind === "machine" ? "Machine" : "Operator"}
                          </span>
                          <small>
                            {item.scope === "future" ? tr(locale, "后续运行") : item.scope === "queued" ? tr(locale, "排队中的运行") : item.scope === "running" ? tr(locale, "当前运行") : item.scope} · {statusLabel(item.status, locale)}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}
                  {signals.length > 0 && (
                    <div className="runtime-group">
                      <strong>{tr(locale, "Operator 信号")}</strong>
                      {signals.map((item) => (
                        <div className="runtime-row" key={item.id}>
                          <span>{item.summary}</span>
                          <small>
                            {item.severity === "blocking" ? tr(locale, "阻塞") : item.severity === "error" ? tr(locale, "错误") : item.severity === "warning" ? tr(locale, "警告") : tr(locale, "提示")} · {statusLabel(item.status, locale)}
                            {item.requiredResource ? tr(locale, "· 需要 {0}", item.requiredResource) : ""}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function NodeDetail({
  node,
  graph,
  bootstrap,
  locale,
  onOpenAsset,
  onConfigureOperator,
  onBindingSaved,
  onAskForeman,
  onUpdateWorkarea,
  onDeleteWorkarea,
  onClose,
}: {
  node: GraphNode;
  graph: Graph;
  bootstrap: Bootstrap;
  locale: Locale;
  onOpenAsset: (asset: AssetRecord) => void;
  onConfigureOperator: (runtime?: string) => void;
  onBindingSaved: (unitId: string, binding: OperatorBindingView) => void;
  onAskForeman: (ref: ContextReference) => void;
  onUpdateWorkarea: (systemId: string, patch: { status?: "active" | "disabled" | "archived"; hidden?: boolean }) => Promise<void>;
  onDeleteWorkarea: (systemId: string, confirmation: string, deleteScope: WorkareaDeletionScope) => Promise<void>;
  onClose: () => void;
}): ReactElement {
  const metadata = node.metadata ?? {};
  const operator = node.type === "operator";
  const machine = node.type === "machine";
  const harness = display(metadata.harness, "");
  const profile = (bootstrap.harness_profiles ?? []).find((item) => item.role === "operator" && item.runtime === harness);
  const internalSteps = Array.isArray(metadata.internal_steps)
    ? metadata.internal_steps.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    : [];
  const businessSystemId = node.type === "workarea" ? node.id : node.operatorBinding?.businessSystemId ?? node.group;
  const referenceSystemId = node.type === "workarea"
    ? (metadata.line ? undefined : node.id)
    : node.operatorBinding?.businessSystemId ?? (graph.scope === "workarea" && !graph.metadata?.line ? graph.id : undefined);
  const workareaStatus = node.type === "workarea" ? String(metadata.workarea_status ?? node.status ?? "active") : "active";
  const workareaHidden = node.type === "workarea" && metadata.hidden === true;
  const scriptMetadata = operator && metadata.operator_mode === "script" && metadata.script && typeof metadata.script === "object" && !Array.isArray(metadata.script)
    ? metadata.script as Record<string, unknown> : undefined;
  const scriptSource = typeof scriptMetadata?.source === "string" ? scriptMetadata.source : undefined;
  const auditAssets = bootstrap.assets.filter((asset) => asset.business_system_id === businessSystemId || asset.project_id === node.group);
  const inputAssets = auditAssets.filter((asset) => asset.record_type === "material");
  const outputAssets = auditAssets.filter((asset) => asset.record_type !== "material");
  const auditAssetsForNode = operator ? inputAssets : machine ? auditAssets : [];
  const entityId = machine && node.production ? node.production.station.machineId : node.id;
  const production = node.production && graph.metadata?.productionView;
  return (
    <aside className="detail-panel node-detail-panel">
      <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭节点详情")}>
        ×
      </button>
      <span className="eyebrow">{operator ? "OPERATOR" : machine ? "MACHINE" : tr(locale, "生产单元")}</span>
      <div className="inline-reference-title detail-title">
        <AskForemanButton
          compact
          label={tr(locale, "@引用此 {0} 向厂长提意见", operator ? "Operator" : machine ? "Machine" : tr(locale, "生产单元"))}
          reference={{
            kind: node.type,
            id: entityId,
            label: node.label,
            summary: `${node.type} (${statusLabel(node.status, locale)}) · ${node.production?.station.purpose ?? display(metadata.project, "")}`,
            businessSystemId: referenceSystemId,
          }}
          onAsk={onAskForeman}
        />
        <h2>{node.label}</h2>
      </div>
      <div className="detail-status">
        <span className={`status-dot ${statusTone(node.status)}`} />
        <strong>{statusLabel(node.status, locale)}</strong>
        {!production && <small>{statusLabel(metadata.recent_status, locale, tr(locale, "最近状态待观测"))}</small>}
      </div>
      {production ? <ProductionDetails graph={graph} node={node} view={production} locale={locale} /> : <>
      <div className="context-line">
        <span>{tr(locale, "输入")}</span>
        <strong>{display(metadata.inputs, inputAssets.length ? tr(locale, "{0} 项已登记物料", inputAssets.length) : tr(locale, "未声明"))}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "输出")}</span>
        <strong>{display(metadata.outputs, outputAssets.length ? tr(locale, "{0} 项已登记产物", outputAssets.length) : tr(locale, "未声明"))}</strong>
      </div>
      {(operator || machine) && (
        <>
          <div className="context-line">
            <span>{tr(locale, "项目摘要")}</span>
            <strong>{display(metadata.project_summary ?? metadata.project, tr(locale, "未声明"))}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "内部步骤")}</span>
            <strong>{display(metadata.step_count, "0")}</strong>
          </div>
        </>
      )}
      </>}
      {operator && (
        <>
          {node.operatorBinding ? (
            <OperatorBindingForm
              key={node.id}
              unitId={node.id}
              binding={node.operatorBinding}
              harnesses={bootstrap.harnesses}
              profiles={bootstrap.harness_profiles ?? []}
              onConfigure={onConfigureOperator}
              onSaved={onBindingSaved}
            />
          ) : (
            <div className="detail-section">
              <span className="eyebrow">HARNESS</span>
              <div className="config-summary">
                <strong>{profile ? `${profile.runtime} · ${profile.model}` : tr(locale, "未配置")}</strong>
                <small>
                  {profile?.api_key_configured ? tr(locale, "API Key 已配置") : tr(locale, "API Key 待配置")} ·{" "}
                  {harnessVerificationLabel(profile?.verification?.state, locale)}
                </small>
              </div>
              <button className="secondary-button" onClick={() => onConfigureOperator(harness || undefined)}>
                {tr(locale, "打开完整配置")}
              </button>
            </div>
          )}
          {!production && <><div className="context-line">
            <span>{tr(locale, "职责")}</span>
            <strong>{display(metadata.project, tr(locale, "由 Operator 与 Foreman 管理"))}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "交付判断")}</span>
            <strong>{display(metadata.delivery, tr(locale, "未声明"))}</strong>
          </div></>}
          {scriptSource && (
            <section className="detail-section operator-script-section">
              <div className="operator-script-heading">
                <div>
                  <span className="eyebrow">{tr(locale, "脚本 Operator · JavaScript")}</span>
                  <strong>{tr(locale, "生产单元脚本设置")}</strong>
                </div>
                <AskForemanButton
                  compact
                  label={tr(locale, "@引用脚本向厂长提要求")}
                  reference={{
                    kind: "operator_script",
                    id: node.id,
                    label: tr(locale, "{0} 的 JavaScript 脚本", node.label),
                    summary: tr(locale, "只读脚本。请通过厂长邮箱提出修改、审查或运行要求。"),
                    businessSystemId,
                    projectId: typeof metadata.project_id === "string" ? metadata.project_id : undefined,
                    details: { language: "javascript", source: scriptSource },
                  }}
                  onAsk={onAskForeman}
                />
              </div>
              <ReadonlyMonacoEditor value={scriptSource} />
              <small className="field-hint">{tr(locale, "脚本只读，修改需通过 @厂长流程完成。运行时由 Bun 执行。")}</small>
            </section>
          )}
        </>
      )}
      {machine && !production && (
        <>
          <div className="context-line">
            <span>{tr(locale, "真实 Machine")}</span>
            <strong>{display(metadata.machine_count, "0")}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "项目工具")}</span>
            <strong>{display(metadata.project, tr(locale, "待识别"))}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "Git 地址")}</span>
            <strong className="mono breakable">{display(metadata.repos ?? metadata.repo, tr(locale, "未提供"))}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "工作流文件")}</span>
            <strong>{display(metadata.workflows ?? metadata.workflow, tr(locale, "未声明"))}</strong>
          </div>
          <div className="context-note">
            {display(metadata.delivery, tr(locale, "未声明交付职责"))}
          </div>
        </>
      )}
      {(operator || machine) && (
        <section className="detail-section audit-evidence">
          <span className="eyebrow">{tr(locale, "审计证据")}</span>
          <div className="audit-evidence-heading">
            <strong>{tr(locale, "当前范围内的已登记记录")}</strong>
            <small>{itemCount(locale, auditAssetsForNode.length)}</small>
          </div>
          {auditAssetsForNode.length > 0 ? (
            <ul className="audit-evidence-list">
              {auditAssetsForNode.slice(0, 8).map((asset) => (
                <li key={asset.id}>
                  <button type="button" className="text-button" onClick={() => onOpenAsset(asset)}>
                    {assetTitle(asset)}
                  </button>
                  <small>{asset.record_type === "material" ? tr(locale, "输入物料") : tr(locale, "产物")} · {asset.type} · {statusLabel(asset.status, locale, tr(locale, "未声明"))}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="audit-evidence-empty">{tr(locale, "当前范围没有可展示的登记记录。")}</p>
          )}
          {auditAssetsForNode.length > 8 && <small className="audit-evidence-more">{tr(locale, "还有 {0} 项，请打开资产入口查看完整列表。", auditAssetsForNode.length - 8)}</small>}
        </section>
      )}
      {node.type === "workarea" && (
        <>
          <div className="context-line">
            <span>{tr(locale, "运行中工位")}</span>
            <strong>{display(metadata.active, "—")}</strong>
          </div>
          {typeof metadata.project_count === "number" && (
            <div className="context-line">
              <span>{tr(locale, "关联项目")}</span>
              <strong>{metadata.project_count}</strong>
            </div>
          )}
          <div className="context-line">
            <span>{tr(locale, "最近输出")}</span>
            <strong>{display(metadata.latest, tr(locale, "暂无"))}</strong>
          </div>
          <section className="detail-section">
            <span className="eyebrow">{tr(locale, "生产单元管理")}</span>
            <div className="context-line">
              <span>{tr(locale, "生产单元状态")}</span>
              <strong>{statusLabel(workareaStatus, locale)}</strong>
            </div>
            <div className="context-note">{tr(locale, "禁用后不会启动新的业务运行，隐藏后会从工厂产线中移除。")}</div>
            <div className="compose-actions">
              <button type="button" className="secondary-button" onClick={() => void onUpdateWorkarea(node.id, { status: workareaStatus === "disabled" ? "active" : "disabled" })}>
                {workareaStatus === "disabled" ? tr(locale, "启用生产单元") : tr(locale, "禁用生产单元")}
              </button>
              <button type="button" className="secondary-button" onClick={() => void onUpdateWorkarea(node.id, { hidden: !workareaHidden })}>
                {workareaHidden ? t(locale, "showProductionUnit") : tr(locale, "隐藏生产单元")}
              </button>
            </div>
          </section>
        </>
      )}
      {internalSteps.length > 0 && (
        <details className="detail-collapse" open>
          <summary>{tr(locale, "内部步骤上下文")}</summary>
          <ul className="check-list">
            {internalSteps.map((step, index) => (
              <li key={`${display(step.name, "step")}-${index}`}>
                <strong>{display(step.name, tr(locale, "未命名步骤"))}</strong>
                <small>
                  {display(step.station, tr(locale, "未声明工位"))} · {statusLabel(step.status, locale, tr(locale, "待观测"))}
                </small>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="detail-collapse">
        <summary>{tr(locale, "节点标识与运行上下文")}</summary>
        <div className="semantic-list">
          <div className="context-line">
            <span>{tr(locale, "节点标识")}</span>
            <strong className="mono breakable">{entityId}</strong>
          </div>
          <div className="context-line">
            <span>{tr(locale, "所属图层")}</span>
            <strong className="mono breakable">{node.group}</strong>
          </div>
          {semanticEntries(metadata).map(([key, value]) => (
            <div className="context-line" key={key}>
              <span>{key}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
      </details>
      {node.type === "workarea" && graph.scope === "factory" && metadata.can_delete === true && (
        <WorkareaDelete
          key={`${node.id}:${locale}:${metadata.project_count}`}
          name={node.label}
          projectCount={typeof metadata.project_count === "number" ? metadata.project_count : 0}
          locale={locale}
          onDelete={(confirmation, deleteScope) => onDeleteWorkarea(node.id, confirmation, deleteScope)}
        />
      )}
    </aside>
  );
}

function ComposePage({
  bootstrap,
  locale,
  graph,
  canvasGraph,
  scope,
  factoryRunFilter,
  visibleFactoryNodeIds,
  onChangeFactoryRunFilter,
  layout,
  selected,
  selectedNodeIds,
  onAskForeman,
  runRevision,
  upstreamRevision,
  inputAssetRevision,
  harnessConfigRole,
  harnessConfigRuntime,
  onBack,
  onLayout,
  onSelect,
  onToggleFactoryNode,
  onSetFactorySelection,
  onClearFactorySelection,
  onOpenWorkarea,
  onConfigureForeman,
  onConfigureOperator,
  onBindingSaved,
  onUpdateWorkarea,
  onDeleteWorkarea,
  onCloseHarnessConfig,
  onHarnessProfileSaved,
  onOpenAsset,
  onOpenSettings,
  onRefresh,
  onOpenCard,
  onGraphPublished,
  onAcceptPackage,
  materialConversions,
}: {
  bootstrap: Bootstrap;
  locale: Locale;
  graph: Graph;
  canvasGraph: Graph;
  scope: Scope;
  factoryRunFilter: FactoryRunFilter;
  visibleFactoryNodeIds?: ReadonlySet<string>;
  onChangeFactoryRunFilter: (filter: FactoryRunFilter) => void;
  layout: LayoutState;
  selected: GraphNode | null;
  selectedNodeIds: string[];
  onAskForeman: (ref: ContextReference) => void;
  runRevision: number;
  upstreamRevision: number;
  inputAssetRevision: number;
  harnessConfigRole: "operator" | "foreman" | null;
  harnessConfigRuntime: string;
  onBack: () => void;
  onLayout: (graph: Graph, nodes: FlowNode[], viewport: Viewport) => void;
  onSelect: (node: GraphNode | null) => void;
  onToggleFactoryNode: (node: GraphNode) => void;
  onSetFactorySelection: (node: GraphNode | null) => void;
  onClearFactorySelection: () => void;
  onOpenWorkarea: (id: string) => void;
  onConfigureForeman: () => void;
  onConfigureOperator: (runtime?: string) => void;
  onBindingSaved: (unitId: string, binding: OperatorBindingView) => void;
  onUpdateWorkarea: (systemId: string, patch: { status?: "active" | "disabled" | "archived"; hidden?: boolean }) => Promise<void>;
  onDeleteWorkarea: (systemId: string, confirmation: string, deleteScope: WorkareaDeletionScope) => Promise<void>;
  onCloseHarnessConfig: () => void;
  onHarnessProfileSaved: (profile: HarnessProfile, foreman: Bootstrap["foreman"]) => void;
  onOpenAsset: (asset: AssetRecord) => void;
  onOpenSettings: (section?: string) => void;
  onRefresh: () => Promise<void>;
  onOpenCard: (id: string) => void;
  onGraphPublished: () => void;
  onAcceptPackage: () => void;
  materialConversions: ReactNode;
}): ReactElement {
  const isBusinessSystem = scope === "workarea" && graph.metadata?.projection !== "web_read_model.registry_line";
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const hiddenWorkareas = bootstrap.hidden_workareas ?? [];

  const workareaCards = isBusinessSystem
    ? (bootstrap.human_action_cards ?? []).filter(
        (c) => (c.status === "open" || c.status === "claimed") && (!c.businessSystemId || c.businessSystemId === graph.id),
      )
    : [];

  const selectedTargets = selectedNodeIds.flatMap((id) => {
    const node = graph.nodes.find((item) => item.id === id);
    if (!node || node.type !== "workarea") return [];
    const projection = String(node.metadata?.projection ?? "");
    const kind = projection === "web_read_model.registry_line" || Boolean(node.metadata?.line) ? "registry_line" : "business_system";
    return [{ id: node.id, kind, label: node.label }];
  });
  const factory = scope === "factory";
  const detail = selected && !harnessConfigRole && (
    <NodeDetail
      node={selected}
      graph={graph}
      bootstrap={bootstrap}
      locale={locale}
      onOpenAsset={onOpenAsset}
      onConfigureOperator={onConfigureOperator}
      onBindingSaved={onBindingSaved}
      onUpdateWorkarea={onUpdateWorkarea}
      onDeleteWorkarea={onDeleteWorkarea}
      onAskForeman={onAskForeman}
      onClose={() => onSelect(null)}
    />
  );

  const renderPage = (releaseControls?: ReactNode, editor?: GraphCanvasEditor) => (
    <section className={`compose-page ${factory ? "factory-compose-page" : "workarea-compose-page"}`}>
      <div className="compose-head">
        <div>
          {scope === "workarea" ? (
            <button type="button" className="text-button" onClick={onBack}>
              {tr(locale, "← 返回工厂")}
            </button>
          ) : (
            <span className="eyebrow">{t(locale, "factoryProductionLine")}</span>
          )}
          {factory ? <h1>{tr(locale, "工厂")}</h1> : (
            <div className="inline-reference-title page-reference-title">
              <AskForemanButton
                compact
                reference={{
                  kind: "workarea",
                  id: graph.id,
                  label: graph.title,
                  businessSystemId: isBusinessSystem ? graph.id : undefined,
                }}
                onAsk={onAskForeman}
              />
              <h1>{graph.title}</h1>
            </div>
          )}
          <div className="compose-head-context-row">
            <p className="compose-head-context" title={tr(locale, "当前工作区产线与运行状态")}>{scope === "factory" ? t(locale, "factoryProductionLine") : graph.title}</p>
            {scope === "factory" && hiddenWorkareas.length > 0 && (
              <details className="hidden-workareas-disclosure">
                <summary>{formatMessage(locale, "hiddenUnitCount", { count: hiddenWorkareas.length })}</summary>
                <div className="hidden-workareas-card">
                  <p>{t(locale, "hiddenUnitsHint")}</p>
                  <div className="hidden-workareas-list">
                    {hiddenWorkareas.map((item) => (
                      <div className="hidden-workarea-row" key={item.id}>
                        <div>
                          <strong>{item.name}</strong>
                          <small>{statusLabel(item.status, locale)} · {item.description || t(locale, "hiddenUnitNoDescription")}</small>
                        </div>
                        <button type="button" className="secondary-button" onClick={() => void onUpdateWorkarea(item.id, { hidden: false })}>
                          {t(locale, "showProductionUnit")}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            )}
          </div>
        </div>
        <div className="compose-actions">
          {scope === "factory" && (
            <div className="filter-pill-group factory-run-filters" role="group" aria-label={t(locale, "factoryFilterLabel")}>
              {FACTORY_RUN_FILTERS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  className={`chip-button ${factoryRunFilter === value ? "active" : ""}`}
                  aria-pressed={factoryRunFilter === value}
                  onClick={() => onChangeFactoryRunFilter(value)}
                >
                  {t(locale, label)}
                </button>
              ))}
            </div>
          )}
          {scope === "factory" && selectedTargets.length > 0 && (
            <>
              <span className="row-state good">{formatMessage(locale, "factorySelectedCount", { count: selectedTargets.length })}</span>
              <BusinessBundleExport targets={selectedTargets} locale={locale} />
              <button type="button" className="text-button" onClick={onClearFactorySelection}>{t(locale, "factoryClearSelection")}</button>
            </>
          )}
          {isBusinessSystem && (
            <>
              {materialConversions}
              <button
                type="button"
                className="secondary-button"
                aria-expanded={integrationsOpen}
                onClick={() => setIntegrationsOpen((v) => !v)}
              >
                {tr(locale, "入站与交付")}
              </button>
              {bootstrap.businessPackages?.export.includes(graph.id) && (
                <BusinessPackageExport key={`package:${graph.id}`} systemId={graph.id} />
              )}
              {(graph.metadata?.portability as { state?: string } | undefined)?.state === "needs_acceptance" && (
                <>
                  <span className="row-state warn">{tr(locale, "待买方验收")}</span>
                  {bootstrap.businessPackages?.accept.includes(graph.id) && (
                    <button className="secondary-button" onClick={onAcceptPackage}>
                      {tr(locale, "买方验收")}
                    </button>
                  )}
                </>
              )}
              {releaseControls}
            </>
          )}
        </div>
      </div>

      {isBusinessSystem && workareaCards.length > 0 && (
        <HumanActionCardsPanel
          locale={locale}
          cards={workareaCards}
          onOpenCard={onOpenCard}
          onChanged={onRefresh}
          onConfigureForeman={onConfigureForeman}
          onOpenSettings={onOpenSettings}
          onAskForeman={onAskForeman}
        />
      )}

      <div className="compose-body">
        <CanvasView
          key={graphKey(canvasGraph)}
          locale={locale}
          loadingLabel={t(locale, "canvasLoading")}
          graph={editor?.graph ?? canvasGraph}
          layout={layout}
          onLayout={onLayout}
          onSelect={onSelect}
            selectedNodeIds={selectedNodeIds}
            onToggleSelection={onToggleFactoryNode}
            onSetSelection={onSetFactorySelection}
          onOpenWorkarea={onOpenWorkarea}
          editor={editor}
          factoryRunFilter={scope === "factory" ? factoryRunFilter : "all"}
          visibleNodeIds={visibleFactoryNodeIds}
          emptyText={scope === "factory" && factoryRunFilter !== "all"
            ? t(locale, factoryRunFilter === "running" ? "factoryFilterNoRunning" : "factoryFilterNoIdle")
            : undefined}
        />
        {!editor && factory && detail}
      </div>

      {!editor && !factory && detail && createPortal(detail, document.body)}
      {!editor && harnessConfigRole && createPortal(
        <HarnessConfigPanel
          key={`${harnessConfigRole}:${harnessConfigRuntime}`}
          locale={locale}
          role={harnessConfigRole}
          bootstrap={bootstrap}
          initialRuntime={harnessConfigRuntime}
          onClose={onCloseHarnessConfig}
          onSaved={onHarnessProfileSaved}
          onAskForeman={onAskForeman}
        />,
        document.body,
      )}

      {!editor && isBusinessSystem && (
        <BusinessRunsPanel
          key={graph.id}
          businessSystemId={graph.id}
          locale={locale}
          inputParameters={graph.metadata?.inputParameters}
          revision={runRevision}
          upstreamRevision={upstreamRevision}
          inputAssetRevision={inputAssetRevision}
          bootstrap={bootstrap}
          onOpenAsset={onOpenAsset}
          onAskForeman={onAskForeman}
        />
      )}

      {integrationsOpen && isBusinessSystem && (
        <DetailDrawer title={tr(locale, "入站网关与出站交付")} eyebrow={tr(locale, "Webhook 集成")} onClose={() => setIntegrationsOpen(false)}>
          <WorkareaIntegrations
            locale={locale}
            businessSystemId={graph.id}
            secrets={bootstrap.secrets}
            revision={runRevision}
            onAskForeman={onAskForeman}
          />
        </DetailDrawer>
      )}
    </section>
  );
  return isBusinessSystem ? (
    <WorkareaGraphReleases
      key={graph.id}
      graph={graph}
      positions={graphLayout(layout, graph).nodes}
      onPublished={onGraphPublished}
    >
      {renderPage}
    </WorkareaGraphReleases>
  ) : (
    renderPage()
  );
}

function assetTitle(asset: AssetRecord): string {
  return asset.title?.trim() || asset.summary?.trim() || asset.type;
}

function assetRecordLabel(asset: AssetRecord, locale = documentLocale()): string {
  return asset.record_type === "material" ? tr(locale, "物料") : tr(locale, "产物");
}

function AssetsPage({
  bootstrap,
  locale,
  onOpen,
  onAskForeman,
  scope,
  refreshing,
}: {
  bootstrap: Bootstrap;
  locale: Locale;
  onOpen: (asset: AssetRecord) => void;
  onAskForeman: (ref: ContextReference) => void;
  scope?: WebScope;
  refreshing: boolean;
}): ReactElement {
  const [filterKind, setFilterKind] = useState<"all" | "artifact" | "material">("all");
  const [filteredPage, setFilteredPage] = useState<AssetPageData | null>(null);
  const [filterError, setFilterError] = useState(false);
  const [retryFilter, setRetryFilter] = useState(0);
  const latestPage: AssetPageData | null = filterKind === "all" ? {
    items: bootstrap.assets,
    total: bootstrap.assetTotal ?? bootstrap.assets.length,
    olderCursor: bootstrap.assetOlderCursor,
    newerCursor: null,
  } : filteredPage;
  const [browsedPage, setBrowsedPage] = useState<AssetPageData | null>(null);
  const pageData = browsedPage ?? latestPage;
  const [history, setHistory] = useState<(AssetPageData | null)[]>([]);
  const pageRequest = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const assets = pageData?.items ?? [];
  const loading = pending || (!latestPage && !filterError) || (refreshing && !browsedPage);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }), [locale]);
  // The shared latest page also feeds asset references outside this view. Refresh
  // the active filter independently, preserving any older page the user is reading.
  useEffect(() => {
    if (filterKind === "all") return;
    const controller = new AbortController();
    setFilterError(false);
    void getAssetsPage({ recordType: filterKind, scope, signal: controller.signal })
      .then(page => { if (!controller.signal.aborted) setFilteredPage(page); })
      .catch(() => { if (!controller.signal.aborted) setFilterError(true); });
    return () => controller.abort();
  }, [filterKind, scope?.business_system_id, scope?.project_id, bootstrap.assets, retryFilter]);

  useEffect(() => () => pageRequest.current?.abort(), []);

  const loadPage = (cursor: string) => {
    if (pending) return;
    setPending(true);
    setFailed(false);
    const controller = new AbortController();
    pageRequest.current = controller;
    void getAssetsPage({ cursor, recordType: filterKind, signal: controller.signal, scope })
      .then((page) => {
        if (controller.signal.aborted) return;
        setBrowsedPage(page);
        setHistory((current) => [...current, browsedPage]);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
  };

  const returnLatest = () => {
    setHistory([]);
    setBrowsedPage(null);
    setFailed(false);
  };

  const changeFilter = (next: typeof filterKind) => {
    if (next === filterKind) return;
    pageRequest.current?.abort();
    setPending(false);
    returnLatest();
    setFilteredPage(null);
    setFilterError(false);
    setFilterKind(next);
  };

  return (
    <section className="page list-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{tr(locale, "资产登记")}</span>
          <h1>{t(locale, "navAssets")}</h1>
          <p>{tr(locale, "输入素材、输出资产与封存状态。完整 Lineage 在上下文中展开，可随时 @引用要求厂长改进产线。")}</p>
        </div>
        <div className="compose-actions">
          <div className="filter-pill-group">
            <button
              type="button"
              className={`chip-button ${filterKind === "all" ? "active" : ""}`}
              aria-pressed={filterKind === "all"}
              onClick={() => changeFilter("all")}
            >
              {t(locale, "logsAll")}
            </button>
            <button
              type="button"
              className={`chip-button ${filterKind === "artifact" ? "active" : ""}`}
              aria-pressed={filterKind === "artifact"}
              onClick={() => changeFilter("artifact")}
            >
              {tr(locale, "产物")}
            </button>
            <button
              type="button"
              className={`chip-button ${filterKind === "material" ? "active" : ""}`}
              aria-pressed={filterKind === "material"}
              onClick={() => changeFilter("material")}
            >
              {tr(locale, "物料")}
            </button>
          </div>
          {latestPage && <span className="count-badge">{tr(locale, "共 {0} 项 · 当前 {1} 项", latestPage.total, assets.length)}</span>}
        </div>
      </div>
      {pageData && (pageData.olderCursor || history.length > 0) && (
        <nav className="asset-page-actions" aria-label={tr(locale, "资产分页")}>
          {history.length > 0 && (
            <button
              type="button"
              className="secondary-button"
              disabled={pending}
              onClick={() => {
                const previous = history.at(-1) ?? null;
                setHistory((current) => current.slice(0, -1));
                setBrowsedPage(previous);
                setFailed(false);
              }}
            >
              {tr(locale, "上一页")}
            </button>
          )}
          {pageData.olderCursor && (
            <button
              type="button"
              className="primary-button"
              disabled={pending}
              onClick={() => { if (pageData.olderCursor) loadPage(pageData.olderCursor); }}
            >
              {pending ? tr(locale, "读取中…") : tr(locale, "下一页")}
            </button>
          )}
          {history.length > 0 && <button type="button" className="text-button" disabled={pending} onClick={returnLatest}>{tr(locale, "返回最新")}</button>}
          {failed && <span role="status">{tr(locale, "读取失败，请重试。")}</span>}
        </nav>
      )}
      <div className="panel list-panel" aria-busy={loading}>
        {loading && <LoadingIndicator label={tr(locale, "正在读取资产…")} />}
        {filterError && <div className="context-note" role="status">{tr(locale, "资产读取失败。")} <button type="button" className="text-button" onClick={() => setRetryFilter(value => value + 1)}>{t(locale, "recycleRetry")}</button></div>}
        <div className="list-head">
          <span>{t(locale, "navAssets")}</span>
          <span>{t(locale, "assetCreatedAt")}</span>
          <span>{tr(locale, "状态")}</span>
          <span />
        </div>
        {assets.length ? (
          assets.map((asset) => {
            const createdAt = Date.parse(asset.created_at ?? "");
            return (
              <div className="asset-row-wrap" key={asset.id}>
                <AskForemanButton
                  compact
                  reference={{
                    kind: asset.record_type === "material" ? "material" : "artifact",
                    id: asset.ref ?? asset.id,
                    label: assetTitle(asset),
                    summary: `${assetRecordLabel(asset, locale)} (${asset.type})`,
                    businessSystemId: asset.business_system_id,
                    projectId: asset.project_id,
                  }}
                  onAsk={onAskForeman}
                />
                <button className="asset-row" onClick={() => onOpen(asset)}>
                  <span className="breakable">
                    <strong>{assetTitle(asset)}</strong>
                    <small>
                      {assetRecordLabel(asset, locale)}
                      {assetTitle(asset) !== asset.type && ` · ${asset.type}`}
                    </small>
                  </span>
                  {Number.isNaN(createdAt)
                    ? <span className="asset-created-at">—</span>
                    : <time className="asset-created-at" dateTime={asset.created_at}>{dateFormat.format(createdAt)}</time>}
                  <span className={`status-badge ${asset.sealed ? "good" : "warn"}`}>{asset.sealed ? tr(locale, "已封存") : tr(locale, "处理中")}</span>
                  <b>›</b>
                </button>
                {asset.has_content && <AssetContentPreview asset={asset} scope={scope} title={assetTitle(asset)} locale={locale} />}
              </div>
            );
          })
        ) : !loading && !filterError ? (
          <EmptyState text={browsedPage ? tr(locale, "本页已无资产，请返回最新页。") : filterKind === "material" ? tr(locale, "暂无物料。") : filterKind === "artifact" ? tr(locale, "暂无产物。") : tr(locale, "暂无资产。")} />
        ) : null}
      </div>
    </section>
  );
}

function exceptionDescription(log: EventRecord, locale: Locale) {
  const data = log.data ?? {};
  const meta = data.metadata as Record<string, unknown> | undefined;
  const source = log.kind.split(".")[0];
  const titles: Record<string, string> = {
    operator: tr(locale, "Operator 执行异常"), machine: tr(locale, "Machine 执行异常"), foreman: tr(locale, "厂长会话异常"),
    "business-run": tr(locale, "业务运行失败"), run: tr(locale, "运行失败"),
  };
  const title = log.kind === "operator.signal.created" ? tr(locale, "Operator 告警") : titles[source] ?? log.kind;
  const details = [data.summary, data.error, data.reason, data.detail, meta?.message, meta?.error, data.message, data.businessReason]
    .map((value) => foremanReasonLabel(display(value, ""), locale)).filter(Boolean);
  if (typeof data.exitCode === "number" && data.exitCode !== 0) details.push(tr(locale, "退出码 {0}", data.exitCode));
  return { title, reason: [...new Set(details)].join(" · ") || tr(locale, "事件未记录具体原因") };
}

const logCategoryLabels = {
  all: "logsAll", run: "logsRun", foreman: "logsForeman", review: "logsReview", security: "logsSecurity", exception: "logsException",
} satisfies Record<WebLogCategory, TranslationKey>;

function reviewLogDescription(log: EventRecord, locale: Locale): { title: string; reason?: string } | undefined {
  const review = faultReviewEvent({ type: log.kind, data: log.data });
  switch (review?.kind) {
    case "scheduled": return { title: t(locale, "reviewLogScheduled"), reason: display(log.data?.dependency, "") };
    case "evidence_changed": return { title: t(locale, "reviewLogWoken"), reason: t(locale, "faultRecheckEvidenceChanged") };
    case "deadline": return { title: t(locale, "reviewLogWoken"), reason: t(locale, "reviewLogDeadline") };
    case "woken": return { title: t(locale, "reviewLogWoken") };
    case "cancelled": return { title: t(locale, "faultRecheckCancelled") };
    case "requeued": return { title: t(locale, "reviewLogRequeued") };
  }
}

function formatLogTime(at: string | undefined, locale: Locale, options?: Intl.DateTimeFormatOptions): string {
  if (!at) return "—";
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : date.toLocaleString(locale, options);
}

function LogsPage({
  logs,
  locale,
  active,
  onOpen,
  onAskForeman,
  scope,
  initialCategory = "all",
}: {
  logs: EventRecord[];
  locale: Locale;
  active: EventRecord | null;
  onOpen: (item: EventRecord) => void;
  onAskForeman: (ref: ContextReference) => void;
  scope?: WebScope;
  initialCategory?: WebLogCategory;
}): ReactElement {
  const [category, setCategory] = useState<WebLogCategory>(initialCategory);
  const [pageData, setPageData] = useState<LogPageData>({ items: logs, olderCursor: null, newerCursor: null });
  const [history, setHistory] = useState<LogPageData[]>([]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const lastRequest = useRef<{ cursor?: string; direction: "older" | "newer"; record: boolean }>({ direction: "older", record: false });

  const loadPage = (cursor?: string, direction: "older" | "newer" = "older", record = true) => {
    pageRequest.current?.abort();
    lastRequest.current = { cursor, direction, record };
    setPending(true);
    setFailed(false);
    const controller = new AbortController();
    pageRequest.current = controller;
    void getLogsPage({ cursor, direction, category, signal: controller.signal, scope })
      .then((page) => {
        if (controller.signal.aborted) return;
        setPageData(page);
        if (record && cursor) setHistory((current) => [...current, pageData]);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
  };

  useEffect(() => {
    setCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    setPageData({ items: [], olderCursor: null, newerCursor: null });
    setHistory([]);
    loadPage();
    return () => pageRequest.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, scope?.business_system_id, scope?.project_id]);

  const pageLogs = useMemo(() => pageData.items.slice().reverse(), [pageData.items]);
  const changeCategory = (next: typeof category) => {
    if (next === category) return;
    setCategory(next);
  };

  const returnLatest = () => {
    if (pending) return;
    setHistory([]);
    loadPage(undefined, "older", false);
  };

  return (
    <section className="page list-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">{tr(locale, "自治日志")}</span>
          <h1>{t(locale, "navLogs")}</h1>
          <p>{tr(locale, "运行、验证、修复和异常统一进入时间线，不作为审批队列。点击任意事件展开上下文。")}</p>
        </div>
        <span className="count-badge">{tr(locale, "当前页 {0} 条", pageLogs.length)}</span>
      </div>
      <div className="panel log-filter-bar">
        <div className="log-filters" role="tablist" aria-label={t(locale, "logsCategory")}>
          {webLogCategories.map((value) => (
            <button key={value} type="button" role="tab" aria-selected={category === value}
              className={`chip-button ${category === value ? "active" : ""}`} onClick={() => changeCategory(value)}>
              {t(locale, logCategoryLabels[value])}
            </button>
          ))}
        </div>
      </div>
      <div className="log-layout">
        <div className="panel list-panel log-list" aria-busy={pending}>
          {pending && <LoadingIndicator label={tr(locale, "正在读取日志…")} />}
          {failed && <div className="context-note" role="status">{tr(locale, "读取失败，请重试。")} <button type="button" className="text-button" onClick={() => { const request = lastRequest.current; loadPage(request.cursor, request.direction, request.record); }}>{t(locale, "recycleRetry")}</button></div>}
          {pageLogs.length ? (
            pageLogs
              .map((item, index) => {
                const issue = item.exception ? exceptionDescription(item, locale) : undefined;
                const review = reviewLogDescription(item, locale);
                const summary = review?.reason || issue?.reason;
                const reference = review ? faultReviewLocation(item).runId : undefined;
                return <button className="log-row" key={item.id ?? index} onClick={() => onOpen(item)}>
                  <time>{formatLogTime(item.at, locale, { timeStyle: "medium" })}</time>
                  <span className={`signal ${issue ? "bad" : statusTone(item.kind)}`} />
                  <span>
                    <strong>{review?.title ?? issue?.title ?? item.kind}</strong>
                    <small className={summary ? "log-reason" : undefined}>{summary || reference || item.id}</small>
                  </span>
                  <b>›</b>
                </button>;
              })
          ) : !pending && !failed ? (
            <EmptyState text={category === "review" ? t(locale, "reviewLogEmpty") : tr(locale, "还没有事件记录。")} />
          ) : null}
          {(pageData.olderCursor || history.length > 0) && <nav className="log-pagination" aria-label={tr(locale, "日志分页")}>
            {history.length > 0 && <button type="button" className="secondary-button" disabled={pending} onClick={() => { const previous = history.at(-1); setHistory((current) => current.slice(0, -1)); if (previous) setPageData(previous); }}>{tr(locale, "上一页")}</button>}
            {pageData.olderCursor && <button type="button" className="primary-button" disabled={pending} onClick={() => loadPage(pageData.olderCursor ?? undefined, "older")}>{pending ? tr(locale, "读取中…") : tr(locale, "下一页")}</button>}
            {history.length > 0 && <button type="button" className="text-button" disabled={pending} onClick={returnLatest}>{tr(locale, "返回最新")}</button>}
          </nav>}
        </div>
        {active && pageLogs.some((item) => item.id === active.id) ? (
          <LogContext log={active} locale={locale} onAskForeman={onAskForeman} />
        ) : (
          <div className="panel log-placeholder">
            <span className="eyebrow">{tr(locale, "上下文")}</span>
            <h2>{tr(locale, "选择一条日志")}</h2>
            <p>{tr(locale, "查看运行、ChangeSet、Epoch、验证和异常上下文。")}</p>
          </div>
        )}
      </div>
    </section>
  );
}

function LogContext({
  log,
  locale,
  onAskForeman,
}: {
  log: EventRecord;
  locale: Locale;
  onAskForeman: (ref: ContextReference) => void;
}): ReactElement {
  const mismatch = log.data?.reason === operatorHarnessMismatch || log.data?.error === operatorHarnessMismatch;
  const runId = log.run_id ?? log.data?.runId ?? log.data?.run_id ?? log.job_id;
  const review = reviewLogDescription(log, locale);
  const reason = review?.reason || (log.exception ? exceptionDescription(log, locale).reason : undefined);
  const time = formatLogTime(log.at, locale);
  const data = { ...log.data };
  if (review) {
    for (const key of ["wakeAt", "cancelledAt"]) {
      const timestamp = data[key];
      if (typeof timestamp === "string") data[key] = formatLogTime(timestamp, locale);
    }
  }
  return (
    <div className="panel log-context">
      <div className="panel-head">
        <div>
          <span className="eyebrow">{tr(locale, "事件上下文")}</span>
          <div className="inline-reference-title">
            <AskForemanButton
              compact
              reference={{
                kind: "event",
                id: log.id,
                label: tr(locale, "事件 {0}", log.kind),
                summary: `${time} · ${display(data)}`,
              }}
              onAsk={onAskForeman}
            />
            <h2>{review?.title ?? log.kind}</h2>
          </div>
        </div>
      </div>
      {reason && <p className="log-reason">{reason}</p>}
      <p>{log.id}</p>
      <div className="context-line">
        <span>{tr(locale, "时间")}</span>
        <strong>{time}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "运行")}</span>
        <strong>{display(runId, tr(locale, "无"))}</strong>
      </div>
      {mismatch && (
        <div className="context-note">
          {describeOperatorHarnessMismatch(log.data?.requiredRuntime, log.data?.configuredRuntimes, locale)}
        </div>
      )}
      <details open>
        <summary>{tr(locale, "事件摘要")}</summary>
        <div className="semantic-list">
          {semanticEntries(data).map(([key, value]) => (
            <div className="context-line" key={key}>
              <span>{key}</span>
              <strong>{foremanReasonLabel(value, locale)}</strong>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

function DetailDrawer({
  title,
  eyebrow,
  className,
  contentClassName,
  onClose,
  children,
}: {
  title: string;
  eyebrow?: string;
  className?: string;
  contentClassName?: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const locale = useLocale();
  return (
    <aside className={`context-drawer${className ? ` ${className}` : ""}`}>
      <button className="icon-button" onClick={onClose} aria-label={tr(locale, "关闭详情")}>
        ×
      </button>
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <h2>{title}</h2>
      {contentClassName ? <div className={contentClassName}>{children}</div> : children}
    </aside>
  );
}

function SecretDrawer({
  secret,
  requests,
  onSelect,
  onClose,
  onSaved,
}: {
  secret: SecretRecord;
  requests: SecretRecord[];
  onSelect: (request: SecretRecord) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}): ReactElement {
  const locale = useLocale();
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [editing, setEditing] = useState(false);
  const requestId = secret.request?.id;
  const sourceTool = secret.kind === "source-tool";
  const canEnterValue = requestId && !sourceTool && (secret.configured || (secret.request?.status ?? secret.status ?? "requested") === "requested");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!requestId || !value || saving) return;
    setSaving(true);
    try {
      const result = await putProjectSecret(requestId, value, secret.configured);
      setValue("");
      setEditing(false);
      setMessage(result.restarted_units ? tr(locale, "已保存。{0} 个相关工位将重新启动。", result.restarted_units) : secret.configured ? tr(locale, "已更新项目密钥。") : tr(locale, "已写入项目保险箱。"));
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "密钥写入失败"));
    } finally {
      setSaving(false);
    }
  };
  const markReady = async () => {
    if (!requestId || saving) return;
    setSaving(true);
    try {
      await markProjectResourceReady(requestId);
      setMessage(tr(locale, "项目来源工具已标记为可用，运行将自动恢复。"));
      await onSaved();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "资源状态更新失败"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <DetailDrawer title={tr(locale, "项目资源请求")} eyebrow={tr(locale, "项目资源")} onClose={onClose}>
      {requests.length > 1 && (
        <label className="config-field">
          <span>{tr(locale, "项目请求")}</span>
          <select
            value={secret.id}
            onChange={(event) => {
              const selection = requests.find((item) => item.id === event.target.value);
              if (selection) onSelect(selection);
            }}
          >
            {requests.map((item) => (
              <option key={item.id} value={item.id}>
                {item.request?.project_name ? `${item.request.project_name} · ` : ""}
                {item.key} · {item.configured ? tr(locale, "已配置") : tr(locale, "待补充")}
              </option>
            ))}
          </select>
        </label>
      )}
      {secret.request?.project_name && (
        <div className="context-line">
          <span>{tr(locale, "请求项目")}</span>
          <strong>{secret.request.project_name}</strong>
        </div>
      )}
      <div className="secret-key">
        <strong>{secret.key}</strong>
        <span className={`status-badge ${secret.configured ? "good" : "bad"}`}>
          {secret.configured ? (sourceTool ? tr(locale, "已准备") : tr(locale, "已配置")) : sourceTool ? tr(locale, "待准备") : tr(locale, "待补充")}
        </span>
      </div>
      {sourceTool ? (
        <p>
          {tr(locale, "项目需要在当前宿主准备 {0}。安装或确认工具可用后标记资源，等待中的 Operator 会自动恢复。", secret.source_tool ?? tr(locale, "来源工具"))}
        </p>
      ) : (
        secret.request?.purpose && <p>{display(secret.request.purpose)}</p>
      )}
      <div className="context-line">
        <span>{tr(locale, "使用范围")}</span>
        <strong>{display(secret.usage_scope ?? secret.request?.scope, tr(locale, "未声明"))}</strong>
      </div>
      {secret.agent_generated_checks?.length ? (
        <details className="detail-collapse" open>
          <summary>{tr(locale, "Agent 生成的检查项")}</summary>
          <ul className="check-list">
            {secret.agent_generated_checks.map((check, index) => (
              <li key={`${check}-${index}`}>
                <strong>{check}</strong>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {requestId && !secret.configured && sourceTool && (
        <button className="primary-button" type="button" onClick={() => void markReady()} disabled={saving}>
          {saving ? tr(locale, "更新中…") : tr(locale, "标记已准备")}
        </button>
      )}
      {canEnterValue && secret.configured && !editing && (
        <button className="secondary-button" type="button" onClick={() => { setMessage(""); setEditing(true); }}>
          {tr(locale, "修改密钥")}
        </button>
      )}
      {canEnterValue && (!secret.configured || editing) && (
        <form className="secret-form" onSubmit={submit}>
          <label className="config-field">
            <span>{secret.configured ? tr(locale, "新密钥") : tr(locale, "填写这项项目密钥")}</span>
            <input
              type="password"
              name="project-secret-value"
              value={value}
              autoComplete="new-password"
              data-form-type="other"
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              disabled={saving}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <div className="compose-actions">
            {editing && <button className="secondary-button" type="button" disabled={saving} onClick={() => { setValue(""); setMessage(""); setEditing(false); }}>{t(locale, "recycleCancel")}</button>}
            <button className="primary-button" type="submit" disabled={!value || saving}>
              {saving ? tr(locale, "写入中…") : editing ? tr(locale, "保存新密钥") : tr(locale, "写入保险箱")}
            </button>
          </div>
        </form>
      )}
      {message && <div className="context-note" role="status">{message}</div>}
    </DetailDrawer>
  );
}

const artifactFileDownload =
  /^\/api\/v1\/projects\/[a-z0-9][a-z0-9_.-]*\/(?:artifacts\/[a-z0-9][a-z0-9_.-]*\/files\/|files\/)sha256(?::|%3a)[a-f0-9]{64}$/i;

type AssetPreviewKind = "text" | "html" | "image" | "video" | "audio" | "pdf" | "office" | "unsupported";

const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  aac: "audio/aac",
  avif: "image/avif",
  bmp: "image/bmp",
  css: "text/css",
  csv: "text/csv",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  m4a: "audio/mp4",
  md: "text/markdown",
  markdown: "text/markdown",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  ts: "text/typescript",
  txt: "text/plain",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
};

const EXTENSION_BY_MEDIA_TYPE: Record<string, string> = {
  "application/json": "json",
  "application/pdf": "pdf",
  "application/xml": "xml",
  "application/yaml": "yaml",
  "audio/aac": "aac",
  "audio/mp3": "mp3",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "text/css": "css",
  "text/csv": "csv",
  "text/html": "html",
  "text/javascript": "js",
  "text/markdown": "md",
  "text/plain": "txt",
  "text/typescript": "ts",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

function fileExtension(name: string): string {
  return name.toLowerCase().split(".").at(-1) ?? "";
}

function appendMediaTypeExtension(name: string, mediaType?: string): string {
  if (/\.[a-z0-9]{1,12}$/i.test(name)) return name;
  const extension = mediaType ? EXTENSION_BY_MEDIA_TYPE[mediaType.toLowerCase()] : undefined;
  return extension ? `${name}.${extension}` : name;
}

function assetFileName(file: NonNullable<AssetRecord["files"]>[number], index: number, locale = documentLocale()): string {
  const basename = file.path && !file.path.includes("://") ? file.path.split(/[\\/]/).at(-1)?.trim() : undefined;
  const rawName = basename && !basename.includes(":") ? basename : tr(locale, "文件附件 {0}", index + 1);
  const declaredMediaType = assetFileMediaType(file);
  const inferredMediaType = MEDIA_TYPE_BY_EXTENSION[fileExtension(rawName)];
  return appendMediaTypeExtension(rawName, declaredMediaType ?? inferredMediaType);
}

function assetFileMediaType(file: NonNullable<AssetRecord["files"]>[number]): string | undefined {
  if (!file.mediaType || !/^[\w.+-]+\/[\w.+-]+$/.test(file.mediaType)) return undefined;
  return file.mediaType.toLowerCase() === "application/octet-stream" ? undefined : file.mediaType.toLowerCase();
}

function assetFilePreviewKind(name: string, mediaType?: string): AssetPreviewKind {
  const extension = fileExtension(name);
  if (mediaType === "text/html" || mediaType === "application/xhtml+xml" || extension === "html" || extension === "htm") return "html";
  if (mediaType?.startsWith("text/") || mediaType === "application/json" || mediaType === "application/xml" || ["txt", "md", "markdown", "csv", "json", "xml", "yaml", "yml", "log", "html", "css", "js", "ts"].includes(extension)) return "text";
  if (mediaType?.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"].includes(extension)) return "image";
  if (mediaType?.startsWith("video/") || ["mp4", "webm", "mov", "m4v", "ogg"].includes(extension)) return "video";
  if (mediaType?.startsWith("audio/") || ["mp3", "wav", "m4a", "aac", "flac", "oga"].includes(extension)) return "audio";
  if (mediaType === "application/pdf" || extension === "pdf") return "pdf";
  if (["doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(extension) || mediaType?.includes("word") || mediaType?.includes("spreadsheet") || mediaType?.includes("presentation")) return "office";
  return "unsupported";
}

function assetPreviewLabel(kind: AssetPreviewKind, locale = documentLocale()): string {
  return kind === "text" ? tr(locale, "文本") : kind === "html" ? "HTML" : kind === "image" ? tr(locale, "图片") : kind === "video" ? tr(locale, "视频") : kind === "audio" ? tr(locale, "音频") : kind === "pdf" ? "PDF" : kind === "office" ? "Office" : tr(locale, "文件");
}

function rewriteHtmlAssetLinks(html: string, relatedFiles: ReadonlyMap<string, string>): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  for (const script of document.querySelectorAll("script")) script.remove();
  for (const element of document.querySelectorAll<HTMLElement>("[href], [src]")) {
    const attribute = element.hasAttribute("href") ? "href" : "src";
    const reference = element.getAttribute(attribute)?.trim();
    if (!reference || /^(?:[a-z]+:|\/\/|#)/i.test(reference)) continue;
    const [fileName] = reference.split("#", 1);
    const name = fileName.replaceAll("\\", "/").split("/").at(-1) ?? fileName;
    const target = relatedFiles.get(name);
    if (target) {
      element.setAttribute(attribute, target);
      if (element.tagName === "A") {
        element.setAttribute("data-mao-download-name", name);
      }
    }
  }
  if (relatedFiles.size) {
    const bridge = document.createElement("script");
    bridge.textContent = `document.addEventListener("click", function(event) {
      var link = event.target.closest("a[data-mao-download-name]");
      if (!link) return;
      event.preventDefault();
      parent.postMessage({ type: "mao-asset-download", name: link.getAttribute("data-mao-download-name") }, "*");
    }, true);`;
    document.body.append(bridge);
  }
  return `<!doctype html>${document.documentElement.outerHTML}`;
}

function AssetFilePreview({ file, name, url, mediaType, relatedFiles: relatedFileMap, locale }: {
  locale: Locale;
  file: NonNullable<AssetRecord["files"]>[number];
  name: string;
  url: string;
  mediaType?: string;
  relatedFiles?: ReadonlyMap<string, string>;
}): ReactElement {
  const kind = assetFilePreviewKind(name, mediaType);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [json, setJson] = useState<unknown[] | Record<string, unknown>>();
  const [objectUrl, setObjectUrl] = useState<string>();
  const relatedFiles = relatedFileMap ?? new Map<string, string>();
  const htmlFrameRef = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);

  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }, [objectUrl]);

  useEffect(() => {
    if (!open || kind !== "html") return;
    const handleMessage = (event: MessageEvent<{ type?: unknown; name?: unknown }>) => {
      if (event.source !== htmlFrameRef.current?.contentWindow || event.data?.type !== "mao-asset-download") return;
      const name = typeof event.data.name === "string" ? event.data.name : "";
      const target = relatedFiles.get(name);
      if (!target) return;
      void downloadAssetFile(target, name).catch((cause) => {
        setError(cause instanceof Error ? cause.message : tr(locale, "无法下载资产文件"));
      });
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [kind, open, relatedFiles]);

  const preview = async () => {
    if (kind === "office") {
      const viewerUrl = `https://view.officeapps.live.com/op/view.aspx?src=${encodeURIComponent(new URL(url, window.location.origin).toString())}`;
      window.open(viewerUrl, "_blank", "noopener,noreferrer");
      return;
    }
    setOpen(true);
    if (loaded.current || loading || kind === "unsupported") return;
    setLoading(true);
    setError("");
    try {
      const blob = await fetchAssetFile(url);
      const typedBlob = mediaType && blob.type !== mediaType ? new Blob([await blob.arrayBuffer()], { type: mediaType }) : blob;
      if (kind === "text") {
        const value = await typedBlob.text();
        setText(value.slice(0, 2_000_000));
        if ((mediaType === "application/json" || fileExtension(name) === "json") && value.length <= 2_000_000) {
          try {
            const data = JSON.parse(value);
            if (data && typeof data === "object") setJson(data);
          } catch { /* Invalid JSON remains readable as plain text. */ }
        }
      } else if (kind === "html") {
        const value = rewriteHtmlAssetLinks(await typedBlob.text(), relatedFiles);
        setObjectUrl(URL.createObjectURL(new Blob([value], { type: "text/html" })));
      } else {
        setObjectUrl(URL.createObjectURL(typedBlob));
      }
      loaded.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr(locale, "文件预览失败"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="asset-file-preview">
      <div className="asset-file-actions">
        <button type="button" className="text-button" onClick={() => void preview()} disabled={loading || kind === "unsupported"}>
          {loading ? tr(locale, "加载预览中…") : open ? tr(locale, "刷新预览") : tr(locale, "预览{0}", assetPreviewLabel(kind, locale))}
        </button>
        {kind === "office" && <small>{tr(locale, "通过 Microsoft 365 Web Viewer 打开")}</small>}
      </div>
      {open && (
        <AssetPreviewDialog title={name} kind={mediaType ?? tr(locale, "文件")} file locale={locale} onClose={() => setOpen(false)}>
          {error && <div className="context-note" role="status">{error}</div>}
          {!error && loading && <LoadingIndicator label={tr(locale, "正在读取文件…")} />}
          {!error && !loading && (json ? <StructuredPreview content={json} raw={text} locale={locale} /> : (
            <div className={`asset-preview-surface asset-preview-surface-${kind}`}>
              {kind === "text" && <pre className="asset-preview-text">{text || tr(locale, "文件为空")}</pre>}
              {kind === "html" && objectUrl && <iframe ref={htmlFrameRef} className="asset-preview-frame" src={objectUrl} sandbox="allow-scripts" title={tr(locale, "预览 {0}", name)} />}
              {kind === "image" && objectUrl && <img className="asset-preview-image" src={objectUrl} alt={name} />}
              {kind === "video" && objectUrl && <video className="asset-preview-media" src={objectUrl} controls preload="metadata" />}
              {kind === "audio" && objectUrl && <audio className="asset-preview-media" src={objectUrl} controls preload="metadata" />}
              {kind === "pdf" && objectUrl && <iframe className="asset-preview-frame" src={objectUrl} title={tr(locale, "预览 {0}", name)} />}
              {!objectUrl && kind !== "text" && <span className="field-hint">{tr(locale, "文件内容为空")}</span>}
            </div>
          ))}
        </AssetPreviewDialog>
      )}
      {file.digest && <small className="asset-file-digest">{file.digest}</small>}
    </div>
  );
}

function AssetFiles({ files, relatedAssets = [], locale }: { files: NonNullable<AssetRecord["files"]>; relatedAssets?: AssetRecord[]; locale: Locale }) {
  const [downloading, setDownloading] = useState<string>();
  const [error, setError] = useState("");
  const downloadableFiles = new Map<string, string>();
  const addDownloadableFile = (file: NonNullable<AssetRecord["files"]>[number], index: number) => {
    const name = assetFileName(file, index, locale);
    const url = file.download && artifactFileDownload.test(file.download) ? file.download : undefined;
    if (!url) return;
    downloadableFiles.set(name, url);
    const rawPath = file.path && !file.path.includes("://") ? file.path.replaceAll("\\", "/").split("/").at(-1)?.trim() : undefined;
    if (rawPath && rawPath !== name) downloadableFiles.set(rawPath, url);
  };
  files.forEach((file, index) => {
    addDownloadableFile(file, index);
  });
  relatedAssets.forEach((item) => item.files?.forEach(addDownloadableFile));
  async function download(url: string, name: string) {
    setDownloading(url);
    setError("");
    try {
      await downloadAssetFile(url, name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr(locale, "无法下载资产文件"));
    } finally {
      setDownloading(undefined);
    }
  }
  return (
    <details className="detail-collapse" open>
      <summary>{tr(locale, "文件附件")}</summary>
      <ul className="check-list">
        {files.map((file, index) => {
          const name = assetFileName(file, index, locale);
          const url = file.download && artifactFileDownload.test(file.download) ? file.download : undefined;
          const mediaType = assetFileMediaType(file);
          const resolvedMediaType = mediaType ?? MEDIA_TYPE_BY_EXTENSION[fileExtension(name)];
          return (
            <li key={`${file.ref}-${index}`} className="breakable">
              {url ? (
                <div className="asset-file-entry">
                  <div className="asset-file-heading">
                    <strong>{name}</strong>
                    <button
                      className="text-button"
                      type="button"
                      onClick={() => void download(url, name)}
                      disabled={Boolean(downloading)}
                      aria-label={tr(locale, "下载 {0}", name)}
                    >
                      {downloading === url ? tr(locale, "下载中…") : tr(locale, "下载")}
                    </button>
                  </div>
                  <AssetFilePreview file={file} name={name} url={url} mediaType={resolvedMediaType} relatedFiles={downloadableFiles} locale={locale} />
                </div>
              ) : (
                <strong>{name}</strong>
              )}
              {resolvedMediaType && (
                <>
                  {" "}
                  <small>{resolvedMediaType}</small>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <div role="status" className="context-note">
          {error}
        </div>
      )}
    </details>
  );
}

function projectSourceKindLabel(kind: string, locale = documentLocale()): string {
  if (kind === "repo_url") return tr(locale, "代码仓库");
  if (kind === "uploaded_file") return tr(locale, "已上传文件");
  if (kind === "local_folder") return tr(locale, "本地文件夹");
  return kind;
}

function projectSourceMetadataValue(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value); } catch { return String(value ?? ""); }
}

function ProjectSourceEditor({ details, onSaved }: { details: ProjectSourceDetails; onSaved: () => Promise<void> }): ReactElement {
  const locale = useLocale();
  const [projectName, setProjectName] = useState(details.project_name);
  const [requirements, setRequirements] = useState(details.requirements ?? "");
  const [sources, setSources] = useState(details.sources);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    setProjectName(details.project_name);
    setRequirements(details.requirements ?? "");
    setSources(details.sources);
    setMessage("");
  }, [details]);

  const updateSource = (id: string, patch: Partial<ProjectSourceDetails["sources"][number]>) => {
    setSources((current) => current.map((source) => source.id === id ? { ...source, ...patch } : source));
  };
  const updateMetadata = (id: string, key: string, value: string) => {
    setSources((current) => current.map((source) => source.id === id ? { ...source, metadata: { ...source.metadata, [key]: value } } : source));
  };
  const save = async () => {
    if (!projectName.trim() || saving) return;
    setSaving(true);
    setMessage("");
    try {
      const updated = await updateProjectSource(details.project_id, {
        name: projectName.trim(),
        requirements: requirements.trim() || null,
        sources: sources.map((source) => ({
          id: source.id,
          metadata: source.metadata,
          ...(source.kind === "repo_url" ? { repo_url: source.repoUrl?.trim() || null } : {}),
          ...(source.kind === "uploaded_file" ? { file_ref: source.fileRef?.trim() || null } : {}),
        })),
      });
      setProjectName(updated.name);
      setSources(updated.sources);
      setRequirements(typeof updated.metadata?.requirements === "string" ? updated.metadata.requirements : "");
      await onSaved();
      setMessage(tr(locale, "项目来源已保存，审计信息已刷新。"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : tr(locale, "项目来源保存失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="project-source-editor" aria-label={tr(locale, "项目来源详情")}>
      <div className="project-source-editor-head">
        <div>
          <span className="eyebrow">{tr(locale, "项目来源")}</span>
          <h3>{tr(locale, "项目来源详情")}</h3>
        </div>
        <small>{tr(locale, "{0} 个来源", sources.length)}</small>
      </div>
      <label className="config-field">
        <span>{tr(locale, "项目名称")}</span>
        <input value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={200} />
      </label>
      <label className="config-field">
        <span>{tr(locale, "业务需求")}</span>
        <textarea value={requirements} onChange={(event) => setRequirements(event.target.value)} rows={5} maxLength={20000} placeholder={tr(locale, "项目接入时登记的需求内容")} />
      </label>
      <div className="project-source-cards">
        {sources.map((source) => (
          <article className="project-source-card" key={source.id}>
            <div className="project-source-card-head">
              <strong>{projectSourceKindLabel(source.kind, locale)}</strong>
              <small className="mono breakable">{source.id}</small>
            </div>
            {source.kind === "repo_url" && (
              <label className="config-field">
                <span>{tr(locale, "仓库引用")}</span>
                <input value={source.repoUrl ?? ""} onChange={(event) => updateSource(source.id, { repoUrl: event.target.value })} placeholder="https://…" />
              </label>
            )}
            {source.kind === "uploaded_file" && (
              <label className="config-field">
                <span>{tr(locale, "文件引用")}</span>
                <input value={source.fileRef ?? ""} onChange={(event) => updateSource(source.id, { fileRef: event.target.value })} placeholder="cas://…" />
              </label>
            )}
            {source.kind === "local_folder" && <div className="project-source-readonly">{tr(locale, "本地文件夹由执行环境管理，宿主路径不会在审计界面公开。")}</div>}
            <div className="project-source-metadata">
              <span className="project-source-metadata-title">{tr(locale, "来源字段")}</span>
              {Object.entries(source.metadata).length ? Object.entries(source.metadata).map(([key, value]) => (
                <label className="project-source-metadata-row" key={key}>
                  <span>{key.replaceAll("_", " ")}</span>
                  <input value={projectSourceMetadataValue(value)} onChange={(event) => updateMetadata(source.id, key, event.target.value)} />
                </label>
              )) : <small className="field-hint">{tr(locale, "暂无扩展字段")}</small>}
            </div>
          </article>
        ))}
      </div>
      <button className="primary-button" type="button" disabled={saving || !projectName.trim()} onClick={() => void save()}>
        {saving ? t(locale, "harnessSaving") : tr(locale, "保存项目来源")}
      </button>
      {message && <div className="context-note" role="status">{message}</div>}
    </section>
  );
}

function AssetDrawer({
  asset,
  locale,
  relatedAssets,
  scope,
  onClose,
  onFeedback,
  onAskForeman,
  onProjectSourceSaved,
}: {
  asset: AssetRecord;
  locale: Locale;
  relatedAssets?: AssetRecord[];
  scope?: WebScope;
  onClose: () => void;
  onFeedback: (text: string, ref: string, scope?: WebScope) => Promise<void>;
  onAskForeman: (ref: ContextReference) => void;
  onProjectSourceSaved: () => Promise<void>;
}): ReactElement {
  const lineage = [...new Set([...(asset.lineage ?? []), ...(asset.inputs ?? [])])];
  const outputs = [...new Set(asset.outputs ?? [])];
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState("");
  const assetScope =
    asset.business_system_id || asset.project_id
      ? { business_system_id: asset.business_system_id ?? scope?.business_system_id, project_id: asset.project_id }
      : scope;
  const submitFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    const ref = asset.ref ?? `${asset.record_type ?? "artifact"}://${asset.id}`;
    if (!feedback.trim() || sending) return;
    setSending(true);
    try {
      await onFeedback(feedback.trim(), ref, assetScope);
      setFeedback("");
      setSent(tr(locale, "已交给 Foreman，等待它决定如何改进产线。"));
    } catch (error) {
      setSent(error instanceof Error ? error.message : tr(locale, "反馈发送失败"));
    } finally {
      setSending(false);
    }
  };
  return (
    <DetailDrawer title={assetTitle(asset)} eyebrow={tr(locale, "资产上下文")} onClose={onClose}>
      <div className="passive-card-actions">
        {asset.has_content && <AssetContentPreview key={asset.id} asset={asset} scope={assetScope} title={assetTitle(asset)} locale={locale} />}
        <AskForemanButton
          label={tr(locale, "@引用此{0}向厂长提问", assetRecordLabel(asset, locale))}
          reference={{
            kind: asset.record_type === "material" ? "material" : "artifact",
            id: asset.ref ?? asset.id,
            label: assetTitle(asset),
            summary: `${assetRecordLabel(asset, locale)} (${asset.type})`,
            businessSystemId: asset.business_system_id,
            projectId: asset.project_id,
          }}
          onAsk={onAskForeman}
        />
      </div>
      <div className="context-line">
        <span>{tr(locale, "类型")}</span>
        <strong>
          {assetRecordLabel(asset, locale)} · {asset.type}
        </strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "标识")}</span>
        <strong className="breakable">{asset.id}</strong>
      </div>
      <ResourceLineage id={asset.project_source ? "project:" + asset.project_source.project_id : "artifact:" + asset.id} locale={locale} />
      <div className="context-line">
        <span>{tr(locale, "说明")}</span>
        <strong>{display(asset.description || asset.summary, t(locale, "hiddenUnitNoDescription"))}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "封存")}</span>
        <strong>{asset.sealed ? tr(locale, "已封存") : tr(locale, "处理中")}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "验证批次")}</span>
        <strong className="breakable">{display(asset.validation_epoch, tr(locale, "未声明"))}</strong>
      </div>
      <div className="context-line">
        <span>{t(locale, "factoryJoinSource")}</span>
        <strong>{display(asset.source?.run, tr(locale, "暂无"))}</strong>
      </div>
      <div className="context-line">
        <span>{tr(locale, "来源节点")}</span>
        <strong>{display(asset.source?.node, tr(locale, "暂无"))}</strong>
      </div>
      <section className="asset-lineage" aria-label={tr(locale, "产物物料流转图")}>
        <span className="eyebrow">{tr(locale, "物料流转")}</span>
        <div className="asset-flow-track">
          {lineage.length ? (
            <>
              {lineage.map((ref, index) => (
                <span className="asset-flow-node" key={`input-${ref}-${index}`}>
                  {ref}
                </span>
              ))}
              <b>→</b>
            </>
          ) : (
            <span className="asset-flow-node muted">{tr(locale, "起点由项目定义")}</span>
          )}
          <span className="asset-flow-node current">{assetTitle(asset)}</span>
          {outputs.map((ref, index) => (
            <Fragment key={`output-${ref}-${index}`}>
              <b>→</b>
              <span className="asset-flow-node">{ref}</span>
            </Fragment>
          ))}
        </div>
      </section>
      {asset.project_source && <ProjectSourceEditor details={asset.project_source} onSaved={onProjectSourceSaved} />}
      {asset.files?.length ? <AssetFiles files={asset.files} relatedAssets={relatedAssets} locale={locale} /> : null}
      <form className="secret-form" onSubmit={submitFeedback}>
        <label className="config-field">
          <span>{tr(locale, "对这个产物的改进意见")}</span>
          <textarea
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            placeholder={tr(locale, "描述结果哪里不满意，Foreman 会调整产线。")}
            rows={4}
          />
        </label>
        <button className="primary-button" type="submit" disabled={!feedback.trim() || sending}>
          {sending ? tr(locale, "发送中…") : tr(locale, "让 Foreman 改进")}
        </button>
        {sent && <div className="context-note">{sent}</div>}
      </form>
    </DetailDrawer>
  );
}

function ConstitutionDrawer({
  currentText,
  onClose,
  onSent,
}: {
  currentText: string;
  onClose: () => void;
  onSent: (result: { message?: TalkMessage; foremanTurn?: ForemanTurn }) => void;
}): ReactElement {
  const locale = useLocale();
  const [change, setChange] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (busy || !change.trim()) return;
    setBusy(true);
    setError("");
    try {
      onSent(await sendConstitutionToForeman(change.trim(), currentText));
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 403 ? tr(locale, "需要管理员权限才能提交修改方案。")
        : cause instanceof Error ? cause.message : tr(locale, "发送失败，请重试。"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DetailDrawer title={tr(locale, "宪法修改方案")} className="constitution-drawer" onClose={onClose}>
      <label className="config-field">
        <textarea autoFocus aria-label={tr(locale, "修改方案")} rows={2} maxLength={2000} value={change} readOnly={busy}
          onChange={(event) => setChange(event.target.value)} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="primary-button" type="button" disabled={busy || !change.trim()} onClick={() => void submit()}>
        {busy ? tr(locale, "发送中…") : tr(locale, "发送给厂长")}
      </button>
    </DetailDrawer>
  );
}

export function App(): ReactElement {
  const initialLayout = useRef(readLayout());
  const [page, setPage] = useState<Page>("dashboard");
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [bootstrapFailure, setBootstrapFailure] = useState<{ scopeKey: string; message: string }>();
  const [connection, setConnection] = useState("connecting");
  const [error, setError] = useState("");
  const [scope, setScope] = useState<Scope>("factory");
  const [factoryRunFilter, setFactoryRunFilter] = useState<FactoryRunFilter>("all");
  const [workarea, setWorkarea] = useState<string | null>(null);
  const [workareaGraph, setWorkareaGraph] = useState<Graph | null>(null);
  const [workareaLoadError, setWorkareaLoadError] = useState("");
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [selectedFactoryNodeIds, setSelectedFactoryNodeIds] = useState<string[]>([]);
  const [layout, setLayout] = useState<LayoutState>(initialLayout.current);
  const [theme, setTheme] = useState<ThemeMode>(initialLayout.current.theme ?? "light");
  const factoryLocale = bootstrap?.languagePreferences?.uiLocale ?? bootstrap?.platform_settings?.uiLocale;
  const locale = isLocale(layout.uiLocale) ? layout.uiLocale : isLocale(factoryLocale) ? factoryLocale : "zh-CN";
  const [sidebarOpen, setSidebarOpen] = useState(initialLayout.current.sidebarCollapsed === false);
  const [sidebarDocking, setSidebarDocking] = useState(false);
  const [sidebarDock, setSidebarDock] = useState<"left" | "right">(initialLayout.current.sidebarDock ?? "left");
  const [maoTop, setMaoTop] = useState(() => visibleMaoTop(initialLayout.current.maoTop));
  const previousSidebarOpen = useRef(sidebarOpen);
  useLayoutEffect(() => {
    if (previousSidebarOpen.current === sidebarOpen) return;
    previousSidebarOpen.current = sidebarOpen;
    document.querySelector<HTMLButtonElement>(sidebarOpen ? "#main-navigation .nav-item.active" : ".mao-float")
      ?.focus({ preventScroll: true });
  }, [sidebarOpen]);
  const [foremanOpen, setForemanOpen] = useState(false);
  const [browserAuthorization,setBrowserAuthorization] = useState<string>();
  const priorPage = useRef<Page>("dashboard");
  const browserPreferences = useBrowserPreferences();
  const showBrowserWorkbench = !!(browserPreferences.status?.enabled && browserPreferences.status.showWorkbench)
    || browserPreferences.status?.desktop === "watch" || browserPreferences.status?.desktop === "paused";
  useEffect(() => {
    if (page === "browser" && browserPreferences.status && !(browserAuthorization ? browserPreferences.status.enabled : showBrowserWorkbench)) setPage(priorPage.current);
  }, [page, browserPreferences.status, showBrowserWorkbench, browserAuthorization]);
  const [talk, setTalk] = useState<TalkMessage[]>([]);
  const [recoveryRevision, setRecoveryRevision] = useState(0);
  const talkRef = useRef(talk);
  talkRef.current = talk;
  const [draftFor] = useState(createForemanDrafts);
  const [selectedSession, setSelectedSession] = useState<Session>();
  const foremanDraft = draftFor(selectedSession?.id);
  const [settingsSection, setSettingsSection] = useState<string>();
  const [logCategory, setLogCategory] = useState<WebLogCategory>("all");
  const [harnessConfigRole, setHarnessConfigRole] = useState<"operator" | "foreman" | null>(null);
  const [harnessConfigRuntime, setHarnessConfigRuntime] = useState("");
  const [activeAsset, setActiveAsset] = useState<AssetRecord | null>(null);
  const [foremanRun, setForemanRun] = useState<{ systemId: string; runId: string; unitRunId?: string }>();
  const [activeSecret, setActiveSecret] = useState<SecretRecord | null>(null);
  const [activeLog, setActiveLog] = useState<EventRecord | null>(null);
  const [activeActionCardId, setActiveActionCardId] = useState<string | null>(null);
  const dismissedActionCards = useRef(new Set<string>());
  const [constitutionOpen, setConstitutionOpen] = useState(false);
  const [packagePanel, setPackagePanel] = useState<{ action: "import" | "accept"; systemId?: string; bundleId?: string } | null>(null);
  const [liveReplies, setLiveReplies] = useState<Record<string, TalkMessage>>({});
  const [foremanTurns, setForemanTurns] = useState<Record<string, ForemanTurn>>({});
  const cancelledTurns = useRef(new Set<string>());
  const [eventStart, setEventStart] = useState<{ scopeKey: string; cursor: string }>();
  const foremanCursor = useRef<number | null>(null);
  const liveEventCursor = useRef<{ scopeKey: string; seq: number } | null>(null);
  const [workareaRevision, setWorkareaRevision] = useState(0);
  const [factoryGraphRevision, setFactoryGraphRevision] = useState(0);
  const [runRevision, setRunRevision] = useState(0);
  const [scheduledTaskRevision, setScheduledTaskRevision] = useState(0);
  const refreshRecovery = useCallback(() => {
    setRecoveryRevision(value => value + 1);
    setRunRevision(value => value + 1);
    setScheduledTaskRevision(value => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      const history = foremanDraft.getSnapshot().history;
      const sources = talkRef.current.filter(item => faultThreadKey(item));
      const selected = history && faultThreadKey(history.message) ? history : undefined;
      if (!sources.length && !selected) return;
      try {
        const recent = await getTalk(signal);
        if (signal.aborted) return;
        const load = (cursor?: string) => getForemanHistory(cursor, signal, selectedSession?.id);
        const updates = await faultUpdates(sources, recent, load);
        if (signal.aborted) return;
        if (updates.size) setTalk(current => current.map(item => item.id && updates.get(item.id) || item));
        if (!selected || !selected.message.id) return;
        const saved = updates.get(selected.message.id) ??
          (await faultUpdates([selected.message], recent, load, selected.pageCursor)).get(selected.message.id);
        if (signal.aborted || !saved || foremanDraft.getSnapshot().history !== selected) return;
        foremanDraft.update({ history: { ...selected, message: saved,
          messages: selected.messages.map(item => item.id === saved.id ? saved : item) } });
      } catch { /* A later event or reopening the conversation retries the same authorized read. */ }
    }, 80);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [recoveryRevision, foremanOpen, foremanDraft, selectedSession?.id]);
  const [recycleRevision, setRecycleRevision] = useState(0);
  const [stopPending, setStopPending] = useState(false);
  const [upstreamRevision, setUpstreamRevision] = useState(0);
  const [conversionRevision, setConversionRevision] = useState(0);
  const [assetRevision, setAssetRevision] = useState(0);
  const [assetsRefreshing, setAssetsRefreshing] = useState(false);
  const activeWorkarea = useRef<string | null>(null);
  const bootstrapRequest = useRef<AbortController | null>(null);
  const logCursor = useRef<number | undefined>(undefined);
  const scopeKey = scope === "workarea" ? workarea ?? "" : "";
  const registryWorkarea = Boolean(
    bootstrap?.graph.factory.nodes.find((node) => node.id === scopeKey)?.metadata?.line,
  );
  const activeWebScope = useCallback(
    (): WebScope | undefined => (scopeKey && !registryWorkarea ? { business_system_id: scopeKey } : undefined),
    [scopeKey, registryWorkarea],
  );

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.catBackground = layout.showCatBackground === false ? "off" : "on";
  }, [layout.showCatBackground]);

  useEffect(() => {
    setActiveAsset(null);
    setForemanRun(undefined);
  }, [page, scopeKey]);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = "MAO · " + t(locale, "dashboardHint");
    document.querySelector('meta[name="description"]')?.setAttribute("content", t(locale, "composeHint"));
  }, [locale]);

  useEffect(() => {
    if (connection !== "connected") {
      setActiveActionCardId(null);
      return;
    }
    const cards = (bootstrap?.human_action_cards ?? [])
      .filter((card) => (card.status === "open" || card.status === "claimed") && !dismissedActionCards.current.has(card.id))
      .sort((left, right) => {
        const priority = (value?: string) => value === "blocking" ? 0 : value === "important" ? 1 : 2;
        return priority(left.priority) - priority(right.priority) || left.createdAt.localeCompare(right.createdAt);
      });
    if (activeActionCardId && !cards.some((card) => card.id === activeActionCardId)) setActiveActionCardId(null);
    if (!activeActionCardId && cards[0]) setActiveActionCardId(cards[0].id);
  }, [bootstrap?.human_action_cards, activeActionCardId, connection]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        setForemanOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const rememberTurn = useCallback((turn: ForemanTurn, event?: string) => {
    if (event === "foreman.message.requeued") cancelledTurns.current.delete(turn.id);
    if (turn.status === "cancelled") {
      cancelledTurns.current.add(turn.id);
      setLiveReplies((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== turn.id)));
    }
    setForemanTurns((current) => mergeForemanTurn(current, turn, event));
  }, []);

  const rememberPlan = useCallback((inboxId: string, plan: ForemanPlan | null) => {
    setBootstrap((current) => {
      if (!current) return current;
      const plans = current.foremanPlans ?? [];
      const previous = plans.find((item) => item.inboxId === inboxId);
      if (previous && plan && (previous.version > plan.version ||
        previous.version === plan.version && previous.status === "executing" && plan.status !== "executing")) return current;
      return { ...current, foremanPlans: [...plans.filter((item) => item.inboxId !== inboxId), ...(plan ? [plan] : [])] };
    });
  }, []);

  const rememberPlanMode = useCallback((enabled: boolean) => {
    setBootstrap((current) => current ? { ...current, foreman: { ...current.foreman, planMode: enabled } } : current);
  }, []);

  // Workarea snapshots describe the canvas. Only a factory snapshot can
  // replace the shared conversation, including its plans and active turns.
  const applySnapshot = useCallback((next: Bootstrap, keepLogs: boolean) => {
    const unit = activeWebScope()?.business_system_id;
    const fresh = Number(next.eventCursor ?? 0) >= (foremanCursor.current ?? 0);
    const currentConversation = !unit && fresh;
    setBootstrap((current) => {
      if (!current) return next;
      const cards = next.human_action_cards ?? [];
      const cardIds = new Set(cards.map(card => card.id));
      const outsideQuestions = (current.human_action_cards ?? []).filter(card =>
        card.kind === "foreman_question" && card.businessSystemId && card.businessSystemId !== unit && !cardIds.has(card.id));
      return {
        ...next,
        logs: keepLogs ? current.logs : next.logs,
        ...(!currentConversation && {
          talk: current.talk, foremanTurns: current.foremanTurns, foremanPlans: current.foremanPlans,
          pendingForemanReplies: current.pendingForemanReplies,
          human_action_cards: fresh ? [...cards, ...outsideQuestions] : current.human_action_cards,
          foreman: { ...next.foreman, planMode: current.foreman.planMode },
        }),
      };
    });
    if (!currentConversation) return;
    setTalk(next.talk ?? []);
    setForemanTurns(Object.fromEntries((next.foremanTurns ?? []).map((turn) => [turn.messageId, turn])));
    cancelledTurns.current = new Set(
      (next.foremanTurns ?? []).filter(({ status }) => status === "cancelled").map(({ id }) => id),
    );
  }, [activeWebScope]);

  const retry = useCallback(async () => {
    bootstrapRequest.current?.abort();
    const request = new AbortController();
    bootstrapRequest.current = request;
    setBootstrapFailure(undefined);
    try {
      const next = await getBootstrap(activeWebScope(), request.signal);
      if (request.signal.aborted) return;
      const seq = Number(next.eventCursor ?? 0);
      const live = liveEventCursor.current;
      const newScope = live?.scopeKey !== scopeKey;
      setError("");
      applySnapshot(next, !newScope && seq < live.seq);
      if (foremanCursor.current === null) {
        foremanCursor.current = seq;
        setLiveReplies(
          Object.fromEntries(
            Object.entries(next.pendingForemanReplies ?? {})
              .filter(([id]) => !cancelledTurns.current.has(id))
              .map(([id, body]) => [
                id,
                {
                  id: `live-${id}`,
                  role: "foreman",
                  body,
                  state: tr(locale, "回复中"),
                  metadata: { inbox_id: id },
                },
              ]),
          ),
        );
      }
      if (newScope) {
        liveEventCursor.current = { scopeKey, seq };
        logCursor.current = next.logs.reduce<number | undefined>(
          (highest, event) => (event.seq === undefined ? highest : Math.max(highest ?? 0, event.seq)),
          next.eventCursor,
        );
        setEventStart({ scopeKey, cursor: String(seq) });
        setConnection(next.connection.state);
      }
    } catch (cause) {
      if (request.signal.aborted) return;
      setConnection("exception");
      const message = cause instanceof Error ? cause.message : tr(locale, "无法连接本地服务");
      if (liveEventCursor.current?.scopeKey !== scopeKey) setBootstrapFailure({ scopeKey, message });
      else setError(message);
    }
  }, [activeWebScope, applySnapshot, scopeKey]);

  const updateOperatorNode = useCallback((unitId: string, binding: OperatorBindingView) => {
    setWorkareaGraph((current) =>
      current && current.id === binding.businessSystemId
        ? {
            ...current,
            nodes: current.nodes.map((node) => (node.id === unitId ? { ...node, operatorBinding: binding } : node)),
          }
        : current,
    );
  }, []);

  const refreshLive = useCallback(
    async (signal: AbortSignal, eventType: string, eventData?: Record<string, unknown>) => {
      if (signal.aborted) return;
      const type = typeof eventData?.type === "string" ? eventData.type : eventType;
      if (type === "business-system.deleted" || type === "business-system.restored") {
        setRecycleRevision((revision) => revision + 1);
        if (type === "business-system.deleted" && typeof eventData?.id === "string") {
          setSelected((current) => current?.id === eventData.id ? null : current);
          setSelectedFactoryNodeIds((current) => current.filter((id) => id !== eventData.id));
          if (activeWorkarea.current === eventData.id) {
            setScope("factory");
            setWorkarea(null);
            setWorkareaGraph(null);
            setSelected(null);
            setWorkareaLoadError("");
            return;
          }
        }
      }
      if (type.startsWith("foreman.patrol.")) {
        setScheduledTaskRevision((revision) => revision + 1);
        return;
      }
      if (recoveryEvent(type)) setRecoveryRevision(value => value + 1);
      if (type.startsWith("operator.fault.external_")) {
        setScheduledTaskRevision((revision) => revision + 1);
        setRunRevision((revision) => revision + 1);
        return;
      }
      const scheduleChanged = ["operator.run.completed", "run.unit.completed", "run.completed", "business-system.updated", "platform.settings.updated"].includes(type)
        || /^business[.-]run\.(cancelled|retried)$/.test(type);
      const scheduledReviewQueued = type === "talk.message.created"
        && (eventData?.metadata as Record<string, unknown> | undefined)?.kind === "foreman_patrol";
      if (scheduleChanged || scheduledReviewQueued) setScheduledTaskRevision((revision) => revision + 1);
      const inboxId =
        typeof eventData?.inboxId === "string"
          ? eventData.inboxId
          : typeof eventData?.inbox_id === "string"
            ? eventData.inbox_id
            : undefined;
      if (type === "foreman.plan-mode.updated" && typeof eventData?.enabled === "boolean") {
        rememberPlanMode(eventData.enabled);
        return;
      }
      if (type === "foreman.plan.updated" && inboxId && eventData) {
        const plan = eventData.plan as ForemanPlan | null | undefined;
        if (plan === null || plan?.inboxId === inboxId && typeof plan.body === "string" && Array.isArray(plan.entries)) rememberPlan(inboxId, plan);
        return;
      }
      if (type.startsWith("foreman.message.")) {
        const requeued = type === "foreman.message.requeued" || type === "foreman.message.resumed";
        const turn = readForemanTurn(requeued ? { ...eventData, status: "queued" } : eventData);
        if (turn) {
          rememberTurn(turn, type);
          if (requeued) {
            setLiveReplies((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== turn.id)));
          } else if (turn.status === "claimed" || turn.status === "processing") {
            try {
              const messages = await getTalk(signal);
              if (signal.aborted) return;
              setTalk((current) => {
                if (current.some(({ id }) => id === turn.messageId)) return current;
                const source = messages.find(({ id }) => id === turn.messageId);
                return source ? [...current, source] : current;
              });
            } catch { /* Bootstrap can restore the source on reconnect. */ }
          }
        }
        return;
      }
      if (type === "foreman.runtime.blocked" && typeof inboxId === "string") {
        const reason = typeof eventData?.reason === "string" ? eventData.reason : tr(locale, "可信 Foreman 运行环境不可用");
        setForemanTurns((current) => {
          const previous = Object.values(current).find((turn) => turn.id === inboxId);
          return previous
            ? { ...current, [previous.messageId]: { ...previous, businessStatus: "blocked_environment", businessReason: reason } }
            : current;
        });
        return;
      }
      if (type === "foreman.session.failed" && typeof inboxId === "string") {
        const turn = readForemanTurn(eventData);
        if (turn) rememberTurn(turn);
        if (!cancelledTurns.current.has(inboxId)) {
          const reason = typeof eventData?.reason === "string" ? eventData.reason : tr(locale, "厂长会话中断");
          setLiveReplies((current) => ({
            ...current,
            [inboxId]: {
              id: `live-${inboxId}`,
              role: "foreman",
              body: current[inboxId]?.body || reason,
              state: tr(locale, "会话失败"),
              metadata: { inbox_id: inboxId },
            },
          }));
        }
        return;
      }
      if (
        type === "business-unit.binding.changed" &&
        typeof eventData?.unitId === "string" &&
        eventData.binding &&
        typeof eventData.binding === "object"
      ) {
        updateOperatorNode(eventData.unitId, eventData.binding as OperatorBindingView);
        return;
      }
      if (activeWorkarea.current && (["business.resource.revoked", "business.resource.bound"].includes(type) ||
        ["business-unit.script.changed", "business-unit.machine.published", "business-unit.machine.workflow.rolled-back"].includes(type)
        && eventData?.businessSystemId === activeWorkarea.current)) {
        setWorkareaRevision((revision) => revision + 1);
        return;
      }
      if (type === "business-conversion.created") {
        if (eventData?.businessSystemId === activeWorkarea.current) setConversionRevision((revision) => revision + 1);
        return;
      }
      if (type === "business-system.graph.updated" || type === "business.graph.published" || type === "business.architecture.updated") {
        if ((eventData?.businessSystemId ?? eventData?.id) === activeWorkarea.current)
          setWorkareaRevision((revision) => revision + 1);
        return;
      }
      if (type === "factory.link.connected" || type === "factory.link.disconnected") {
        setFactoryGraphRevision((revision) => revision + 1);
        if (eventData?.targetSystemId === activeWorkarea.current) setUpstreamRevision((revision) => revision + 1);
        return;
      }
      if (type === "business-unit.activity.changed" || /^(?:business[.-]run\.|run\.|operator\.run\.|machine\.run\.)/.test(type) || type === "job.state") {
        setFactoryGraphRevision((revision) => revision + 1);
        if (activeWorkarea.current) setWorkareaRevision((revision) => revision + 1);
        if (type === "business-unit.activity.changed") {
          setRunRevision((revision) => revision + 1);
          return;
        }
      }
      if (
        type === "harness.profile.verification.completed" &&
        typeof eventData?.id === "string" &&
        eventData.verification &&
        typeof eventData.verification === "object"
      ) {
        const verification = eventData.verification as HarnessProfile["verification"];
        const id = eventData.id;
        setBootstrap((current) =>
          current
            ? {
                ...current,
                harness_profiles: current.harness_profiles?.map((item) => (item.id === id ? { ...item, verification } : item)),
              }
            : current,
        );
        return;
      }
      if (
        (type === "talk.foreman.replied" || type === "talk.message.created") &&
        typeof eventData?.id === "string" &&
        typeof eventData.body === "string"
      ) {
        const messageMetadata =
          eventData.metadata && typeof eventData.metadata === "object" ? (eventData.metadata as Record<string, unknown>) : {};
        const messageAt = typeof eventData.createdAt === "string"
          ? eventData.createdAt
          : typeof eventData.created_at === "string"
            ? eventData.created_at
            : typeof eventData.at === "string"
              ? eventData.at
              : undefined;
        const message = {
          id: eventData.id,
          body: eventData.body,
          role: typeof eventData.role === "string" ? eventData.role : "foreman",
          metadata: typeof eventData.inboxId === "string" ? { ...messageMetadata, inbox_id: eventData.inboxId } : messageMetadata,
          ...(messageAt ? { createdAt: messageAt, at: messageAt } : {}),
        };
        setTalk((current) => [...current.filter((item) => item.id !== message.id), message]);
        if (typeof inboxId === "string")
          setLiveReplies((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== inboxId)));
        return;
      }
      if (type === "foreman.reply.delta" && typeof inboxId === "string" && typeof eventData?.text === "string") {
        if (cancelledTurns.current.has(inboxId)) return;
        const text = eventData.text;
        setLiveReplies((current) => ({
          ...current,
          [inboxId]: {
            id: `live-${inboxId}`,
            role: "foreman",
            body: (current[inboxId]?.body ?? "") + text,
            state: tr(locale, "回复中"),
            metadata: { inbox_id: inboxId },
          },
        }));
        return;
      }
      if (
        type === "project.intake.created" &&
        activeWorkarea.current &&
        eventData?.businessSystemId === activeWorkarea.current
      ) {
        setWorkareaRevision((revision) => revision + 1);
      }
      const normalized = `${type} ${String(eventData?.kind ?? "")}`.toLowerCase();
      try {
        if (type.startsWith("human-action.") && activeWebScope()) {
          // A paused conversation may need an upload or an answer for another
          // unit. Use the same authorized set of cards as the factory drawer.
          const next = await getBootstrap(undefined, signal);
          if (!signal.aborted) setBootstrap(current => current ? { ...current, human_action_cards: next.human_action_cards } : current);
          return;
        }
        if (type === "harness.profile.saved" && eventData?.role === "operator") {
          if (activeWorkarea.current) setWorkareaRevision((revision) => revision + 1);
          const next = await getBootstrap(activeWebScope(), signal);
          if (signal.aborted) return;
          setBootstrap((current) => (current ? { ...current, harness_profiles: next.harness_profiles } : current));
          return;
        }
        if (type === "artifact.created" || type === "material.created") {
          setAssetRevision((revision) => revision + 1);
          return;
        }
        if (normalized.includes("talk")) {
          const messages = await getTalk(signal);
          if (signal.aborted) return;
          setTalk(messages);
          setBootstrap((current) => (current ? { ...current, talk: messages } : current));
          return;
        }
        if (
          normalized.includes("event") ||
          normalized.includes("log") ||
          normalized.includes("run") ||
          normalized.includes("job")
        ) {
          if (normalized.includes("run") || normalized.includes("job")) setRunRevision((revision) => revision + 1);
          if (
            normalized.includes("human-action") ||
            String(eventData?.error ?? "").includes("SANDBOX_GRANT_UNSUPPORTED") ||
            type === "run.unit.waiting_resources"
          ) {
            const next = await getBootstrap(activeWebScope(), signal);
            if (!signal.aborted) applySnapshot(next, true);
            return;
          }
          return;
        }
        if (
          normalized.includes("graph") ||
          normalized.includes("asset") ||
          normalized.includes("secret") ||
          normalized.includes("bootstrap") ||
          normalized.includes("project") ||
          normalized.includes("intake") ||
          normalized.includes("business-system") ||
          normalized.includes("conversion") ||
          normalized.includes("runtime") ||
          normalized.includes("improvement") ||
          normalized.includes("operator.signal") ||
          normalized.includes("human-action") ||
          normalized.includes("constitution") ||
          normalized.includes("platform.settings")
        ) {
          const next = await getBootstrap(activeWebScope(), signal);
          if (!signal.aborted) applySnapshot(next, true);
        }
      } catch {
        // SSE is an enhancement. The initial page remains usable while a later event is retried.
      }
    },
    [activeWebScope, applySnapshot, rememberPlan, rememberPlanMode, rememberTurn, updateOperatorNode],
  );

  useEffect(() => {
    void retry();
    return () => bootstrapRequest.current?.abort();
  }, [retry]);

  useEffect(() => {
    if (eventStart?.scopeKey !== scopeKey) return;
    const controller = new AbortController();
    let pending = false;
    let refreshing = false;
    let timer: number | undefined;
    const refreshLogs = async () => {
      refreshing = true;
      pending = false;
      try {
        do {
          const since = logCursor.current;
          const logs = await getLogs(activeWebScope(), since, controller.signal);
          if (controller.signal.aborted) return;
          const next = logs.reduce((highest, event) => Math.max(highest, event.seq ?? 0), since ?? 0);
          if (next > (since ?? 0)) logCursor.current = next;
          setBootstrap((current) => {
            if (!current) return current;
            const merged = new Map((since === undefined ? [] : current.logs).map((event) => [event.id, event]));
            for (const event of logs) merged.set(event.id, event);
            return {
              ...current,
              logs: [...merged.values()].sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0)).slice(-50),
            };
          });
          if (logs.length < LOG_PAGE_SIZE || next === (since ?? 0)) break;
        } while (!controller.signal.aborted);
      } catch {
        // A subsequent event retries from the last successful cursor.
      } finally {
        refreshing = false;
        if (pending && !controller.signal.aborted) scheduleLogs();
      }
    };
    function scheduleLogs() {
      pending = true;
      if (refreshing || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void refreshLogs();
      }, 80);
    }
    const close = subscribeToWorkspaceEvents(
      activeWebScope(), Number(eventStart.cursor), foremanCursor,
      (event) => void refreshLive(controller.signal, event.type, event.data),
      (event) => {
        if (event.id && /^\d+$/.test(event.id)) liveEventCursor.current = { scopeKey, seq: Number(event.id) };
        scheduleLogs();
      },
      (detail) => {
        setConnection((current) => (detail?.fatal ? "exception" : current === "exception" ? current : "degraded"));
      },
      () => {
        setConnection("connected");
        setRecoveryRevision(value => value + 1);
        setScheduledTaskRevision((revision) => revision + 1);
        setRecycleRevision((revision) => revision + 1);
      },
    );
    return () => {
      close();
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [activeWebScope, eventStart, refreshLive, scopeKey]);

  useEffect(() => {
    if (!assetRevision || eventStart?.scopeKey !== scopeKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setAssetsRefreshing(true);
      void getAssetsPage({ signal: controller.signal, scope: activeWebScope() })
        .then(({ items, total, olderCursor }) => {
          if (controller.signal.aborted) return;
          setBootstrap((current) =>
            current
              ? {
                  ...current,
                  assets: items,
                  assetTotal: total,
                  assetOlderCursor: olderCursor,
                }
              : current,
          );
        })
        .catch(() => {
          // Keep the previous page while a later event or retry refreshes the registry.
        }).finally(() => { if (!controller.signal.aborted) setAssetsRefreshing(false); });
    }, 75);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      setAssetsRefreshing(false);
    };
  }, [activeWebScope, assetRevision, eventStart, scopeKey]);

  useEffect(() => {
    if (!factoryGraphRevision || scope !== "factory" || eventStart?.scopeKey !== scopeKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        if (page === "dashboard") {
          const { graph, status, dashboard } = await getBootstrap(undefined, controller.signal);
          if (!controller.signal.aborted) {
            setBootstrap((current) => current ? { ...current, graph: { ...current.graph, factory: graph.factory }, status, dashboard } : current);
          }
        } else {
          const factory = await getGraph("factory", undefined, controller.signal);
          if (!controller.signal.aborted) {
            setBootstrap((current) => current ? { ...current, graph: { ...current.graph, factory } } : current);
          }
        }
      } catch {
        // A later event or bootstrap can refresh the projection.
      }
    }, 50);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [eventStart, factoryGraphRevision, page, scope, scopeKey]);

  useEffect(() => {
    activeWorkarea.current = page === "compose" && scope === "workarea" ? workarea : null;
    if (!activeWorkarea.current) return;
    const controller = new AbortController();
    setWorkareaLoadError("");
    void getGraph("workarea", activeWorkarea.current, controller.signal)
      .then((graph) => {
        if (controller.signal.aborted) return;
        setWorkareaGraph(graph);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setWorkareaLoadError(cause instanceof Error ? cause.message : tr(locale, "生产单元读取失败"));
      });
    return () => controller.abort();
  }, [page, scope, workarea, workareaRevision]);

  useEffect(() => {
    const handleResize = () => setMaoTop(top => visibleMaoTop(top));
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...layout, sidebarCollapsed: !sidebarOpen, sidebarDock, maoTop, theme }));
  }, [layout, sidebarOpen, sidebarDock, maoTop, theme]);

  const scopeReady = eventStart?.scopeKey === scopeKey;
  useEffect(() => {
    if (page !== "settings" || !scopeReady || settingsSection !== "browser") return;
    const panel = document.getElementById("browser-settings");
    if (!panel) return;
    panel.scrollIntoView({ block: "center" });
    (panel.querySelector<HTMLButtonElement>('button[role="switch"]:enabled') ?? panel).focus({ preventScroll: true });
    setSettingsSection(undefined);
  }, [page, scopeReady, settingsSection]);
  // A workarea bootstrap contains only that unit's slice of the factory.
  const factoryGraph = scope === "factory" && !scopeReady ? null : bootstrap?.graph.factory ?? null;
  const activeGraph = scope === "factory" ? factoryGraph : workareaGraph?.id === workarea ? workareaGraph : null;
  const canvasGraph = useProductionCanvas(activeGraph);
  const canvasLoadError = scope === "factory" ? error : workareaLoadError;
  const visibleFactoryNodeIds = useMemo(() => {
    if (!factoryGraph || scope !== "factory" || factoryRunFilter === "all") return undefined;
    return new Set(factoryGraph.nodes
      .filter((node) => (runningWorkstationCount(node) > 0) === (factoryRunFilter === "running"))
      .map(({ id }) => id));
  }, [factoryGraph, factoryRunFilter, scope]);
  const selectedNode = selected && (!visibleFactoryNodeIds || visibleFactoryNodeIds.has(selected.id))
    ? canvasGraph?.nodes.find((node) => node.id === selected.id) ?? null : null;
  const visibleSelectedFactoryNodeIds = useMemo(() => visibleFactoryNodeIds
    ? selectedFactoryNodeIds.filter((id) => visibleFactoryNodeIds.has(id))
    : selectedFactoryNodeIds, [selectedFactoryNodeIds, visibleFactoryNodeIds]);

  const clearScopedSelection = () => {
    setWorkareaGraph(null);
    setWorkareaLoadError("");
    setSelected(null);
    setSelectedFactoryNodeIds([]);
    setPackagePanel(null);
    setActiveAsset(null);
    setActiveSecret(null);
    setActiveLog(null);
  };

  const returnFactory = () => {
    clearScopedSelection();
    setScope("factory");
    setWorkarea(null);
  };

  const navigate = (next: Page) => {
    setPage(next);
    setHarnessConfigRole(null);
    if (next === "dashboard") {
      setFactoryRunFilter("all");
      returnFactory();
    }
    if (next !== "compose") {
      setSelected(null);
    }
  };

  const openDashboardRoute = (key: "running" | "completed" | "workareas" | "exceptions") => {
    if (key === "running") {
      setFactoryRunFilter("running");
      navigate("compose");
      return;
    }
    if (key === "exceptions") {
      setLogCategory("exception");
      navigate("logs");
      return;
    }
    const route = bootstrap?.dashboard?.routes?.[key];
    if (!route) {
      navigate("compose");
      return;
    }
    if (route.filter === "run" || route.filter === "security" || route.filter === "foreman") setLogCategory(route.filter);
    navigate(route.page as Page);
  };

  const openWorkarea = (id: string) => {
    setPage("compose");
    if (workarea === id && scope === "workarea") return;
    clearScopedSelection();
    setScope("workarea");
    setWorkarea(id);
    setError("");
  };

  const toggleFactoryNode = useCallback((node: GraphNode) => {
    setSelectedFactoryNodeIds((current) => current.includes(node.id) ? current.filter((id) => id !== node.id) : [...current, node.id]);
  }, []);
  const setFactorySelection = useCallback((node: GraphNode | null) => {
    setSelectedFactoryNodeIds(node ? [node.id] : []);
  }, []);

  const openHarnessPanel = (role: "operator" | "foreman", runtime?: string | null) => {
    if (window.matchMedia("(max-width: 720px)").matches) setForemanOpen(false);
    setHarnessConfigRuntime(runtime ?? "");
    setHarnessConfigRole(role);
  };
  const openForemanConfig = () => {
    setPage("compose");
    returnFactory();
    openHarnessPanel("foreman", bootstrap?.foreman.runtime);
  };
  const openOperatorSettings = (runtime?: string) => {
    setSettingsSection("harness");
    openHarnessPanel("operator", runtime);
  };
  const openSettingsSection = (section?: string) => {
    setSettingsSection(section);
    setPage("settings");
  };
  const closeComposeHarnessConfig = () => {
    setHarnessConfigRole(null);
    if (harnessConfigRole === "foreman") setForemanOpen(true);
  };

  const handleAskForeman = useCallback((ref: ContextReference) => {
    if (selectedSession && (selectedSession.kind === "arbitration" || selectedSession.status !== "active"
      || ref.businessSystemId && ref.businessSystemId !== selectedSession.businessSystemId)) {
      draftFor().addReference(ref);
      setSelectedSession(undefined);
    } else foremanDraft.addReference(ref);
    setForemanOpen(true);
    if (activeActionCardId) dismissedActionCards.current.add(activeActionCardId);
    setActiveActionCardId(null);
    setActiveSecret(null);
  }, [activeActionCardId, foremanDraft, selectedSession, draftFor]);

  const updateHarnessProfile = (profile: HarnessProfile, foreman: Bootstrap["foreman"]) => {
    setBootstrap((current) => {
      if (!current) return current;
      const profiles = [...(current.harness_profiles ?? []).filter((item) => item.id !== profile.id), profile];
      return { ...current, harness_profiles: profiles, foreman: { ...foreman, planMode: foreman.planMode ?? current.foreman.planMode } };
    });
    if (profile.role === "operator" && activeWorkarea.current) setWorkareaRevision((revision) => revision + 1);
  };

  const updateWorkareaControl = async (systemId: string, patch: { status?: "active" | "disabled" | "archived"; hidden?: boolean }) => {
    await updateBusinessSystemControl(systemId, patch);
    if (activeWorkarea.current === systemId) setWorkareaRevision((revision) => revision + 1);
    await retry();
    setSelected(null);
  };

  const deleteWorkarea = async (systemId: string, confirmation: string, deleteScope: WorkareaDeletionScope) => {
    const result = await recycleWorkarea(systemId, confirmation, deleteScope);
    setStopPending(result.warning === "RECYCLE_STOP_PENDING");
    setSelected((current) => current?.id === systemId ? null : current);
    setSelectedFactoryNodeIds((current) => current.filter((id) => id !== systemId));
    setBootstrap((current) => {
      if (!current) return current;
      const factory = current.graph.factory;
      return { ...current, graph: { ...current.graph, factory: {
        ...factory,
        nodes: factory.nodes.filter((node) => node.id !== systemId),
        edges: factory.edges.filter((edge) => edge.source !== systemId && edge.target !== systemId),
      } } };
    });
    setRecycleRevision((revision) => revision + 1);
    void retry();
  };

  const updateForemanInline = async (patch: { runtime?: string; model?: string; thinking_effort?: string; execution_mode?: "trusted_container" | "native_host" }) => {
    const current = bootstrap?.foreman.profile;
    if (!current) throw new Error(tr(locale, "厂长尚未完成配置"));
    const selectedProfile = patch.runtime && patch.runtime !== current.runtime
      ? bootstrap?.harness_profiles?.find((item) => item.role === "foreman" && item.runtime === patch.runtime)
      : undefined;
    const runtime = patch.runtime ?? current.runtime;
    const executionMode = patch.execution_mode ?? current.execution_mode ?? "trusted_container";
    const result = await configureHarness({
      role: "foreman",
      runtime,
      interface_type: selectedProfile?.interface_type ?? current.interface_type ?? "openai",
      base_url: selectedProfile?.base_url ?? current.base_url,
      model: patch.model ?? selectedProfile?.model ?? current.model,
      thinking_effort: patch.thinking_effort === "" ? null : patch.thinking_effort,
      context: current.context,
      mode: current.mode,
      execution_mode: executionMode,
      image: executionMode === "trusted_container" ? selectedProfile?.image ?? current.image : undefined,
      network: executionMode === "trusted_container" ? selectedProfile?.network ?? current.network : "none",
      api_key_profile_id: selectedProfile?.api_key_configured ? selectedProfile.id : undefined,
    });
    updateHarnessProfile(result.profile, result.foreman);
  };

  const startNewForemanSession = async () => {
    const { resetAt } = await resetForemanSessions();
    return resetAt;
  };

  const changePlanMode = async (requested: boolean) => {
    if (selectedSession) {
      const updated = await changeSession(selectedSession.id, "plan-mode", { enabled: requested });
      setSelectedSession(previous => previous?.id === updated.id ? updated : previous);
      return;
    }
    const { enabled } = await setForemanPlanMode(requested);
    rememberPlanMode(enabled);
  };

  const runForemanPlan = async (plan: ForemanPlan) => {
    try {
      const { plan: updatedPlan, enabled, message, foremanTurn } = await executeForemanPlan(plan.inboxId, plan.version);
      rememberPlan(plan.inboxId, updatedPlan);
      if (selectedSession) setSelectedSession(previous => previous?.id === selectedSession.id ? { ...previous, planMode: enabled } : previous);
      else rememberPlanMode(enabled);
      if (foremanTurn) rememberTurn(foremanTurn);
      if (message) setTalk((items) => items.some((item) => item.id === message.id) ? items : [...items, message]);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const current = await getForemanPlan(plan.inboxId).catch(() => undefined);
        if (current) rememberPlan(plan.inboxId, current.plan);
      }
      throw error;
    }
  };

  const updateGraphLayout = useCallback(
    (graph: Graph, nodes: FlowNode[], viewport: Viewport) => {
      const current = { ...layout, graphs: { ...(layout.graphs ?? {}) } };
      current.graphs![graphKey(graph)] = {
        nodes: Object.fromEntries(nodes.map((node) => [node.id, { x: node.position.x, y: node.position.y }])),
        viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom },
      };
      setLayout(current);
    },
    [layout],
  );

  const sendToForeman = async (text: string, attachedRefs?: ContextReference[], appendToInboxId?: string, attachments?: File[]) => {
    try {
      const referencedScopes = new Set((attachedRefs ?? []).map((reference) => reference.businessSystemId).filter(Boolean));
      const refScope = referencedScopes.size === 1 ? [...referencedScopes][0] : undefined;
      const targetScope = appendToInboxId
        ? foremanAppendScope(appendToInboxId, talk, foremanTurns, foremanDraft.getSnapshot().history)
        : referencedScopes.size > 1 ? undefined : refScope ? { business_system_id: refScope } : activeWebScope();
      const response = await sendTalk(text, selectedSession ? sessionScope(selectedSession) : targetScope,
        attachedRefs, appendToInboxId, attachments, selectedSession?.id);
      if (response.foremanTurn) rememberTurn(response.foremanTurn,
        appendToInboxId && response.foremanTurn.status === "queued" ? "foreman.message.requeued" : undefined);
      setTalk((items) => (items.some((item) => item.id === response.message.id) ? items : [...items, response.message]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr(locale, "Foreman 对话不可用"));
      throw cause;
    }
  };

  const sendAssetFeedback = async (text: string, ref: string, assetScope?: WebScope) => {
    const result = await sendArtifactFeedback(text, ref, assetScope);
    setSelectedSession(undefined);
    draftFor().update({ history: undefined });
    if (result.foremanTurn) rememberTurn(result.foremanTurn);
    setTalk((items) => (items.some((item) => item.id === result.message.id) ? items : [...items, result.message]));
  };

  const cancelTalk = async (id: string) => {
    try {
      const result = await cancelForemanTurn(id);
      rememberTurn(result.foremanTurn);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409 && cause.payload && typeof cause.payload === "object") {
        const turn = readForemanTurn((cause.payload as { foremanTurn?: unknown }).foremanTurn);
        if (turn) rememberTurn(turn);
      }
      setError(cause instanceof Error ? cause.message : tr(locale, "无法取消本轮"));
    }
  };

  const loadFailure = !scopeReady && bootstrapFailure?.scopeKey === scopeKey ? (
    <div className="bootstrap-failure">
      <strong role="alert">{t(locale, "bootstrapFailed")}</strong>
      <span>{bootstrapFailure.message}</span>
      <button type="button" className="primary-button" onClick={() => void retry()}>{t(locale, "reloadScope")}</button>
      {scope === "workarea" && <button type="button" className="text-button" onClick={returnFactory}>{tr(locale, "← 返回工厂")}</button>}
    </div>
  ) : null;
  if (!bootstrap)
    return (
      <div className="boot-screen">
        <div className="boot-mark"><img src={catBrand} alt="" /></div>
        {loadFailure ?? <strong role="status">{t(locale, "connectingFactory")}</strong>}
      </div>
    );

  const pendingActionCount = pendingActions(bootstrap?.human_action_cards ?? [], bootstrap?.secrets ?? []).count;
  const activeActionCard = bootstrap?.human_action_cards?.find((card) => card.id === activeActionCardId && (card.status === "open" || card.status === "claimed"));
  const openActionCard = (id: string) => {
    dismissedActionCards.current.delete(id);
    setActiveActionCardId(id);
  };
  const dismissActiveActionCard = () => {
    if (activeActionCard) dismissedActionCards.current.add(activeActionCard.id);
    setActiveActionCardId(null);
  };

  const openBrowser = (id?:string) => {
    dismissActiveActionCard();
    setForemanOpen(false);
    if (!id && !showBrowserWorkbench) {
      navigate("settings");
      setSettingsSection("browser");
      return;
    }
    if (page !== "browser") priorPage.current = page;
    setBrowserAuthorization(id); setPage("browser");
  };
  return (
    <LocaleContext.Provider value={locale}>
    <A2AProvider enabled={bootstrap.a2aAdmin === true} blocked={connection !== "connected" || Boolean(
      activeActionCard || packagePanel || activeAsset || activeSecret || harnessConfigRole || foremanRun
    )}>
    <FaultRefresh.Provider value={refreshRecovery}>
    <BrowserPreferences.Provider value={browserPreferences}><BrowserNavigation.Provider value={openBrowser}><div className={`app-shell dock-${sidebarDock} theme-${theme} ${sidebarOpen ? "sidebar-open" : ""}`}>
      {error && <ErrorBanner message={error} onDismiss={() => setError("")} />}
      {stopPending && <ErrorBanner message={t(locale, "recycleStopPending")} onDismiss={() => setStopPending(false)} />}
      <Sidebar
        open={sidebarOpen}
        docking={sidebarDocking}
        dock={sidebarDock}
        page={page}
        connection={connection}
        theme={theme}
        locale={locale}
        pendingCount={pendingActionCount}
        onClose={() => setSidebarOpen(false)}
        onNavigate={next => {
          navigate(next);
          if (compactNavigation()) setSidebarOpen(false);
        }}
        onToggleTheme={() => setTheme((curr) => (curr === "dark" ? "light" : "dark"))}
        onToggleForeman={() => setForemanOpen((v) => !v)}
      />
      {!sidebarOpen && (
        <MaoButton
          dock={sidebarDock}
          top={maoTop}
          badgeCount={pendingActionCount}
          onToggle={() => setSidebarOpen((value) => !value)}
          onDock={(dock, top) => {
            setSidebarDocking(true);
            setSidebarDock(dock);
            setMaoTop(top);
            window.requestAnimationFrame(() => setSidebarDocking(false));
          }}
        />
      )}
      <TopActions
        openBrowser={showBrowserWorkbench ? () => { if (page === "browser") navigate(priorPage.current); else openBrowser(); } : undefined} browserActive={page === "browser"}
        theme={theme}
        pendingCount={pendingActionCount}
        foremanOpen={foremanOpen}
        onToggleTheme={() => setTheme((curr) => (curr === "dark" ? "light" : "dark"))}
        onToggleForeman={() => setForemanOpen((value) => !value)}
      />
      <main className={`app-main ${page === "compose" ? "app-main-compose" : ""}`}>
        {page === "browser" && (showBrowserWorkbench || browserAuthorization) && <ChromeWorkbench key={browserAuthorization} authorizationId={browserAuthorization} onClose={()=>navigate(priorPage.current)} />}
        {page === "compose" && scope === "workarea" && activeGraph && workareaLoadError && (
          <ErrorBanner message={workareaLoadError} onDismiss={() => setWorkareaLoadError("")} />
        )}
        {page === "compose" && scopeReady && !activeGraph && (
          <section className={`compose-page ${scope === "factory" ? "factory-compose-page" : "workarea-compose-page"}`}>
            <div className="compose-head">
              <div>
                {scope === "workarea" && <button className="text-button" onClick={returnFactory}>{tr(locale, "← 返回工厂")}</button>}
                <h1>{scope === "factory" ? tr(locale, "工厂") : factoryGraph?.nodes.find(({ id }) => id === workarea)?.label ?? tr(locale, "生产单元")}</h1>
              </div>
            </div>
            <div className="compose-body">
              {canvasLoadError ? (
                <div className="canvas-load-error">
                  <span role="alert">{canvasLoadError}</span>
                  <button className="secondary-button" onClick={() => {
                    if (scope === "workarea") setWorkareaRevision((revision) => revision + 1);
                    else { setError(""); void retry(); }
                  }}>{t(locale, "recycleRetry")}</button>
                </div>
              ) : <CanvasLoadingMask label={t(locale, "canvasLoading")} />}
            </div>
          </section>
        )}
        {page === "dashboard" && scopeReady && bootstrap && (
          <Dashboard
            locale={locale}
            bootstrap={bootstrap}
            onCompose={() => navigate("compose")}
            onImportPackage={() => setPackagePanel({ action: "import" })}
            onSecrets={() => setActiveSecret(bootstrap.secrets.find((item) => !item.configured) ?? bootstrap.secrets[0] ?? null)}
            onConstitution={() => setConstitutionOpen(true)}
            onWorkarea={openWorkarea}
            onForemanConfig={openForemanConfig}
            onOpenSettings={openSettingsSection}
            onAskForeman={handleAskForeman}
            onRefresh={async()=>{await retry();refreshRecovery();}}
            onOpenLogs={() => openDashboardRoute("exceptions")}
            onOpenRunning={() => openDashboardRoute("running")}
            onOpenCompleted={() => openDashboardRoute("completed")}
            onOpenWorkareas={() => openDashboardRoute("workareas")}
            onOpenCard={openActionCard}
          />
        )}
        {page === "compose" && scopeReady && activeGraph && (
          <ComposePage
            bootstrap={bootstrap}
            locale={locale}
            graph={activeGraph}
            canvasGraph={canvasGraph ?? activeGraph}
            scope={scope}
            factoryRunFilter={factoryRunFilter}
            visibleFactoryNodeIds={visibleFactoryNodeIds}
            onChangeFactoryRunFilter={(filter) => {
              if (filter === factoryRunFilter) return;
              setFactoryRunFilter(filter);
              setSelected(null);
              setSelectedFactoryNodeIds([]);
            }}
            layout={layout}
            selected={selectedNode}
            selectedNodeIds={visibleSelectedFactoryNodeIds}
            onAskForeman={handleAskForeman}
            runRevision={runRevision}
            upstreamRevision={upstreamRevision}
            inputAssetRevision={assetRevision}
            harnessConfigRole={harnessConfigRole}
            harnessConfigRuntime={harnessConfigRuntime}
            onBack={returnFactory}
            onLayout={updateGraphLayout}
            onSelect={setSelected}
            onToggleFactoryNode={toggleFactoryNode}
            onSetFactorySelection={setFactorySelection}
            onClearFactorySelection={() => setSelectedFactoryNodeIds([])}
            onOpenWorkarea={openWorkarea}
            onConfigureForeman={openForemanConfig}
            onConfigureOperator={runtime => openHarnessPanel("operator", runtime)}
            onBindingSaved={updateOperatorNode}
            onUpdateWorkarea={updateWorkareaControl}
            onDeleteWorkarea={deleteWorkarea}
            onCloseHarnessConfig={closeComposeHarnessConfig}
            onHarnessProfileSaved={updateHarnessProfile}
            onOpenAsset={setActiveAsset}
            onOpenSettings={openSettingsSection}
            onRefresh={retry}
            onAcceptPackage={() => setPackagePanel({ action: "accept", systemId: activeGraph.id,
              bundleId: typeof activeGraph.metadata?.bundleInstallationId === "string" ? activeGraph.metadata.bundleInstallationId : undefined })}
            onGraphPublished={() => {
              const key = graphKey(activeGraph);
              const saved = layout.graphs?.[key];
              if (saved) setLayout({ ...layout, graphs: { ...layout.graphs, [key]: { ...saved, nodes: {} } } });
              setWorkareaRevision((revision) => revision + 1);
            }}
            materialConversions={
              workarea === activeGraph.id && (
                <WorkareaConversions key={activeGraph.id} businessSystemId={activeGraph.id} revision={conversionRevision} />
              )
            }
            onOpenCard={openActionCard}
          />
        )}
        {page === "settings" && scopeReady && bootstrap && (
          <>
            <SettingsPage
              bootstrap={bootstrap}
              locale={locale}
              onLocaleChange={next => setLayout(current => ({ ...current, uiLocale: next }))}
              showCatBackground={layout.showCatBackground !== false}
              onShowCatBackgroundChange={(show) => setLayout({ ...layout, showCatBackground: show })}
              initialSection={settingsSection}
              scheduledTaskRevision={scheduledTaskRevision}
              recycleRevision={recycleRevision}
              onOpenRun={setForemanRun}
              onRuntimeReady={retry}
              onConfigureForeman={() => openHarnessPanel("foreman", bootstrap.foreman.runtime)}
              onConfigureOperator={openOperatorSettings}
              onAskForeman={handleAskForeman}
            />
            {harnessConfigRole && (
              <div className="settings-harness-overlay">
                <HarnessConfigPanel
                  key={`${harnessConfigRole}:${harnessConfigRuntime}`}
                  locale={locale}
                  role={harnessConfigRole}
                  bootstrap={bootstrap}
                  initialRuntime={harnessConfigRuntime}
                  onClose={() => setHarnessConfigRole(null)}
                  onSaved={updateHarnessProfile}
                  onAskForeman={handleAskForeman}
                />
              </div>
            )}
          </>
        )}
        {page === "assets" && scopeReady && bootstrap && (
          <AssetsPage
            key={scopeKey}
            bootstrap={bootstrap}
            locale={locale}
            refreshing={assetsRefreshing}
            scope={activeWebScope()}
            onOpen={setActiveAsset}
            onAskForeman={handleAskForeman}
          />
        )}
        {page === "logs" && scopeReady && bootstrap && (
          <LogsPage logs={bootstrap.logs} locale={locale} scope={activeWebScope()} initialCategory={logCategory} active={activeLog} onOpen={setActiveLog} onAskForeman={handleAskForeman} />
        )}
        {!scopeReady && page !== "browser" && (loadFailure ?? <LoadingIndicator label={tr(locale, "正在读取当前范围…")} />)}
      </main>

      {/* Persistent Foreman Copilot Drawer shared by the dashboard and compose pages */}
      {foremanRun && bootstrap && scopeReady && createPortal(
        <BusinessRunDetails key={foremanRun.runId} businessSystemId={foremanRun.systemId}
          run={{ id: foremanRun.runId, businessSystemId: foremanRun.systemId, status: "", trigger: "" }}
          onOpenLinkedRun={runId => setForemanRun({ systemId: foremanRun.systemId, runId })}
          initialUnitRunId={foremanRun.unitRunId} revision={runRevision} locale={locale} assets={bootstrap.assets}
          onOpenAsset={setActiveAsset} onAskForeman={handleAskForeman} onClose={() => setForemanRun(undefined)} />, document.body)}
      <ForemanResizeHandle open={foremanOpen && Boolean(bootstrap)} />
      {foremanOpen && bootstrap && (
        <div className="global-foreman-overlay">
          <ForemanCopilotDock
            key={selectedSession?.id ?? "default"}
            session={selectedSession}
            selectSession={setSelectedSession}
            open={foremanOpen}
            recoveryRevision={recoveryRevision}
            scopeTitle={tr(locale, "全局工厂")}
            scope={activeWebScope()}
            bootstrap={bootstrap}
            talk={[...talk, ...Object.values(liveReplies)]}
            turns={foremanTurns}
            draft={foremanDraft}
            onOpenRun={setForemanRun}
            onAddReference={handleAskForeman}
            onConfigureForeman={openForemanConfig}
            onOpenSecret={setActiveSecret}
            onOpenCard={openActionCard}
            onOpenSettings={openSettingsSection}
            onTurnChanged={rememberTurn}
            onNewSession={startNewForemanSession}
            onSetPlanMode={changePlanMode}
            onExecutePlan={runForemanPlan}
            onClose={() => setForemanOpen(false)}
            onSend={sendToForeman}
            onCancel={cancelTalk}
            onRetried={(turn, message) => {
              rememberTurn(turn, "foreman.message.requeued");
              setTalk(current => [...current.filter(item => item.id !== message.id), message]);
            }}
            onUpdateForeman={updateForemanInline}
          />
        </div>
      )}

      {activeActionCard?.kind === "browser_authorization" ? (
        <div
          className="action-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) dismissActiveActionCard(); }}
        >
          <section
            className="action-modal browser-authorization-modal"
            data-card-kind="browser_authorization"
            role="dialog"
            aria-modal="true"
            aria-labelledby="browser-authorization-modal-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                dismissActiveActionCard();
              }
            }}
          >
            <div className="action-modal-head">
              <h2 id="browser-authorization-modal-title">{actionMessages(activeActionCard, locale).title}</h2>
              <button type="button" className="icon-button" onClick={dismissActiveActionCard} aria-label={tr(locale, "暂时关闭事项")} autoFocus>×</button>
            </div>
            <PassiveActionCard
              locale={locale}
              card={activeActionCard}
              inline
              inBrowserModal
              onChanged={async () => { dismissActiveActionCard(); refreshRecovery(); await retry(); }}
              onAskForeman={handleAskForeman}
            />
          </section>
        </div>
      ) : activeActionCard && (
        <ActionCardModal
          locale={locale}
          key={activeActionCard.id}
          card={activeActionCard}
          onProjectUploaded={() => setForemanOpen(true)}
          onClose={dismissActiveActionCard}
          onChanged={async () => { refreshRecovery(); await retry(); }}
          onConfigureForeman={openForemanConfig}
          onOpenSettings={openSettingsSection}
          onAskForeman={handleAskForeman}
        />
      )}

      {packagePanel && (
        <BusinessPackagePanel
          locale={locale}
          key={packagePanel.systemId ?? "import"}
          action={packagePanel.action}
          systemId={packagePanel.systemId}
          bundleId={packagePanel.bundleId}
          allowRegistryOverride={bootstrap?.businessPackages?.import}
          materials={
            packagePanel.systemId
              ? (bootstrap?.assets ?? []).filter(
                  (a) => a.business_system_id === packagePanel.systemId && a.record_type === "material",
                )
              : []
          }
          unconfiguredSecretCount={(bootstrap?.secrets ?? []).filter((s) => !s.configured).length}
          onOpenSecrets={() =>
            setActiveSecret(bootstrap?.secrets.find((item) => !item.configured) ?? bootstrap?.secrets[0] ?? null)
          }
          onOpenWorkarea={openWorkarea}
          onClose={() => setPackagePanel(null)}
          onImported={(installation) => {
            void retry();
            if (!installation.installationId) {
              const id = installation.members[0]?.id;
              setPackagePanel(null);
              if (id) openWorkarea(id);
            }
          }}
          onAccepted={() => {
            setWorkareaRevision((revision) => revision + 1);
            void retry();
          }}
        />
      )}
      {activeSecret && (
        <SecretDrawer
          key={activeSecret.id}
          secret={bootstrap?.secrets.find((item) => item.id === activeSecret.id) ?? activeSecret}
          requests={bootstrap?.secrets ?? []}
          onSelect={setActiveSecret}
          onClose={() => setActiveSecret(null)}
          onSaved={retry}
        />
      )}
      {activeAsset && scopeReady && (
        <AssetDrawer
          key={activeAsset.id}
          locale={locale}
          asset={activeAsset}
          relatedAssets={bootstrap?.assets ?? []}
          scope={activeWebScope()}
          onFeedback={sendAssetFeedback}
          onAskForeman={handleAskForeman}
          onProjectSourceSaved={retry}
          onClose={() => setActiveAsset(null)}
        />
      )}
      {constitutionOpen && bootstrap && (
        <ConstitutionDrawer
          currentText={bootstrap.constitution.naturalText || basicConstitutionText}
          onClose={() => setConstitutionOpen(false)}
          onSent={({ message, foremanTurn }) => {
            setSelectedSession(undefined);
            draftFor().update({ history: undefined });
            if (foremanTurn) rememberTurn(foremanTurn);
            if (message) setTalk((items) => items.some((item) => item.id === message.id) ? items : [...items, message]);
            else void retry();
            setConstitutionOpen(false);
            setForemanOpen(true);
          }}
        />
      )}
    </div></BrowserNavigation.Provider></BrowserPreferences.Provider>
    </FaultRefresh.Provider>
    </A2AProvider>
    </LocaleContext.Provider>
  );
}
