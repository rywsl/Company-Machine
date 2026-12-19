import { type Locale, matchLocale } from "../../shared/locales";
import { getActivePlatformSettings } from "./platform-settings";

// The isolated Machine origin has no access to the management UI's browser state.
export function gatewayLocale(request: Request): Locale {
  let selected: Locale | undefined;
  let quality = 0;
  for (const entry of (request.headers.get("accept-language") ?? "").split(",")) {
    const match = /^([a-z]{2}(?:-[a-z0-9]{1,8})*)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(entry.trim());
    if (!match) continue;
    const weight = Number(match[2] ?? 1);
    if (weight <= quality) continue;
    const locale = matchLocale(match[1]);
    if (locale) { selected = locale; quality = weight; }
  }
  return selected ?? getActivePlatformSettings().uiLocale;
}

type GatewayMessages = {
  prompt: string;
  invalid: string;
  submit: string;
  required: string;
  unavailable: string;
  missingOrigin: string;
  socket: string;
  upstream: string;
};

export const gatewayMessages: Record<Locale, GatewayMessages> = {
  "zh-CN": {
    prompt: "输入此 Machine 的访问凭据", invalid: "访问凭据无效", submit: "访问", required: "需要此 Machine 的访问凭据",
    unavailable: "Machine 服务尚未就绪", missingOrigin: "Machine 隔离来源尚未配置",
    socket: "Machine WebSocket 连接失败", upstream: "Machine 上游服务不可用",
  },
  "en-US": {
    prompt: "Enter the access token for this Machine", invalid: "Invalid access token", submit: "Open", required: "An access token is required for this Machine",
    unavailable: "The Machine service is not ready", missingOrigin: "The isolated origin for this Machine is not configured",
    socket: "Could not connect to the Machine WebSocket", upstream: "The upstream Machine service is unavailable",
  },
  "ja-JP": {
    prompt: "この Machine のアクセストークンを入力してください", invalid: "アクセストークンが無効です", submit: "開く", required: "この Machine にはアクセストークンが必要です",
    unavailable: "Machine サービスは準備中です", missingOrigin: "Machine の分離用オリジンが未設定です",
    socket: "Machine の WebSocket に接続できません", upstream: "Machine の上流サービスを利用できません",
  },
  "ko-KR": {
    prompt: "이 Machine의 액세스 토큰을 입력하세요", invalid: "액세스 토큰이 올바르지 않습니다", submit: "열기", required: "이 Machine에 액세스하려면 토큰이 필요합니다",
    unavailable: "Machine 서비스가 아직 준비되지 않았습니다", missingOrigin: "Machine의 격리된 출처가 설정되지 않았습니다",
    socket: "Machine WebSocket에 연결할 수 없습니다", upstream: "Machine의 업스트림 서비스를 사용할 수 없습니다",
  },
  "fr-FR": {
    prompt: "Saisissez le jeton d’accès à cette Machine", invalid: "Jeton d’accès invalide", submit: "Ouvrir", required: "Un jeton d’accès est requis pour cette Machine",
    unavailable: "Le service Machine n’est pas encore prêt", missingOrigin: "L’origine isolée de cette Machine n’est pas configurée",
    socket: "Impossible de se connecter au WebSocket de cette Machine", upstream: "Le service en amont de cette Machine est indisponible",
  },
  "de-DE": {
    prompt: "Geben Sie das Zugriffstoken für diese Machine ein", invalid: "Ungültiges Zugriffstoken", submit: "Öffnen", required: "Für diese Machine ist ein Zugriffstoken erforderlich",
    unavailable: "Der Machine-Dienst ist noch nicht bereit", missingOrigin: "Der isolierte Ursprung dieser Machine ist nicht konfiguriert",
    socket: "Die WebSocket-Verbindung zur Machine ist fehlgeschlagen", upstream: "Der vorgeschaltete Dienst der Machine ist nicht verfügbar",
  },
  "es-ES": {
    prompt: "Introduce el token de acceso de esta Machine", invalid: "Token de acceso no válido", submit: "Abrir", required: "Esta Machine requiere un token de acceso",
    unavailable: "El servicio de la Machine aún no está listo", missingOrigin: "No se ha configurado el origen aislado de la Machine",
    socket: "No se pudo conectar al WebSocket de la Machine", upstream: "El servicio de origen de la Machine no está disponible",
  },
  "pt-BR": {
    prompt: "Insira o token de acesso desta Machine", invalid: "Token de acesso inválido", submit: "Acessar", required: "Esta Machine requer um token de acesso",
    unavailable: "O serviço da Machine ainda não está pronto", missingOrigin: "A origem isolada desta Machine não foi configurada",
    socket: "Não foi possível conectar ao WebSocket da Machine", upstream: "O serviço de origem da Machine não está disponível",
  },
  "ru-RU": {
    prompt: "Введите токен доступа к этой Machine", invalid: "Неверный токен доступа", submit: "Открыть", required: "Для этой Machine требуется токен доступа",
    unavailable: "Сервис Machine пока не готов", missingOrigin: "Изолированный источник Machine не настроен",
    socket: "Не удалось подключиться к WebSocket этой Machine", upstream: "Вышестоящий сервис Machine недоступен",
  },
};
