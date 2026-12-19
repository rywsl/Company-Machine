/** Canonical persisted/transport IDs. Guide directories retain their historical short names. */
export const locales = ["zh-CN", "en-US", "ja-JP", "ko-KR", "fr-FR", "de-DE", "es-ES", "pt-BR", "ru-RU"] as const;
export type Locale = (typeof locales)[number];

export const localeNames: Record<Locale, string> = {
  "zh-CN": "简体中文", "en-US": "English", "ja-JP": "日本語", "ko-KR": "한국어",
  "fr-FR": "Français", "de-DE": "Deutsch", "es-ES": "Español", "pt-BR": "Português (BR)", "ru-RU": "Русский",
};

export const guideLocales: Record<Locale, string> = {
  "zh-CN": "zh-CN", "en-US": "en", "ja-JP": "ja", "ko-KR": "ko", "fr-FR": "fr",
  "de-DE": "de", "es-ES": "es", "pt-BR": "pt-BR", "ru-RU": "ru",
};

/** Settings writes must be strict. Only negotiate aliases at the browser/CLI boundary. */
export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

export function matchLocale(value: unknown): Locale | undefined {
  if (typeof value !== "string") return;
  const tag = value.trim().split(/[.@]/, 1)[0].replaceAll("_", "-").toLowerCase();
  if (!/^[a-z]{2}(?:-[a-z0-9]{2,8})*$/.test(tag)) return;
  return locales.find(id => id.startsWith(tag.slice(0, 2) + "-"));
}

export function resolveLocale(value: unknown, fallback: Locale = "zh-CN"): Locale {
  return matchLocale(value) ?? fallback;
}

export function baseLocale(locale: Locale): "zh-CN" | "en-US" {
  return locale === "zh-CN" ? "zh-CN" : "en-US";
}

// These are accepted wire values. The user must type the exact name, with no normalization.
export const deletionPhrases: Record<Locale, string> = {
  "zh-CN": "确认删除 {name}", "en-US": "Confirm delete {name}", "ja-JP": "{name} の削除を確認",
  "ko-KR": "{name} 삭제 확인", "fr-FR": "Confirmer la suppression de {name}",
  "de-DE": "Löschen von {name} bestätigen", "es-ES": "Confirmar la eliminación de {name}",
  "pt-BR": "Confirmar a exclusão de {name}", "ru-RU": "Подтвердить удаление {name}",
};

export function deletionPhrase(locale: Locale, name: string): string {
  return deletionPhrases[locale].replace("{name}", () => name);
}
