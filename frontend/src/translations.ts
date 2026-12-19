import { locales, type Locale } from "../../shared/locales";
import { basicConstitutionText } from "../../backend/src/constitution-text";
import { activity } from "./copy/activity";
import { assets } from "./copy/assets";
import { composition } from "./copy/composition";
import { preferences } from "./copy/preferences";
import { shell } from "./copy/shell";

export type Translations = readonly [
  en: string, ja: string, ko: string, fr: string, de: string, es: string, pt: string, ru: string,
];

export function byLocale<T>(make: (locale: Locale) => T): Record<Locale, T> {
  return Object.fromEntries(locales.map(id => [id, make(id)])) as Record<Locale, T>;
}

const column = byLocale(locale => locales.indexOf(locale) - 1);
export const copy = { ...shell, ...assets, ...composition, ...activity, ...preferences };
const numbers = byLocale(locale => new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }));

/** The source message is always a literal from the application. Values are inserted once. */
export function tr(locale: Locale, source: keyof typeof copy, ...values: unknown[]): string {
  const pattern = locale === "zh-CN" ? source : copy[source]?.[column[locale]] ?? source;
  return values.length ? pattern.replace(/\{(\d+)\}/g, (_, index) => {
    const value = values[Number(index)];
    return typeof value === "number" ? numbers[locale].format(value) : String(value);
  }) : pattern;
}

const units: Record<Locale, [string, string, string?]> = {
  "zh-CN": ["项", "项"], "en-US": ["item", "items"], "ja-JP": ["件", "件"], "ko-KR": ["개", "개"],
  "fr-FR": ["élément", "éléments"], "de-DE": ["Eintrag", "Einträge"], "es-ES": ["elemento", "elementos"],
  "pt-BR": ["item", "itens"], "ru-RU": ["элемент", "элементов", "элемента"],
};
const pluralRules = byLocale(locale => new Intl.PluralRules(locale));

export function itemCount(locale: Locale, count: number): string {
  const [one, other, few] = units[locale];
  const rule = pluralRules[locale].select(count);
  return numbers[locale].format(count) + " " + (rule === "one" ? one : rule === "few" && few ? few : other);
}

/** Only the built-in reference is application copy. Signed content and drafts are opaque. */
export function constitutionText(locale: Locale, kind: string | undefined, text?: string): string {
  if (text && (kind !== "builtin_reference" || text !== basicConstitutionText)) return text;
  return [
    tr(locale, "只有采集工位可以从外部接收数据，只有发布工位可以对外发布。"),
    tr(locale, "转换工位可以不联网，也可以只访问指定的服务提供商。"),
    tr(locale, "发布工位必须防止重复提交，并核验每次发布的回执。"),
    tr(locale, "每项校验都必须提供至少一个应通过的样例和一个应拒绝的样例。"),
  ].join("\n");
}
