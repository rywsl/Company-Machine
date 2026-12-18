import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  answerHumanActionCard,
  answerProjectUpload,
  cancelHumanActionCard,
  claimHumanActionCard,
  ensureRuntime,
  getHarnessCredentialOptions,
  getHumanActionEvidence,
  installHarnessAdapter,
  markProjectResourceReady,
  putProjectSecret,
} from "../api";
import { harnessCredentialAnswer, harnessKeyChoice } from "../harness-settings";
import type { Locale } from "../i18n";
import { statusLabel } from "../status-labels";
import type { ContextReference, HumanActionCard, HumanActionEvidence, SecretRecord } from "../types";
import { isProjectUploadCard, type ProjectUploadFile } from "../project-upload";
import { ProjectUploadPicker } from "./ProjectUploadPicker";
import { AskForemanButton } from "./ReferenceChipBar";

import { BrowserAuthorizationCard } from "./BrowserAuthorizationCard";

const KIND_BADGE: Record<string, { label: string; tone: "warn" | "bad" | "good" | "quiet" }> = {
  secret_request: { label: "项目密钥", tone: "warn" },
  harness_credential: { label: "Harness 凭据", tone: "warn" },
  capability_resolution: { label: "沙箱能力决策", tone: "warn" },
  constitution_proposal: { label: "宪法草案签批", tone: "warn" },
  constitution_request: { label: "治理申请", tone: "quiet" },
  foreman_unavailable: { label: "厂长待就绪", tone: "warn" },
  foreman_failed: { label: "厂长轮次异常", tone: "bad" },
  foreman_question: { label: "厂长需要选择", tone: "warn" },
};

const ACTION_LABELS: Record<string, string> = {
  retry: "重试本轮",
  recover_session: "恢复原会话继续",
  acknowledge: "确认已知悉",
  defer: "稍后处理",
  configure: "配置厂长 Harness",
  set_credential: "存入保险箱并激活 Harness",
  provision_trusted_image: "使用可信镜像并恢复",
  narrow_grant: "收窄为无沙箱权限",
  deny_and_adapt_operator: "拒绝并让 Operator 改写",
  human_policy_change: "转策略变更申请",
  submit: "提交治理申请",
  approve: "确认签署并立即生效",
  reject: "驳回草案",
  cancel: "取消事项",
  auto_resolved: "系统自动恢复",
  expired: "事项自动过期",
};

export function humanActionLabel(card: HumanActionCard, locale: Locale = "zh-CN"): string | undefined {
  const answer = card.answer;
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return undefined;
  const action = typeof answer.action === "string" ? answer.action : undefined;
  if (action === "set_credential" && answer.delegate_unit_id) return "授权给指定 Operator";
  if (action === "set_credential" && answer.api_key_profile_id) return "复用并激活 Harness";
  if (action === "upload" && isProjectUploadCard(card) && typeof answer.value === "string") return answer.value;
  if (action === "select" && typeof answer.value === "string") {
    const options = Array.isArray(card.payload.options) ? card.payload.options : [];
    const selected = options.find((option) => {
      if (typeof option === "string") return option === answer.value;
      return Boolean(option && typeof option === "object" && !Array.isArray(option) && (option as Record<string, unknown>).value === answer.value);
    });
    if (selected && typeof selected === "object" && !Array.isArray(selected)) {
      const label = (selected as Record<string, unknown>).label;
      if (typeof label === "string" && label.trim()) return label;
    }
    return answer.value;
  }
  if (action) return ACTION_LABELS[action] ?? action;
  const state = typeof answer.state === "string" ? answer.state : undefined;
  if (state === "available") return "配置资源并完成验证";
  return state && statusLabel(state, locale);
}

type BusyAction = "answer" | "retry" | "cancel" | "evidence" | "runtime" | "adapter";

export function PassiveActionCard({
  card,
  locale = "zh-CN",
  inline = false,
  inBrowserModal = false,
  onChanged,
  onProjectUploaded,
  onDismiss,
  onConfigureForeman,
  onOpenSettings,
  onAskForeman,
}: {
  card: HumanActionCard;
  locale?: Locale;
  inline?: boolean;
  inBrowserModal?: boolean;
  onChanged: () => Promise<void>;
  onProjectUploaded?: () => void;
  onDismiss?: () => void;
  onConfigureForeman?: () => void;
  onOpenSettings?: (section?: string) => void;
  onAskForeman?: (ref: ContextReference) => void;
}): ReactElement {
  const [inputValue, setInputValue] = useState("");
  const [modelInput, setModelInput] = useState(typeof card.payload.model === "string" ? card.payload.model : "");
  const [baseUrlInput, setBaseUrlInput] = useState(typeof card.payload.base_url === "string" ? card.payload.base_url : "");
  const [keySource, setKeySource] = useState("");
  const [keyOptions, setKeyOptions] = useState<{ choices: ReturnType<typeof harnessKeyChoice>[]; delegationUnavailable?: boolean } | null>({ choices: [] });
  const credentialClaim = useRef<HumanActionCard | null>(null);
  const [commentInput, setCommentInput] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [cancelledLocally, setCancelledLocally] = useState(false);
  const [questionSelection, setQuestionSelection] = useState<string>();
  const [customQuestionInput, setCustomQuestionInput] = useState("");
  const [questionCollapsed, setQuestionCollapsed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [evidence, setEvidence] = useState<HumanActionEvidence | null>(null);

  const secret = card.kind === "secret_request";
  const harnessCred = card.kind === "harness_credential";
  const unavailable = card.kind === "foreman_unavailable";
  const failed = card.kind === "foreman_failed";
  const upload = isProjectUploadCard(card);
  const question = card.kind === "foreman_question" && !upload;
  const capability = card.kind === "capability_resolution";
  const constitutionReq = card.kind === "constitution_request";
  const constitutionProp = card.kind === "constitution_proposal";
  const browserAuthorization = card.kind === "browser_authorization";
  const showHeader = !(browserAuthorization && inBrowserModal) && !(upload && inline);
  const badge = KIND_BADGE[card.kind] ?? { label: card.kind, tone: "warn" as const };
  const resolved = cancelledLocally || !["open", "claimed"].includes(card.status);
  useEffect(() => {
    if (!harnessCred || resolved) return;
    const controller = new AbortController();
    getHarnessCredentialOptions(card.id, controller.signal).then(({ items, delegation_unavailable }) => {
      if (!controller.signal.aborted) setKeyOptions({ choices: items.map(harnessKeyChoice), delegationUnavailable: delegation_unavailable });
    }).catch(() => {
      if (!controller.signal.aborted) setKeyOptions(null);
    });
    return () => controller.abort();
  }, [card.id, harnessCred, resolved]);
  const keyChoices = keyOptions?.choices;
  const selectedKey = keyChoices?.find((key) => key.value === keySource)?.source;
  const delegation = selectedKey?.delegation;
  const actionLabel = cancelledLocally ? ACTION_LABELS.cancel : humanActionLabel(card, locale);
  const actor = cancelledLocally ? "human" : card.answeredBy;
  const actionActor = actor === "human" ? "用户" : actor === "platform" ? "系统" : actor === "admin" ? "管理员" : actor;
  const questionOptions = (Array.isArray(card.payload.options) ? card.payload.options : []).flatMap((option, index) => {
    const record = option && typeof option === "object" && !Array.isArray(option) ? option as Record<string, unknown> : undefined;
    const value = typeof option === "string" ? option : typeof record?.value === "string" ? record.value : undefined;
    const label = typeof option === "string" ? option : typeof record?.label === "string" ? record.label : value;
    return value && label ? [{ value, label, key: `${value}:${index}` }] : [];
  });
  const selectedQuestionLabel = questionOptions.find(({ value }) => value === questionSelection)?.label ?? questionSelection;
  const allowCustomQuestionInput = card.payload.allow_custom !== false && card.payload.allowCustomInput !== false;
  const referenceButton = onAskForeman && (
    <AskForemanButton
      compact
      reference={{
        kind: "human_action",
        id: card.id,
        label: card.title,
        summary: `${card.kind}: ${card.summary}`,
        businessSystemId: card.businessSystemId,
        projectId: card.projectId,
      }}
      onAsk={onAskForeman}
    />
  );

  const claim = async () => {
    if (!harnessCred) return card.claimToken ? card : claimHumanActionCard(card.id);
    const cached = credentialClaim.current;
    const current = cached?.id === card.id ? cached : card;
    if (current.claimToken && (!current.claimExpiresAt || Date.parse(current.claimExpiresAt) > Date.now())) return current;
    credentialClaim.current = await claimHumanActionCard(card.id);
    return credentialClaim.current;
  };

  const submitAnswer = async (answerPayload: Record<string, unknown> | ProjectUploadFile[]) => {
    const method = Array.isArray(answerPayload) ? "upload" : answerPayload.action;
    const action: BusyAction = method === "retry" || method === "recover_session" ? "retry" : "answer";
    setBusyAction(action);
    setFeedback(action === "retry" ? method === "recover_session" ? "正在恢复原会话…" : "正在提交重试请求…" : "");
    try {
      const claimed = await claim();
      if (!claimed.claimToken) throw new Error("无法认领该事项");
      if (Array.isArray(answerPayload)) {
        await answerProjectUpload(card.id, claimed.claimToken, answerPayload);
        onProjectUploaded?.();
        void onChanged().catch(() => undefined);
        return;
      }
      await answerHumanActionCard(card.id, claimed.claimToken, answerPayload);
      setInputValue("");
      if (question && answerPayload.action === "select" && typeof answerPayload.value === "string") {
        setQuestionSelection(answerPayload.value);
        setCustomQuestionInput("");
        setQuestionCollapsed(true);
      }
      if (harnessCred) setFeedback(method === "defer" ? "已暂缓处理。" : delegation ? "已授权给指定 Operator。" : "已保存 Harness 凭据。");
      else setFeedback(action === "retry" ? answerPayload.action === "recover_session" ? "已提交会话恢复，正在原会话中继续。" : "重试已提交，正在重新连接厂长。" : "已验证并生效，关联流程正在自动恢复。");
      setBusyAction(null);
      void onChanged().catch(() => undefined);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "操作未通过校验，请核对后重试");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async () => {
    setBusyAction("cancel");
    setFeedback("");
    try {
      await cancelHumanActionCard(card.id);
      setCancelledLocally(true);
      setFeedback("事项已取消。");
      void onChanged().catch(() => undefined);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "无法取消该事项");
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvidence = async () => {
    if (evidence) {
      setEvidence(null);
      return;
    }
    setBusyAction("evidence");
    setFeedback("");
    try {
      setEvidence(await getHumanActionEvidence(card.id));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "证据读取失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickInstallAdapter = async (runtimeId: string) => {
    setBusyAction("adapter");
    setFeedback("");
    try {
      const res = await installHarnessAdapter(runtimeId);
      setFeedback(res.message ?? `已安装 ${res.receipt?.package ?? runtimeId} ACP 适配器`);
      await onChanged();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "ACP 适配器安装失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickWakeRuntime = async () => {
    setBusyAction("runtime");
    setFeedback("");
    try {
      const res = await ensureRuntime();
      setFeedback(res.dependency.message ?? "容器运行时已唤醒");
      await onChanged();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "容器运行时唤醒失败");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <article className={`passive-card ${inline ? "is-inline" : ""} ${resolved ? "is-resolved" : ""}`} data-card-kind={card.kind}>
      {showHeader && <div className="passive-card-head">
        <div className="passive-card-title-group">
          {!browserAuthorization && <span className={`status-badge ${resolved ? "good" : badge.tone}`}>
            {resolved ? statusLabel(cancelledLocally ? "cancelled" : card.status, locale) : badge.label}
          </span>}
          {referenceButton}
          <strong>{card.title}</strong>
        </div>
        {!browserAuthorization && <div className="passive-card-tools" />}
      </div>}

      {harnessCred && inline ? (
        <p className="passive-card-summary">目标配置 · {String(delegation?.profile_id ?? card.payload.profile_id ?? `${card.payload.role}:${card.payload.runtime}`)}</p>
      ) : !(upload && inline) && (!browserAuthorization || (card.summary.trim() && card.summary.trim() !== card.title.trim())) && (
        <p className="passive-card-summary">{card.summary}</p>
      )}
      {browserAuthorization && typeof card.payload.authorizationId === "string" && <BrowserAuthorizationCard
        key={card.payload.authorizationId} authorizationId={card.payload.authorizationId} cardStatus={cancelledLocally ? "cancelled" : card.status} />}
      {card.detail && <small className="passive-card-detail">
        {harnessCred && card.detail === "密钥将直接加密存入本地 Vault 保险箱并自动验证连通性，不会进入对话或日志。"
          ? "密钥由保险箱保管，不会进入对话或日志。"
          : card.detail}
      </small>}
      {actionLabel && !browserAuthorization && (
        <div className="context-line human-action-resolution">
          <span>{resolved ? "处理方式" : "最近处理"}</span>
          <strong>{actionLabel}</strong>
          {actionActor && <small>由 {actionActor} 处理</small>}
        </div>
      )}

      {!resolved && (secret || harnessCred) && (
        <div className="passive-card-form">
          {harnessCred && (
            <div className="config-grid">
              <label className="config-field">
                <span>{delegation ? "模型" : "模型 (可选覆盖)"}</span>
                <input
                  value={selectedKey?.delegation ? selectedKey.model : modelInput}
                  readOnly={Boolean(delegation)}
                  placeholder="默认模型"
                  onChange={(e) => setModelInput(e.target.value)}
                />
              </label>
              <label className="config-field">
                <span>{selectedKey ? "服务地址" : "服务地址（可选网关）"}</span>
                <input
                  name="project-service-base-url"
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore="true"
                  value={selectedKey?.base_url ?? baseUrlInput}
                  readOnly={Boolean(selectedKey)}
                  placeholder="默认官方地址"
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
              </label>
            </div>
          )}
          {harnessCred && !keyChoices && <small role="status" className="field-hint">无法加载已保存的 Key，仍可输入新 Key。</small>}
          {harnessCred && keyOptions?.delegationUnavailable && <small className="field-hint">暂无可授权的工位。请先为 Operator 绑定专用配置，并核对模型、接口类型和服务地址是否与厂长一致。</small>}
          {keyChoices && keyChoices.length > 0 && (
            <label className="config-field">
              <span>API Key</span>
              <select
                name="api-key-source"
                disabled={busyAction !== null}
                value={keySource}
                onChange={(event) => {
                  setKeySource(event.target.value);
                  setInputValue("");
                  setShowPassword(false);
                  setFeedback("");
                }}
              >
                <option value="">输入新 Key</option>
                {keyChoices.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          )}
          {!selectedKey && <label className="config-field">
            <span>{harnessCred ? `输入 ${String(card.payload.display_name ?? card.payload.runtime ?? "Harness")} API Key` : "输入项目密钥（直写 Vault 保险箱并自动校验）"}</span>
            <div className="password-input-row">
              <input
                type={showPassword ? "text" : "password"}
                name="project-secret-value"
                value={inputValue}
                autoComplete="new-password"
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                placeholder="sk-... / 凭据明文不会进入聊天或日志"
                onChange={(e) => setInputValue(e.target.value)}
              />
              <button type="button" className="text-button" onClick={() => setShowPassword((v) => !v)}>
                {showPassword ? "隐藏" : "显示"}
              </button>
            </div>
          </label>}
        </div>
      )}

      {!resolved && capability && (
        <div className="passive-card-form">
          <label className="config-field">
            <span>可信容器镜像（带 sha256 固定摘要）</span>
            <input
              value={inputValue}
              placeholder="registry.example/operator@sha256:..."
              onChange={(e) => setInputValue(e.target.value)}
            />
            <small className="field-hint">沙箱授权需要固定 digest 镜像，也可选择下方“收窄为无沙箱权限”直接继续运行。</small>
          </label>
        </div>
      )}

      {constitutionProp && typeof card.payload.source === "string" && (
        <details className="detail-collapse passive-card-diff" open={!resolved}>
          <summary>查看厂长拟定的编译结果与检查摘要（{String(card.payload.rules ?? 0)} 条规则）</summary>
          <pre className="mrl-code-preview">{card.payload.source}</pre>
          {!resolved && (
            <label className="config-field">
              <span>签批备注（可选）</span>
              <input
                value={commentInput}
                placeholder="填写签署或驳回理由…"
                onChange={(e) => setCommentInput(e.target.value)}
              />
            </label>
          )}
        </details>
      )}

      {!resolved && (
        <div className="passive-card-actions">
          {upload && <ProjectUploadPicker disabled={busyAction !== null} uploading={busyAction === "answer"} onUpload={submitAnswer} />}
          {!showHeader && referenceButton}
          {secret && (
            <button
              type="button"
              className="primary-button"
              disabled={!inputValue.trim() || busyAction !== null}
              onClick={() => void submitAnswer({ value: inputValue })}
            >
              {busyAction === "answer" ? "验证并写入中…" : "写入保险箱并验证恢复"}
            </button>
          )}

          {harnessCred && (
            <button
              type="button"
              className="primary-button"
              disabled={(!selectedKey && !inputValue.trim()) || busyAction !== null}
              onClick={() => void submitAnswer(harnessCredentialAnswer(selectedKey, modelInput, baseUrlInput, inputValue))}
            >
              {busyAction === "answer" ? "提交中…" : delegation ? "授权给指定 Operator" : selectedKey ? "复用并激活 Harness" : "存入保险箱并激活 Harness"}
            </button>
          )}

          {unavailable && (
            <>
              <button
                type="button"
                className="primary-button"
                disabled={busyAction !== null}
                onClick={() => {
                  void submitAnswer({ action: "configure" }).then(() => onConfigureForeman?.());
                }}
              >
                配置厂长 Harness
              </button>
              <button type="button" className="secondary-button" disabled={busyAction !== null} onClick={() => void handleQuickWakeRuntime()}>
                {busyAction === "runtime" ? "唤醒中…" : "一键唤醒容器运行时"}
              </button>
              {onOpenSettings && (
                <button type="button" className="text-button" onClick={() => onOpenSettings("runtime")}>
                  底层运行时设置
                </button>
              )}
            </>
          )}

          {failed && (
            <>
              {card.payload.recoverable === true && (
                <button type="button" className="primary-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "recover_session" })}>
                  {busyAction === "retry" ? "恢复中…" : "恢复会话继续"}
                </button>
              )}
              <button type="button" className="primary-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "retry" })}>
                {busyAction === "retry" ? "重试中…" : "重试本轮"}
              </button>
              {typeof card.payload.reason === "string" && card.payload.reason.includes("acp") && typeof card.payload.harness === "string" && (
                <button type="button" className="secondary-button" disabled={busyAction !== null} onClick={() => void handleQuickInstallAdapter(String(card.payload.harness))}>
                  {busyAction === "adapter" ? "安装中…" : "安装官方 ACP 适配器"}
                </button>
              )}
              {onConfigureForeman && (
                <button type="button" className="text-button" onClick={onConfigureForeman}>
                  切换/编辑厂长配置
                </button>
              )}
            </>
          )}

          {capability && (
            <>
              <button
                type="button"
                className="primary-button"
                disabled={!inputValue.trim() || busyAction !== null}
                onClick={() => void submitAnswer({ action: "provision_trusted_image", image: inputValue.trim() })}
              >
                {busyAction === "answer" ? "配置中…" : "使用镜像并恢复"}
              </button>
              <button type="button" className="secondary-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "narrow_grant", grant: {} })}>
                收窄为无沙箱权限
              </button>
              <button type="button" className="text-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "deny_and_adapt_operator" })}>
                拒绝并让 Operator 改写
              </button>
              <button type="button" className="text-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "human_policy_change" })}>
                转策略变更申请
              </button>
            </>
          )}

          {constitutionProp && (
            <>
              <button
                type="button"
                className="primary-button"
                disabled={busyAction !== null}
                onClick={() => void submitAnswer({ action: "approve", ...(commentInput.trim() ? { comment: commentInput.trim() } : {}) })}
              >
                {busyAction === "answer" ? "签署中…" : "确认签署并立即生效"}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busyAction !== null}
                onClick={() => void submitAnswer({ action: "reject", ...(commentInput.trim() ? { comment: commentInput.trim() } : {}) })}
              >
                驳回草案
              </button>
            </>
          )}

          {constitutionReq && (
            <button
              type="button"
              className="primary-button"
              disabled={busyAction !== null}
              onClick={() => void submitAnswer({ action: "submit", option: card.payload.option ?? "change_policy", comment: card.payload.comment })}
            >
              提交治理申请
            </button>
          )}

          {question && (
            <section className={`foreman-question-card${questionCollapsed ? " is-collapsed" : ""}`} aria-label="问题">
              <header className="foreman-question-header">
                <strong>问题</strong>
                <button type="button" className="foreman-question-collapse" aria-expanded={!questionCollapsed} onClick={() => setQuestionCollapsed((value) => !value)}>
                  {questionCollapsed ? "展开" : "收起"}
                </button>
              </header>
              {questionCollapsed ? (
                <button type="button" className="foreman-question-collapsed-summary" onClick={() => setQuestionCollapsed(false)}>
                  {selectedQuestionLabel ? `已选择：${selectedQuestionLabel}` : "问题选项"}
                </button>
              ) : (
                <>
                  <div className="passive-card-option-list" role="group" aria-label="厂长问题选项">
                    {questionOptions.map(({ value, label, key }) => (
                      <button key={key} type="button" className="secondary-button" disabled={busyAction !== null} onClick={() => void submitAnswer({ action: "select", value })}>
                        {busyAction === "answer" ? "提交中…" : label}
                      </button>
                    ))}
                  </div>
                  {allowCustomQuestionInput && (
                    <form
                      className="foreman-question-custom"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const value = customQuestionInput.trim();
                        if (value) void submitAnswer({ action: "select", value });
                      }}
                    >
                      <input
                        value={customQuestionInput}
                        aria-label="自定义回答"
                        placeholder="其他，请输入你的方案"
                        maxLength={4000}
                        disabled={busyAction !== null}
                        onChange={(event) => setCustomQuestionInput(event.target.value)}
                      />
                      <button type="submit" disabled={!customQuestionInput.trim() || busyAction !== null}>
                        {busyAction === "answer" ? "提交中…" : "提交"}
                      </button>
                    </form>
                  )}
                </>
              )}
            </section>
          )}

          {upload && onDismiss && (
            <button type="button" className="text-button" disabled={busyAction !== null} onClick={onDismiss}>稍后处理</button>
          )}
          {!secret && !upload && (
            <button
              type="button"
              className="text-button"
              disabled={busyAction !== null}
              onClick={() => void submitAnswer({ action: unavailable || failed ? "acknowledge" : "defer" })}
            >
              稍后处理
            </button>
          )}
          <button type="button" className="text-button" disabled={busyAction !== null} onClick={() => void handleEvidence()}>
            {busyAction === "evidence" ? "读取证据中…" : evidence ? "收起证据 ▴" : "查看证据 ▾"}
          </button>
          <button type="button" className="text-button" disabled={busyAction !== null} onClick={() => void handleCancel()}>
            {busyAction === "cancel" ? "取消中…" : "取消事项"}
          </button>
        </div>
      )}

      {resolved && (
        <div className="passive-card-actions">
          {!showHeader && referenceButton}
          <button type="button" className="text-button" disabled={busyAction !== null} onClick={() => void handleEvidence()}>
            {busyAction === "evidence" ? "读取证据中…" : evidence ? "收起证据 ▴" : "查看证据 ▾"}
          </button>
        </div>
      )}

      {evidence && (
        <details className="human-action-evidence" open>
          <summary>{locale === "en-US" ? "Correlation and receipts" : "关联记录与回执"}</summary>
          <div className="context-line">
            <span>{locale === "en-US" ? "Correlation ID" : "关联标识"}</span>
            <strong className="mono breakable">{evidence.card.correlationId ?? "未声明"}</strong>
          </div>
          <div className="context-line">
            <span>关联动作请求</span>
            <strong>{evidence.actionRequests.length} 项</strong>
          </div>
          <div className="context-line">
            <span>执行回执</span>
            <strong>{evidence.receipts.length} 项</strong>
          </div>
          <div className="context-line">
            <span>审计事件</span>
            <strong>{evidence.events.length} 项</strong>
          </div>
          {evidence.validatorRuns.map((run) => (
            <div className="context-line" key={run.id}>
              <span>验证器 {run.validatorId}</span>
              <strong>
                {statusLabel(run.status, locale)}
                {run.reason ? ` · ${run.reason}` : ""}
              </strong>
            </div>
          ))}
          {evidence.events.map((event) => (
            <div className="context-line" key={event.id}>
              <span>{event.type}</span>
              <strong>{statusLabel(event.status, locale, locale === "en-US" ? "Recorded" : "已记录")}</strong>
            </div>
          ))}
        </details>
      )}

      {feedback && (
        <div className="context-note" role="status">
          {feedback}
        </div>
      )}
    </article>
  );
}

export function PassiveSecretRequestCard({
  secret,
  onSaved,
  onAskForeman,
  onValidateAndSave,
}: {
  secret: SecretRecord;
  onAskForeman?: (ref: ContextReference) => void;
} & (
  | { onSaved: () => Promise<void>; onValidateAndSave?: never }
  | { onSaved?: never; onValidateAndSave: (value: string) => Promise<void> }
)): ReactElement {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const requestId = secret.request?.id;
  const sourceTool = secret.kind === "source-tool";

  const handleSaveSecret = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!requestId || !value.trim() || saving) return;
    setSaving(true);
    setMessage("");
    try {
      if (onValidateAndSave) {
        await onValidateAndSave(value);
      } else {
        await putProjectSecret(requestId, value.trim());
        setMessage("已写入项目保险箱并自动恢复等待工位。");
      }
      setValue("");
      await onSaved?.();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "密钥写入或验证失败");
    } finally {
      setSaving(false);
    }
  };

  const handleMarkToolReady = async () => {
    if (!requestId || saving) return;
    setSaving(true);
    setMessage("");
    try {
      await markProjectResourceReady(requestId);
      setMessage("来源工具已标记就绪，关联运行将自动恢复。");
      await onSaved?.();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "状态更新失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="passive-card">
      <div className="passive-card-head">
        <div className="passive-card-title-group">
          <span className={`status-badge ${secret.configured ? "good" : "warn"}`}>
            {secret.configured ? "已就绪" : sourceTool ? "待准备宿主工具" : "项目需要配置资源"}
          </span>
          {onAskForeman && (
            <AskForemanButton
              compact
              reference={{
                kind: "setting",
                id: secret.id,
                label: `项目资源 ${secret.key}`,
                summary: secret.request?.purpose ?? secret.usage_scope,
                projectId: secret.request?.project_id,
              }}
              onAsk={onAskForeman}
            />
          )}
          <strong>
            {secret.request?.project_name ? `${secret.request.project_name} · ` : ""}
            {secret.key}
          </strong>
        </div>
      </div>
      {secret.request?.purpose && (onValidateAndSave
        ? <p className="context-note" role="note">{secret.request.purpose}</p>
        : <p className="passive-card-summary">{secret.request.purpose}</p>)}
      {secret.agent_generated_checks && secret.agent_generated_checks.length > 0 && (
        <details className="detail-collapse">
          <summary>Agent 生成的验证检查项（{secret.agent_generated_checks.length} 项）</summary>
          <ul className="check-list">
            {secret.agent_generated_checks.map((item, idx) => (
              <li key={`${item}-${idx}`}>{item}</li>
            ))}
          </ul>
        </details>
      )}
      {!secret.configured && requestId && sourceTool && (
        <div className="passive-card-actions">
          <button type="button" className="primary-button" disabled={saving} onClick={() => void handleMarkToolReady()}>
            {saving ? "确认中…" : `已安装 ${secret.source_tool ?? secret.key}，标记就绪`}
          </button>
        </div>
      )}
      {!secret.configured && requestId && !sourceTool && (
        <form className="passive-card-form" onSubmit={handleSaveSecret}>
          <div className="password-input-row">
            <input
              type="password"
              name="project-secret-value"
              value={value}
              autoFocus={Boolean(onValidateAndSave)}
              autoComplete="new-password"
              data-form-type="other"
              data-lpignore="true"
              data-1p-ignore="true"
              data-bwignore="true"
              aria-label={`输入 ${secret.key}`}
              placeholder={`输入 ${secret.key} 的值（写入本地保险箱）`}
              onChange={(e) => setValue(e.target.value)}
            />
            <button type="submit" className="primary-button" disabled={!value.trim() || saving}>
              {saving ? "验证中…" : onValidateAndSave ? "验证并继续" : "存入保险箱"}
            </button>
          </div>
        </form>
      )}
      {message && (
        <div className="context-note" role="status">
          {message}
        </div>
      )}
    </article>
  );
}
