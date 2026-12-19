import { createContext, useContext } from "react";
import { isLocale, type Locale } from "../../shared/locales";

export const LocaleContext = createContext<Locale>("zh-CN");
export function useLocale() {
  return useContext(LocaleContext);
}

/** Non-React event handlers read the same language as the document. */
export function documentLocale(): Locale {
  const lang = typeof document === "undefined" ? undefined : document.documentElement.lang;
  return isLocale(lang) ? lang : "zh-CN";
}
