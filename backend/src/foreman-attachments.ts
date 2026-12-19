import { archiveUploadedProject, AuthoredProjectSourceError } from "./authored-project-source";
import type { BlobProvider } from "./providers";

// Grants are written with the server-generated inbox in its transaction. Neither
// user-provided metadata nor a digest in a message can grant access to a blob.
export const attachmentKey = (inbox: string) => "foreman-attachments:" + inbox;

export function attachmentDigests(record?: Record<string, unknown>): string[] {
  if (!record) return [];
  const values = record.digests;
  if (!Array.isArray(values) || !values.every(value => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value))) {
    throw new Error("invalid-foreman-attachment-grant");
  }
  return values;
}

export function addAttachment(digest: string, current?: Record<string, unknown>) {
  return { digests: [...new Set([...attachmentDigests(current), digest])] };
}

type WebTalk = { input: Record<string, unknown>; files: File[] };
function invalid(message: string) {
  return Response.json({ code: "TALK_ATTACHMENT_INVALID", message }, { status: 400 });
}

export async function readWebTalk(request: Request): Promise<WebTalk | Response> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    const value = await request.json().catch(() => null);
    return { input: value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}, files: [] };
  }
  const form = await request.formData().catch(() => undefined);
  const raw = form?.get("message");
  if (!form || typeof raw !== "string" || form.getAll("message").length !== 1
    || [...form.keys()].some(key => key !== "files" && key !== "message")) return invalid("附件请求格式无效");
  let input: Record<string, unknown>;
  try { input = JSON.parse(raw); } catch { return invalid("附件消息格式无效"); }
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.text !== "string"
    || Object.keys(input).some(key => !["text", "business_system_id", "project_id", "references", "append_to_inbox_id", "foreman_session_id"].includes(key))) {
    return invalid("附件消息格式无效");
  }
  const files = form.getAll("files");
  if (!files.length || !files.every((file): file is File => typeof file !== "string" && file.size > 0
    && Boolean(file.name) && !/[/\\\u0000-\u001f\u007f]/.test(file.name) && new TextEncoder().encode(file.name).length <= 255)) {
    return invalid("请选择有内容、文件名有效的附件");
  }
  return { input, files };
}

/** Only persist after authorization and inbox/scope checks. Keep the original bytes out of talk history. */
export async function saveTalkFiles(files: File[], text: string, blob: Pick<BlobProvider, "put">) {
  if (!files.length) return { text, digest: undefined };
  try {
    const names = files.map(file => file.name);
    const { bytes, digest, fileCount } = await archiveUploadedProject(files, names);
    if (fileCount !== files.length) return invalid("附件包含不可上传的配置文件");
    if (await blob.put(bytes, digest) !== digest) throw new Error("attachment checksum mismatch");
    return { digest, text: [text.trim(), "附件：" + names.join("、")].filter(Boolean).join("\n\n") };
  } catch (error) {
    if (error instanceof AuthoredProjectSourceError) return invalid("附件名称重复或不受支持，请重命名后再试");
    return Response.json({ code: "TALK_ATTACHMENT_FAILED", message: "附件保存失败，请重试" }, { status: 503 });
  }
}
