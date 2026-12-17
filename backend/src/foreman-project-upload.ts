import { archiveUploadedProject, AuthoredProjectSourceError } from "./authored-project-source";
import type { HumanActionCard } from "./human-action-cards";
import type { BlobProvider } from "./providers";

export function isProjectUploadCard(card: HumanActionCard) {
  return card.kind === "foreman_question" && card.payload.input === "project_upload";
}

export function canManageProjectUpload(card: HumanActionCard, mailbox: boolean,
  principal?: { role: string; businessSystems?: ReadonlySet<string>; projects?: ReadonlySet<string> }) {
  if (mailbox || !principal) return false;
  if (principal.role === "admin") return true;
  if (principal.role !== "foreman") return false;
  return Boolean(card.businessSystemId && (principal.businessSystems?.has("*") || principal.businessSystems?.has(card.businessSystemId))
    || card.projectId && (principal.projects?.has("*") || principal.projects?.has(card.projectId)));
}

/** Only files from this submission can give an inbox access to a blob. Never accept client-supplied references. */
export async function readProjectUploadAnswer(request: Request, card: HumanActionCard, now: string,
  blob: Pick<BlobProvider, "put">, response: (body: unknown, status?: number) => Response) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    return response({ code: "PROJECT_UPLOAD_REQUIRED", message: "请选择要上传的本地项目文件" }, 400);
  }
  const form = await request.formData().catch(() => undefined);
  const token = form?.get("claim_token");
  if (!form || typeof token !== "string" || !token || form.getAll("claim_token").length !== 1
    || [...form.keys()].some(key => !["claim_token", "files", "paths"].includes(key))) {
    return response({ code: "PROJECT_UPLOAD_INVALID", message: "项目上传格式无效" }, 400);
  }
  if (card.claimToken !== token || !card.sourceRef || card.status !== "answered" && (card.status !== "claimed"
    || card.expiresAt && card.expiresAt <= now || card.claimExpiresAt && card.claimExpiresAt <= now)) {
    return response({ code: "PROJECT_UPLOAD_CLAIM_INVALID", message: "此上传请求已失效，请刷新后重试" }, 409);
  }
  try {
    const { bytes, digest, fileCount } = await archiveUploadedProject(form.getAll("files"), form.getAll("paths"));
    if (card.status === "answered") {
      return card.answer?.digest === digest ? response(card)
        : response({ code: "FOREMAN_QUESTION_ANSWER_CONFLICT", message: "此请求已收到其他项目文件，请刷新后核对" }, 409);
    }
    if (await blob.put(bytes, digest) !== digest) throw new Error("Project upload checksum mismatch");
    return { claim_token: token, by: card.claimedBy, answer: {
      action: "upload", value: `已上传本地项目（${fileCount} 个文件）`, digest, fileCount,
    } };
  } catch (error) {
    if (error instanceof AuthoredProjectSourceError) return response({ code: "PROJECT_UPLOAD_INVALID", message: error.message }, 400);
    return response({ code: "PROJECT_UPLOAD_FAILED", message: "项目文件保存失败，请重试" }, 503);
  }
}
