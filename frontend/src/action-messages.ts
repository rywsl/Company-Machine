import { locales, type Locale } from "../../shared/locales";
import { isProjectUploadCard } from "./project-upload";
import { tr, type Translations } from "./translations";
import type { HumanActionCard } from "./types";

const actionCopy = {
  "{0} 凭据配置": ["{0} credentials", "{0} の認証情報", "{0} 자격 증명", "Identifiants de {0}", "Zugangsdaten für {0}", "Credenciales de {0}", "Credenciais de {0}", "Учётные данные {0}"],
  "为 {0} 配置 {1} 保险箱凭据": ["Configure {1} credentials in Vault for {0}", "{0} 用の {1} 認証情報を Vault に設定", "{0}용 {1} 자격 증명을 Vault에 설정", "Configurer les identifiants {1} de {0} dans Vault", "{1}-Zugangsdaten für {0} in Vault einrichten", "Configurar en Vault las credenciales de {1} para {0}", "Configurar no Vault as credenciais de {1} para {0}", "Настроить в Vault учётные данные {1} для {0}"],
  "请为工位「{0}」的专用 Codex 配置 {1} 授权模型凭据": ["Authorize model credentials for workstation “{0}” and its dedicated Codex profile {1}", "作業ステーション「{0}」の専用 Codex プロファイル {1} にモデル認証情報の使用を許可してください", "작업대 ‘{0}’의 전용 Codex 프로필 {1}에 모델 자격 증명 사용을 승인하세요", "Autorisez les identifiants du modèle pour le profil Codex dédié {1} du poste « {0} »", "Modellzugang für das eigene Codex-Profil {1} der Arbeitsstation „{0}“ freigeben", "Autoriza las credenciales del modelo para el perfil de Codex {1} de la estación «{0}»", "Autorize as credenciais do modelo para o perfil dedicado do Codex {1} da estação “{0}”", "Разрешите доступ к модели через выделенный профиль Codex {1} рабочего места «{0}»"],
  "项目需要配置 {0}": ["Configure {0} for this project", "プロジェクトに {0} の設定が必要です", "프로젝트에 {0} 설정 필요", "Configurez {0} pour ce projet", "{0} für dieses Projekt einrichten", "Configura {0} para este proyecto", "Configure {0} para este projeto", "Настройте {0} для этого проекта"],
  "Foreman 运行环境待处理": ["Foreman runtime needs attention", "Foreman の実行環境を確認してください", "Foreman 실행 환경 확인 필요", "Environnement du Foreman à vérifier", "Foreman-Laufzeitumgebung prüfen", "Revisa el entorno de Foreman", "Verifique o ambiente do Foreman", "Проверьте среду Foreman"],
  "尚未配置 Foreman Harness": ["Foreman Harness not configured", "Foreman の Harness が未設定です", "Foreman Harness 미설정", "Harness du Foreman non configuré", "Foreman-Harness nicht konfiguriert", "Harness de Foreman sin configurar", "Harness do Foreman não configurado", "Harness для Foreman не настроен"],
  "配置官方 Harness 后可继续处理本轮。": ["Configure an official Harness to continue this turn.", "公式 Harness を設定するとこのターンを続行できます。", "공식 Harness를 설정하면 이번 대화를 계속할 수 있습니다.", "Configurez un Harness officiel pour poursuivre cet échange.", "Konfigurieren Sie einen offiziellen Harness, um fortzufahren.", "Configura un Harness oficial para continuar este turno.", "Configure um Harness oficial para continuar esta interação.", "Чтобы продолжить этот обмен, настройте официальный Harness."],
  "Foreman 在 {0} 秒等待窗口后仍不可用。": ["Foreman is still unavailable after {0} s.", "{0} 秒待機しても Foreman を利用できません。", "{0}초가 지나도 Foreman을 사용할 수 없습니다.", "Le Foreman reste indisponible après {0} s.", "Foreman ist nach {0} s weiterhin nicht verfügbar.", "Foreman sigue sin estar disponible después de {0} s.", "O Foreman continua indisponível após {0} s.", "Foreman по-прежнему недоступен спустя {0} с."],
  "Foreman 本轮处理失败": ["Foreman turn failed", "Foreman の処理に失敗しました", "Foreman 처리 실패", "Échec du tour de Foreman", "Foreman-Durchgang fehlgeschlagen", "Falló el turno de Foreman", "Falha na interação do Foreman", "Сбой хода Foreman"],
  "Foreman 未能完成本轮处理": ["Foreman could not finish this turn", "Foreman がこのターンの処理を完了できませんでした", "Foreman이 이번 처리를 완료하지 못했습니다", "Le Foreman n’a pas pu terminer cet échange", "Foreman konnte diesen Durchgang nicht abschließen", "Foreman no pudo completar este turno", "O Foreman não conseguiu concluir esta interação", "Foreman не смог завершить текущий обмен"],
  "Operator 沙箱能力需要处理": ["Review Operator sandbox permissions", "Operator のサンドボックス権限を確認", "Operator 샌드박스 권한 확인", "Vérifier les droits de l’Operator dans le bac à sable", "Sandbox-Rechte des Operator prüfen", "Revisar permisos del entorno aislado de Operator", "Verificar permissões do ambiente isolado do Operator", "Проверить разрешения Operator в песочнице"],
  "当前 Operator 没有固定容器镜像，已批准的沙箱权限无法安全执行。": ["This Operator has no pinned container image. The approved sandbox permissions cannot be used safely.", "この Operator のコンテナイメージが固定されていないため、承認済みのサンドボックス権限を安全に使用できません。", "이 Operator의 컨테이너 이미지가 고정되지 않아 승인된 샌드박스 권한을 안전하게 사용할 수 없습니다.", "L’image de conteneur de cet Operator n’est pas épinglée. Les droits approuvés ne peuvent pas être utilisés en toute sécurité.", "Für diesen Operator ist kein Container-Image festgelegt. Die genehmigten Sandbox-Rechte können nicht sicher verwendet werden.", "Este Operator no tiene una imagen de contenedor fijada. Los permisos aprobados no se pueden usar de forma segura.", "Este Operator não tem uma imagem de contêiner fixa. Não é seguro usar as permissões aprovadas do ambiente isolado.", "Для Operator не закреплён образ контейнера. Безопасное использование выданных разрешений песочницы невозможно."],
  "请选择可信镜像、缩小权限、改写 Operator、提交策略变更或暂缓处理。系统不会在未满足能力条件时继续执行。": ["Choose a trusted image, reduce permissions, revise the Operator, request a policy change or defer. Execution waits until the requirements are met.", "信頼できるイメージの選択、権限の縮小、Operator の修正、ポリシー変更の申請、または保留を選んでください。条件が満たされるまで実行は再開されません。", "신뢰할 수 있는 이미지를 선택하거나 권한 축소, Operator 수정, 정책 변경 요청 또는 보류를 선택하세요. 요건이 충족될 때까지 실행이 중단됩니다.", "Choisissez une image de confiance, réduisez les droits, révisez l’Operator, demandez un changement de politique ou reportez la décision. L’exécution attend que les conditions soient remplies.", "Wählen Sie ein vertrauenswürdiges Image, schränken Sie Rechte ein, ändern Sie den Operator, beantragen Sie eine Richtlinienänderung oder verschieben Sie die Entscheidung. Die Ausführung wartet auf erfüllte Voraussetzungen.", "Elige una imagen de confianza, reduce los permisos, modifica el Operator, solicita un cambio de política o aplaza la decisión. La ejecución esperará hasta que se cumplan los requisitos.", "Escolha uma imagem confiável, reduza as permissões, altere o Operator, solicite uma mudança de política ou adie a decisão. A execução aguarda o cumprimento dos requisitos.", "Выберите доверенный образ, сократите разрешения, измените Operator, запросите изменение политики или отложите решение. Выполнение продолжится только после выполнения требований."],
  "沙箱策略变更申请": ["Sandbox policy change request", "サンドボックスポリシーの変更申請", "샌드박스 정책 변경 요청", "Demande de modification de la politique du bac à sable", "Änderungsantrag für die Sandbox-Richtlinie", "Solicitud de cambio de política del entorno aislado", "Solicitação de mudança de política do ambiente isolado", "Запрос на изменение политики песочницы"],
  "当前 Operator 需要人工调整能力策略": ["A person must adjust this Operator’s permissions policy.", "この Operator の権限ポリシーは手動で調整する必要があります。", "이 Operator의 권한 정책을 직접 조정해야 합니다.", "Une intervention humaine est nécessaire pour adapter les droits de cet Operator.", "Die Berechtigungsrichtlinie dieses Operator muss manuell angepasst werden.", "Se requiere una intervención manual para ajustar los permisos de este Operator.", "É preciso ajustar manualmente a política de permissões deste Operator.", "Для этого Operator нужно вручную изменить политику разрешений."],
  "请在治理事项中审查该 Operator 的沙箱权限边界。": ["Review this Operator’s sandbox permissions in governance requests.", "ガバナンス申請でこの Operator のサンドボックス権限の範囲を確認してください。", "거버넌스 요청에서 이 Operator의 샌드박스 권한 범위를 검토하세요.", "Vérifiez les droits de cet Operator dans les demandes de gouvernance.", "Prüfen Sie die Sandbox-Rechte des Operator in den Governance-Anfragen.", "Revisa los permisos de este Operator en las solicitudes de gobernanza.", "Revise as permissões de sandbox deste Operator nas solicitações de governança.", "Проверьте границы разрешений Operator в песочнице в разделе запросов на управление."],
  "宪法修改申请": ["Constitution amendment request", "基本規約の変更申請", "기본 규약 개정 요청", "Demande de modification de la charte", "Antrag auf Satzungsänderung", "Solicitud de reforma de la carta", "Solicitação de alteração do estatuto", "Запрос на изменение устава"],
  "申请类型 tighten_boundary": ["Request to tighten boundaries", "制約強化の申請", "제한 강화 요청", "Demande de durcissement des limites", "Antrag auf strengere Grenzen", "Solicitud para restringir los límites", "Solicitação para restringir os limites", "Запрос на ужесточение ограничений"],
  "申请类型 expand_capability": ["Request to expand capabilities", "機能拡張の申請", "기능 확장 요청", "Demande d’extension des capacités", "Antrag auf erweiterte Funktionen", "Solicitud para ampliar capacidades", "Solicitação para ampliar recursos", "Запрос на расширение возможностей"],
  "申请类型 change_policy": ["Request to change policy", "ポリシー変更の申請", "정책 변경 요청", "Demande de changement de politique", "Antrag auf Richtlinienänderung", "Solicitud de cambio de política", "Solicitação de mudança de política", "Запрос на изменение политики"],
  "申请类型 other": ["Other request", "その他の申請", "기타 요청", "Autre demande", "Sonstiger Antrag", "Otra solicitud", "Outra solicitação", "Другой запрос"],
  "确认签署宪法 MRL 修订草案": ["Confirm and sign the MRL constitution amendment", "MRL 基本規約改定案を確認して署名", "MRL 기본 규약 개정안 확인 및 서명", "Confirmer et signer le projet de modification de la charte MRL", "MRL-Satzungsänderung bestätigen und unterzeichnen", "Confirmar y firmar la reforma de la carta MRL", "Confirmar e assinar a alteração do estatuto MRL", "Подтвердить и подписать проект изменения устава MRL"],
  "宪法 MRL 修订草案": ["Draft MRL constitution amendment", "MRL 基本規約改定案", "MRL 기본 규약 개정안", "Projet de modification de la charte MRL", "Entwurf einer MRL-Satzungsänderung", "Proyecto de reforma de la carta MRL", "Proposta de alteração do estatuto MRL", "Проект изменения устава MRL"],
  "厂长提交宪法 MRL 修订草案": ["Foreman submitted a draft MRL constitution amendment", "Foreman が MRL 基本規約改定案を提出しました", "Foreman이 MRL 기본 규약 개정안을 제출했습니다", "Le Foreman a soumis un projet de modification de la charte MRL", "Der Foreman hat eine MRL-Satzungsänderung vorgeschlagen", "El Foreman presentó un proyecto de reforma de la carta MRL", "O Foreman apresentou uma proposta de alteração do estatuto MRL", "Foreman представил проект изменения устава MRL"],
  "已通过 MRL 静态检查（{0} 条规则，{1} 项数值上限）。": ["MRL static checks passed. Rules ({0}), numeric limits ({1}).", "MRL 静的検査に合格しました（ルール {0} 件、数値上限 {1} 件）。", "MRL 정적 검사를 통과했습니다(규칙 {0}개, 수치 한도 {1}개).", "Contrôles statiques MRL réussis. Règles ({0}), plafonds numériques ({1}).", "Statische MRL-Prüfung bestanden. Regeln ({0}), Zahlengrenzen ({1}).", "Comprobación estática de MRL superada. Reglas ({0}), límites numéricos ({1}).", "Verificação estática de MRL aprovada. Regras ({0}), limites numéricos ({1}).", "Статическая проверка MRL пройдена. Правила ({0}), числовые ограничения ({1})."],
  "已上传本地项目（{0} 个文件）": ["Local project uploaded. Files ({0})", "ローカルプロジェクトをアップロードしました（ファイル {0} 件）", "로컬 프로젝트 업로드 완료(파일 {0}개)", "Projet local envoyé. Fichiers ({0})", "Lokales Projekt hochgeladen. Dateien ({0})", "Proyecto local subido. Archivos ({0})", "Projeto local enviado. Arquivos ({0})", "Локальный проект загружен. Файлы ({0})"],
} satisfies Record<string, Translations>;

type Template = keyof typeof actionCopy;
type CardFields = Pick<HumanActionCard, "title" | "summary" | "detail">;

function render(locale: Locale, source: Template, ...values: (string | number)[]) {
  const pattern = locale === "zh-CN" ? source : actionCopy[source][locales.indexOf(locale) - 1];
  return pattern.replace(/\{(\d+)\}/g, (_, index) => {
    const value = values[Number(index)];
    return typeof value === "number" && locale !== "zh-CN" ? value.toLocaleString(locale) : String(value);
  });
}

// Persisted cards have no message keys. Translate only known platform fields whose
// complete original text matches the template for that kind and payload.
export function actionMessages(card: HumanActionCard, locale: Locale): CardFields {
  const { kind, title, summary, detail, payload } = card;
  const display = { title, summary, detail };
  const match = (field: keyof CardFields, source: Template, ...values: (string | number)[]) => {
    if (card[field] === render("zh-CN", source, ...values)) display[field] = render(locale, source, ...values);
  };
  switch (kind) {
    case "browser_authorization":
      if (title === "浏览器授权") display.title = tr(locale, "浏览器授权");
      break;
    case "secret_request":
      if (title === "项目资源待配置") display.title = tr(locale, "项目资源待配置");
      if (typeof payload.name === "string") match("summary", "项目需要配置 {0}", payload.name);
      break;
    case "harness_credential": {
      const { display_name: name, role, unit_id, profile_id, runtime } = payload;
      if (typeof name === "string") {
        match("title", "{0} 凭据配置", name);
        const originalRole = role === "foreman" ? "厂长 (Foreman)" : role === "operator" ? "操作工 (Operator)" : undefined;
        if (originalRole && summary === render("zh-CN", "为 {0} 配置 {1} 保险箱凭据", originalRole, name)) {
          const label = locale === "zh-CN" ? originalRole : role === "foreman" ? "Foreman" : "Operator";
          display.summary = render(locale, "为 {0} 配置 {1} 保险箱凭据", label, name);
        }
      }
      // operatorCredentialWait records the station identifier, but the name only in the summary.
      if (role === "operator" && runtime === "codex" && typeof unit_id === "string" && typeof profile_id === "string") {
        const unitName = /^请为工位「(.+)」的专用 Codex 配置 /u.exec(summary)?.[1];
        if (unitName) match("summary", "请为工位「{0}」的专用 Codex 配置 {1} 授权模型凭据", unitName, profile_id);
      }
      if (detail === "密钥由保险箱保管，不会进入对话或日志。" ||
        detail === "密钥将直接加密存入本地 Vault 保险箱并自动验证连通性，不会进入对话或日志。") {
        display.detail = tr(locale, "密钥由保险箱保管，不会进入对话或日志。");
      }
      break;
    }
    case "foreman_failed":
      match("title", "Foreman 本轮处理失败");
      match("summary", "Foreman 未能完成本轮处理");
      break;
    case "foreman_unavailable":
      match("title", "Foreman 运行环境待处理");
      match("summary", "尚未配置 Foreman Harness");
      match("detail", "配置官方 Harness 后可继续处理本轮。");
      if (typeof payload.grace_seconds === "number") match("detail", "Foreman 在 {0} 秒等待窗口后仍不可用。", payload.grace_seconds);
      break;
    case "capability_resolution":
      match("title", "Operator 沙箱能力需要处理");
      match("summary", "当前 Operator 没有固定容器镜像，已批准的沙箱权限无法安全执行。");
      match("detail", "请选择可信镜像、缩小权限、改写 Operator、提交策略变更或暂缓处理。系统不会在未满足能力条件时继续执行。");
      break;
    case "constitution_request":
      if (title === "沙箱策略变更申请" && payload.option === "change_policy" && typeof payload.source_card_id === "string") {
        match("title", "沙箱策略变更申请");
        match("summary", "当前 Operator 需要人工调整能力策略");
        match("detail", "请在治理事项中审查该 Operator 的沙箱权限边界。");
      } else if (title === "宪法修改申请") {
        match("title", "宪法修改申请");
        switch (payload.option) {
          case "tighten_boundary": match("summary", "申请类型 tighten_boundary"); break;
          case "expand_capability": match("summary", "申请类型 expand_capability"); break;
          case "change_policy": match("summary", "申请类型 change_policy"); break;
          case "other": match("summary", "申请类型 other"); break;
        }
      }
      break;
    case "constitution_proposal":
      match("title", "确认签署宪法 MRL 修订草案");
      if (payload.summary_template === "foreman") match("summary", "厂长提交宪法 MRL 修订草案");
      if (payload.summary_template === "proposal") match("summary", "宪法 MRL 修订草案");
      if (typeof payload.rules === "number" && Array.isArray(payload.limits)) {
        match("detail", "已通过 MRL 静态检查（{0} 条规则，{1} 项数值上限）。", payload.rules, payload.limits.length);
      }
      break;
  }
  return display;
}

export function uploadReceipt(card: HumanActionCard, locale: Locale): string | undefined {
  const { value, action, fileCount } = card.answer ?? {};
  if (!isProjectUploadCard(card) || action !== "upload" || typeof value !== "string") return;
  const template = "已上传本地项目（{0} 个文件）";
  return typeof fileCount === "number" && value === render("zh-CN", template, fileCount)
    ? render(locale, template, fileCount) : value;
}
