import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { answerProjectUpload } from "../src/api";
import { ActionCardModal } from "../src/components/ActionCardModal";
import { humanActionLabel } from "../src/components/PassiveActionCard";
import { projectUploadFiles } from "../src/project-upload";
import type { HumanActionCard } from "../src/types";

const card: HumanActionCard = {
  id: "card-1", kind: "foreman_question", status: "open", title: "请提供订单脚本", summary: "请提供订单脚本",
  detail: "用于核对订单字段。", payload: { input: "project_upload" }, answerSchema: {},
  idempotencyKey: "order", createdAt: "", updatedAt: "",
};

test("only a pending Foreman project request offers the local upload controls", () => {
  const render = (item: HumanActionCard) => renderToStaticMarkup(
    <ActionCardModal card={item} onClose={() => {}} onConfigureForeman={() => {}} onChanged={async () => {}} />,
  );
  const prompt = render(card);
  expect(prompt).toContain("上传本地项目");
  expect(prompt.match(/请提供订单脚本/g)).toHaveLength(1);
  expect(prompt).toContain("用于核对订单字段。");
  expect(prompt).toContain("选择文件夹");
  expect(prompt).toContain("webkitdirectory");
  expect(prompt).toContain("选择文件<");
  expect(prompt).toMatch(/<button[^>]*disabled[^>]*>上传并继续/);
  expect(prompt).toContain("稍后处理");
  expect(prompt).not.toContain("自定义回答");
  const choice = render({ ...card, payload: { options: ["继续"] } });
  expect(choice).toContain("自定义回答");
  expect(choice).not.toContain('type="file"');
  expect(render({ ...card, kind: "foreman_failed" })).not.toContain('type="file"');
  const answered = { ...card, status: "answered", answer: { action: "upload", value: "已上传本地项目（2 个文件）", fileCount: 2 } };
  expect(render(answered)).not.toContain('type="file"');
  expect(humanActionLabel(answered)).toBe(answered.answer.value);
});

test("Web answers the claimed card with relative paths and bytes after excluding private files", async () => {
  const folderFile = (path: string) => Object.defineProperty(new File(["same"], path.split("/").at(-1)!), "webkitRelativePath", { value: "订单/" + path });
  const excluded = [".git/config", ".env", "lib/.ENV.local", ".npmrc", ".netrc", ".mao-source.json", "lib/node_modules/package/file"];
  const paths = ["src/订单.ts", "test/订单.ts", ".env.example", "etc/.env.dev.sample", ".env.template"];
  const entries = projectUploadFiles([...excluded, ...paths].map(folderFile));
  expect(entries.map(entry => entry.path)).toEqual(paths);
  expect(projectUploadFiles([new File(["credential"], ".env")])).toEqual([]);
  expect(projectUploadFiles([new File([], "empty.txt")])[0].path).toBe("empty.txt");
  const fetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = (async (path, init) => {
    requests.push(new Request("http://localhost" + path, init));
    return Response.json({ ...card, status: "answered" });
  }) as typeof fetch;
  try {
    expect(() => answerProjectUpload(card.id, "claim", [])).toThrow();
    await answerProjectUpload(card.id, "claim", entries);
  } finally {
    globalThis.fetch = fetch;
  }
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request.url).toBe("http://localhost/api/v1/human-actions/card-1/answer");
  expect(request.method).toBe("POST");
  expect(request.headers.get("content-type")).toStartWith("multipart/form-data; boundary=");
  const body = await request.formData();
  expect(new Set(body.keys())).toEqual(new Set(["claim_token", "files", "paths"]));
  expect(body.get("claim_token")).toBe("claim");
  expect(body.getAll("paths")).toEqual(paths);
  const files = body.getAll("files") as File[];
  expect(files.map(file => file.name)).toEqual(paths.map(path => path.split("/").at(-1)!));
  expect(await Promise.all(files.map(file => file.text()))).toEqual(paths.map(() => "same"));
});
