/** Browsers supply Origin for writes. Non-browser clients still pass the usual authentication checks. */
export function allowsManagementWrite(request: Request, configuredOrigin = process.env.MAO_CORS_ORIGIN?.trim()): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") !== "cross-site";
  if (origin === "null") return false;
  const target = new URL(request.url);
  if (origin === target.origin || origin === configuredOrigin) return true;
  const publicOrigin = process.env.MAO_MACHINE_MANAGEMENT_ORIGIN?.trim();
  return Boolean(publicOrigin && publicOrigin === origin && new URL(origin).host === target.host);
}
