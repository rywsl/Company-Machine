import { locales, type Locale } from "../../shared/locales";

// One column per language, in the order declared in shared/locales.
type LabelRow<T extends readonly string[]> = { readonly [I in keyof T]: string };
type Labels = Record<string, LabelRow<typeof locales>>;

// Only translate structured fields. Commands, summaries and event payloads stay verbatim.
const statuses: Labels = {
  pending: ["待处理", "Pending", "保留中", "대기 중", "En attente", "Ausstehend", "Pendiente", "Pendente", "Ожидает"],
  queued: ["排队中", "Queued", "キュー待ち", "대기열에 추가됨", "En file", "Eingereiht", "En cola", "Na fila", "В очереди"],
  claimed: ["处理中", "Claimed", "担当確定", "담당자 지정됨", "Pris en charge", "Übernommen", "Asignado", "Atribuído", "Принято в работу"],
  processing: ["处理中", "Processing", "処理中", "처리 중", "En traitement", "In Bearbeitung", "Procesando", "Processando", "Обработка"],
  in_progress: ["执行中", "In progress", "進行中", "진행 중", "En cours", "In Arbeit", "En curso", "Em andamento", "В работе"],
  running: ["运行中", "Running", "実行中", "실행 중", "En exécution", "Läuft", "En ejecución", "Em execução", "Выполняется"],
  paused: ["已暂停", "Paused", "一時停止中", "일시 중지됨", "En pause", "Pausiert", "En pausa", "Em pausa", "Приостановлено"],
  waiting: ["等待中", "Waiting", "待機中", "대기 중", "En attente", "Wartend", "En espera", "Aguardando", "Ожидание"],
  waiting_resources: ["等待资源", "Waiting for resources", "リソース待ち", "리소스 대기 중", "En attente de ressources", "Warten auf Ressourcen", "Esperando recursos", "Aguardando recursos", "Ожидание ресурсов"],
  waiting_human: ["等待人工处理", "Waiting for a response", "応答待ち", "응답 대기 중", "En attente d’une réponse", "Warten auf Antwort", "Esperando respuesta", "Aguardando resposta", "Ожидание ответа"],
  blocked: ["已阻塞", "Blocked", "ブロック中", "차단됨", "Bloqué", "Blockiert", "Bloqueado", "Bloqueado", "Заблокировано"],
  done: ["已完成", "Done", "完了", "완료", "Terminé", "Erledigt", "Hecho", "Feito", "Готово"],
  completed: ["已完成", "Completed", "完了", "완료", "Terminé", "Abgeschlossen", "Completado", "Concluído", "Завершено"],
  succeeded: ["已成功", "Succeeded", "成功", "성공", "Réussi", "Erfolgreich", "Correcto", "Bem-sucedido", "Успешно"],
  failed: ["失败", "Failed", "失敗", "실패", "Échec", "Fehlgeschlagen", "Fallido", "Falha", "Сбой"],
  failing: ["失败处理中", "Failing", "失敗処理中", "실패 처리 중", "Traitement de l’échec", "Fehlerbehandlung", "Procesando fallo", "Tratando falha", "Обработка сбоя"],
  denied: ["已拒绝", "Denied", "拒否", "거부됨", "Refusé", "Verweigert", "Denegado", "Negado", "Отказано"],
  cancelling: ["取消中", "Cancelling", "キャンセル中", "취소 중", "Annulation", "Abbruch läuft", "Cancelando", "Cancelando", "Отмена"],
  cancelled: ["已取消", "Cancelled", "キャンセル済み", "취소됨", "Annulé", "Abgebrochen", "Cancelado", "Cancelado", "Отменено"],

  connected: ["在线", "Connected", "接続済み", "연결됨", "Connecté", "Verbunden", "Conectado", "Conectado", "Подключено"],
  connecting: ["连接中", "Connecting", "接続中", "연결 중", "Connexion", "Verbindung läuft", "Conectando", "Conectando", "Подключение"],
  degraded: ["降级", "Degraded", "機能低下", "성능 저하", "Dégradé", "Eingeschränkt", "Degradado", "Degradado", "Ограниченный режим"],
  exception: ["异常", "Exception", "例外", "예외", "Exception", "Ausnahme", "Excepción", "Exceção", "Исключение"],
  repairing: ["自动修复", "Repairing", "自動修復中", "자동 복구 중", "Réparation automatique", "Automatische Reparatur", "Reparación automática", "Reparo automático", "Автовосстановление"],
  validating: ["验证中", "Validating", "検証中", "검증 중", "Validation", "Validierung läuft", "Validando", "Validando", "Проверка"],
  ready: ["就绪", "Ready", "準備完了", "준비됨", "Prêt", "Bereit", "Listo", "Pronto", "Готово"],
  active: ["已启用", "Active", "有効", "활성화됨", "Actif", "Aktiv", "Activo", "Ativo", "Активно"],
  disabled: ["已禁用", "Disabled", "無効", "비활성화됨", "Désactivé", "Deaktiviert", "Desactivado", "Desativado", "Отключено"],
  archived: ["已归档", "Archived", "アーカイブ済み", "보관됨", "Archivé", "Archiviert", "Archivado", "Arquivado", "В архиве"],
  unknown: ["待观测", "Not yet observed", "未確認", "미확인", "Non observé", "Noch nicht beobachtet", "Sin observar", "Não observado", "Ещё не проверено"],
  online: ["在线", "Online", "オンライン", "온라인", "En ligne", "Online", "En línea", "On-line", "В сети"],
  available: ["可用", "Available", "利用可能", "사용 가능", "Disponible", "Verfügbar", "Disponible", "Disponível", "Доступно"],
  configured: ["已配置", "Configured", "設定済み", "설정됨", "Configuré", "Konfiguriert", "Configurado", "Configurado", "Настроено"],
  needs_config: ["待配置", "Not configured", "未設定", "미설정", "Non configuré", "Nicht konfiguriert", "Sin configurar", "Não configurado", "Не настроено"],
  offline: ["离线", "Offline", "オフライン", "오프라인", "Hors ligne", "Offline", "Sin conexión", "Off-line", "Не в сети"],
  unavailable: ["不可用", "Unavailable", "利用不可", "사용 불가", "Indisponible", "Nicht verfügbar", "No disponible", "Indisponível", "Недоступно"],
  inactive: ["未启用", "Inactive", "停止中", "비활성", "Inactif", "Inaktiv", "Inactivo", "Inativo", "Неактивно"],

  open: ["待处理", "Open", "未対応", "미처리", "Ouvert", "Offen", "Abierto", "Aberto", "Открыто"],
  answered: ["已答复", "Answered", "回答済み", "답변 완료", "Répondu", "Beantwortet", "Respondido", "Respondido", "Ответ получен"],
  validated: ["已验证", "Validated", "検証済み", "검증됨", "Validé", "Validiert", "Validado", "Validado", "Проверено"],
  applied: ["已应用", "Applied", "適用済み", "적용됨", "Appliqué", "Angewendet", "Aplicado", "Aplicado", "Применено"],
  expired: ["已过期", "Expired", "期限切れ", "만료됨", "Expiré", "Abgelaufen", "Caducado", "Expirado", "Срок истёк"],
  revoked: ["已撤销", "Revoked", "取消済み", "철회됨", "Révoqué", "Widerrufen", "Revocado", "Revogado", "Отозвано"],
  rejected: ["已拒绝", "Rejected", "却下", "반려됨", "Rejeté", "Abgelehnt", "Rechazado", "Rejeitado", "Отклонено"],
  passed: ["已通过", "Passed", "合格", "통과", "Réussi", "Bestanden", "Superado", "Aprovado", "Пройдено"],
  inconclusive: ["无法判定", "Inconclusive", "判定不能", "판단 불가", "Non concluant", "Nicht eindeutig", "No concluyente", "Inconclusivo", "Нет однозначного результата"],
  acknowledged: ["已确认", "Acknowledged", "確認済み", "확인됨", "Confirmé", "Bestätigt", "Confirmado", "Confirmado", "Подтверждено"],
  resolved: ["已解决", "Resolved", "解決済み", "해결됨", "Résolu", "Behoben", "Resuelto", "Resolvido", "Решено"],
  requested: ["已请求", "Requested", "依頼済み", "요청됨", "Demandé", "Angefordert", "Solicitado", "Solicitado", "Запрошено"],
  planned: ["已计划", "Planned", "計画済み", "계획됨", "Planifié", "Geplant", "Planificado", "Planejado", "Запланировано"],
  draft: ["草稿", "Draft", "下書き", "초안", "Brouillon", "Entwurf", "Borrador", "Rascunho", "Черновик"],
  superseded: ["已替代", "Superseded", "置換済み", "대체됨", "Remplacé", "Ersetzt", "Sustituido", "Substituído", "Заменено"],
  rolled_back: ["已回滚", "Rolled back", "ロールバック済み", "롤백됨", "Retour en arrière effectué", "Zurückgesetzt", "Revertido", "Revertido", "Отменено откатом"],
  staged: ["已暂存", "Staged", "準備済み", "준비됨", "Préparé", "Vorbereitet", "Preparado", "Preparado", "Подготовлено"],
  produced: ["已生成", "Produced", "生成済み", "생성됨", "Généré", "Erstellt", "Generado", "Gerado", "Создано"],
  sealed: ["已封存", "Sealed", "確定済み", "확정됨", "Scellé", "Versiegelt", "Sellado", "Selado", "Зафиксировано"],

  received: ["已接收", "Received", "受信済み", "수신됨", "Reçu", "Empfangen", "Recibido", "Recebido", "Получено"],
  authenticated: ["认证通过", "Authenticated", "認証済み", "인증됨", "Authentifié", "Authentifiziert", "Autenticado", "Autenticado", "Подлинность подтверждена"],
  materializing: ["正在生成物料", "Creating material", "入力素材の作成中", "입력 자료 생성 중", "Création de l’entrée", "Material wird erstellt", "Creando material", "Criando material", "Создание материала"],
  duplicate: ["重复请求", "Duplicate request", "重複", "중복", "Doublon", "Duplikat", "Duplicado", "Duplicado", "Дубликат"],
  delivering: ["投递中", "Delivering", "配信中", "전송 중", "Livraison", "Zustellung läuft", "Enviando", "Enviando", "Доставка"],
  delivered: ["已投递", "Delivered", "配信済み", "전송됨", "Livré", "Zugestellt", "Entregado", "Entregue", "Доставлено"],
  needs_acceptance: ["待验收", "Awaiting acceptance", "受け入れ待ち", "인수 대기 중", "En attente d’acceptation", "Abnahme ausstehend", "Pendiente de aceptación", "Aguardando aceite", "Ожидает приёмки"],
  configuring: ["配置中", "Configuring", "設定中", "설정 중", "Configuration", "Konfiguration läuft", "Configurando", "Configurando", "Настройка"],
  accepting: ["验收中", "Acceptance in progress", "受け入れ検査中", "인수 검사 중", "Contrôle d’acceptation", "Abnahme läuft", "En revisión de aceptación", "Em análise de aceite", "Приёмка"],
  accepted: ["验收通过", "Accepted", "受け入れ済み", "인수 완료", "Accepté", "Abgenommen", "Aceptado", "Aceito", "Принято"],
};

const triggers: Labels = {
  manual: ["手动触发", "Manual", "手動", "수동", "Manuel", "Manuell", "Manual", "Manual", "Вручную"],
  web: ["网页启动", "Web", "Web から起動", "웹에서 시작", "Depuis le Web", "Webstart", "Desde la web", "Pela web", "Из веб-интерфейса"],
  foreman: ["厂长启动", "Foreman", "Foreman から起動", "Foreman에서 시작", "Depuis le Foreman", "Start durch Foreman", "Desde Foreman", "Pelo Foreman", "Запуск Foreman"],
  "foreman-rebuild": ["厂长重建", "Foreman rebuild", "Foreman による再構築", "Foreman이 재구성", "Reconstruction par le Foreman", "Neuaufbau durch Foreman", "Reconstrucción de Foreman", "Reconstrução pelo Foreman", "Пересборка через Foreman"],
  "factory-line": ["上游产线触发", "Upstream production line", "上流の生産ライン", "상위 생산 라인", "Ligne en amont", "Vorgelagerte Linie", "Línea de origen", "Linha de origem", "Предыдущая линия"],
  "package-acceptance": ["业务包验收", "Package acceptance", "パッケージ受け入れ", "패키지 인수", "Acceptation du paquet", "Paketabnahme", "Aceptación del paquete", "Aceite do pacote", "Приёмка пакета"],
  improvement: ["产物反馈", "Feedback", "フィードバック", "피드백", "Retour utilisateur", "Rückmeldung", "Comentarios", "Feedback", "Отзыв"],
  ingress: ["入站请求", "Inbound request", "受信リクエスト", "수신 요청", "Requête entrante", "Eingehende Anfrage", "Solicitud entrante", "Solicitação de entrada", "Входящий запрос"],
  "ingress-retry": ["入站请求重试", "Inbound request retry", "受信リクエストの再試行", "수신 요청 재시도", "Nouvel essai entrant", "Erneute eingehende Anfrage", "Reintento de entrada", "Nova tentativa de entrada", "Повтор входящего запроса"],
};

const decisions: Labels = {
  retry: ["重试", "Retry", "再試行", "다시 시도", "Réessayer", "Erneut versuchen", "Reintentar", "Tentar novamente", "Повторить"],
  new_run: ["重新运行", "Start a new run", "新規実行", "새 실행 시작", "Nouvelle exécution", "Neuen Lauf starten", "Iniciar otra ejecución", "Iniciar nova execução", "Новый запуск"],
  patch_machine: ["调整机器", "Update Machine", "Machine を更新", "Machine 업데이트", "Mettre à jour la Machine", "Machine aktualisieren", "Actualizar Machine", "Atualizar Machine", "Обновить Machine"],
  patch_operator: ["调整 Operator", "Update Operator", "Operator を更新", "Operator 업데이트", "Mettre à jour l’Operator", "Operator aktualisieren", "Actualizar Operator", "Atualizar Operator", "Обновить Operator"],
  combined: ["组合调整", "Combined changes", "複合的な変更", "통합 변경", "Modifications combinées", "Kombinierte Änderungen", "Cambios combinados", "Alterações combinadas", "Комплексные изменения"],
};

function labelFor(labels: Labels, key: string, locale: Locale, fallback = key): string {
  return Object.hasOwn(labels, key) ? labels[key][locales.indexOf(locale)] : fallback;
}

export function runTriggerLabel(trigger: string, locale: Locale): string {
  return labelFor(triggers, trigger, locale);
}

export function improvementDecisionLabel(decision: string, locale: Locale): string {
  return labelFor(decisions, decision, locale);
}

const unknownStatus: Record<Locale, string> = {
  "zh-CN": "未知", "en-US": "Unknown", "ja-JP": "不明", "ko-KR": "알 수 없음", "fr-FR": "Inconnu",
  "de-DE": "Unbekannt", "es-ES": "Desconocido", "pt-BR": "Desconhecido", "ru-RU": "Неизвестно",
};

export function statusLabel(status: unknown, locale: Locale, fallback = unknownStatus[locale]): string {
  if (typeof status !== "string" || !status) return fallback;
  return labelFor(statuses, status.toLowerCase(), locale, status);
}
