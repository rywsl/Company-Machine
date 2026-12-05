/** Browsers supply Origin for writes. Non-browser clients still pass the usual authentication checks. */
export function allowsManagementWrite(request: Request, configuredOrigin = process.env.MAO_CORS_ORIGIN?.trim()): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return request.headers.get("sec-fetch-site") !== "cross-site";
  if (origin === "null") return false;
  return origin === new URL(request.url).origin || origin === configuredOrigin;
}
