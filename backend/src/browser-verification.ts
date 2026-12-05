export type WebLoginMatch = { origin: string; pathPrefix: string; selector: string };

export const broadLoginMarker = /^(?:\*|html|body|:root)$/i;
export const adminLoginConfirmation = "confirmed-by-admin";

export function webBusinessOrigin(spec: { mode: string; entry?: string; businessOrigin?: string; match?: WebLoginMatch }): string | undefined {
  if (spec.mode !== "web") return;
  const address = spec.businessOrigin ?? spec.match?.origin ?? spec.entry;
  if (!address) return;
  const url = new URL(address);
  if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
}

export function webVerificationMatch(spec: { mode: string; match?: WebLoginMatch }): WebLoginMatch | undefined {
  if (spec.mode !== "web" || !spec.match) return;
  const { origin, pathPrefix, selector } = spec.match;
  if (typeof pathPrefix === "string" && pathPrefix.startsWith("/") && typeof selector === "string" && selector.trim() && !broadLoginMarker.test(selector.trim())) {
    return { origin, pathPrefix, selector };
  }
}

export function verificationPage(address: string, match: WebLoginMatch): boolean {
  const url = new URL(address);
  return url.origin === match.origin && (url.pathname === match.pathPrefix ||
    url.pathname.startsWith(match.pathPrefix.endsWith("/") ? match.pathPrefix : match.pathPrefix + "/"));
}

export function relatedAuthorizationTabs<T extends { id: string; openerId?: string }>(tabs: T[], rootId: string): T[] {
  const related = new Set([rootId]);
  for (let pass = 0; pass < tabs.length; pass++) {
    const before = related.size;
    for (const tab of tabs) if (tab.openerId && related.has(tab.openerId)) related.add(tab.id);
    if (related.size === before) break;
  }
  return tabs.filter(tab => related.has(tab.id));
}
