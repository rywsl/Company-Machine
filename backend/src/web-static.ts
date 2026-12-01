import { statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

export function webStaticResponse(pathname: string, directory = process.env.MAO_WEB_DIST ?? "frontend/dist"): Response {
  const root = resolve(directory);
  const index = resolve(root, "index.html");
  const candidate = pathname === "/" ? index : resolve(root, pathname.replace(/^\/+/, ""));
  const within = relative(root, candidate);
  if (!within || within === ".." || within.startsWith(".." + sep) || isAbsolute(within)) {
    return new Response("not found", { status: 404 });
  }
  const file = statSync(candidate, { throwIfNoEntry: false })?.isFile()
    ? candidate
    : extname(candidate) ? undefined : index;
  if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) return new Response("not found", { status: 404 });
  return new Response(Bun.file(file), {
    headers: { "content-type": contentTypes[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" },
  });
}
