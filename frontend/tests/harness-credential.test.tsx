import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getHarnessCredentialOptions } from "../src/api";
import { ActionCardModal } from "../src/components/ActionCardModal";
import { humanActionLabel } from "../src/components/PassiveActionCard";
import { harnessCredentialAnswer, harnessKeyChoice } from "../src/harness-settings";
import type { HarnessCredentialOption, HumanActionCard } from "../src/types";

const card: HumanActionCard = {
  id: "request", kind: "harness_credential", status: "open",
  title: "Codex 凭据配置", summary: "仅用于 operator:codex:review",
  detail: "密钥将直接加密存入本地 Vault 保险箱并自动验证连通性，不会进入对话或日志。",
  payload: { role: "operator", runtime: "codex", model: "requested", base_url: "https://requested.example" },
  answerSchema: {}, idempotencyKey: "test", createdAt: "", updatedAt: "",
};
const source: HarnessCredentialOption = {
  profile_id: "operator:codex", base_url: "https://gateway.example/v1", model: "saved",
};

test("the credential modal identifies the actual target independently of its summary and keeps manual entry available", () => {
  const render = (item: HumanActionCard) => renderToStaticMarkup(
    <ActionCardModal card={item} onClose={() => {}} onConfigureForeman={() => {}} onChanged={async () => {}} />,
  );
  const legacy = render(card);
  expect(legacy).toContain("目标配置 · operator:codex<");
  expect(legacy).not.toContain("自动验证连通性");
  expect(legacy).toContain('type="password"');
  expect(legacy).toMatch(/<button[^>]*disabled[^>]*>存入保险箱并激活 Harness/);
  expect(render({ ...card, payload: { ...card.payload, profile_id: "operator:codex:collector" } }))
    .toContain("目标配置 · operator:codex:collector<");
  expect(render({ ...card, status: "answered" })).not.toContain('type="password"');
  expect(render({ ...card, kind: "secret_request" })).not.toContain("目标配置");
});

test("reusing a saved key keeps the requested model and the source endpoint without including manual input", () => {
  expect(harnessKeyChoice(source).label).toBe("使用已保存的 Key · operator:codex · gateway.example");
  for (const base_url of [source.base_url, ""]) {
    const answer = harnessCredentialAnswer({ ...source, base_url }, " requested ", "https://other.example", "discarded");
    expect(answer).toEqual({ api_key_profile_id: source.profile_id, base_url, model: "requested" });
    expect(humanActionLabel({ ...card, answer: { ...answer, action: "set_credential" } })).toBe("复用并激活 Harness");
  }
  expect(harnessCredentialAnswer(undefined, "requested", "https://requested.example", "fixture"))
    .toEqual({ value: "fixture", model: "requested", base_url: "https://requested.example" });
});

test("Foreman delegation distinguishes operators and binds only the chosen unit, profile and route", () => {
  const delegation = {
    system_id: "sys", system_name: "采集业务", unit_id: "one", unit_name: "采集工位", profile_id: "operator:codex:collector",
  };
  const supervisor = { ...source, profile_id: "foreman:codex", delegation };
  const first = harnessKeyChoice(supervisor);
  const second = harnessKeyChoice({ ...supervisor, delegation: { ...delegation, unit_id: "two" } });
  expect(first.label).toBe("授权厂长 Key · 采集业务 / 采集工位 · operator:codex:collector");
  expect(first.value).not.toBe(second.value);
  const answer = harnessCredentialAnswer(second.source, "ignored", "https://other.example", "discarded");
  expect(answer).toEqual({
    api_key_profile_id: "foreman:codex", base_url: source.base_url, model: source.model,
    delegate_unit_id: "two", delegate_profile_id: delegation.profile_id,
  });
  expect(humanActionLabel({ ...card, answer: { ...answer, action: "set_credential" } })).toBe("授权给指定 Operator");
});

test("credential options are read for a single action without caching", async () => {
  const fetch = globalThis.fetch;
  let request: Request | undefined;
  globalThis.fetch = (async (path, init) => {
    request = new Request("http://localhost" + path, init);
    return Response.json({ items: [source] });
  }) as typeof fetch;
  try {
    expect(await getHarnessCredentialOptions("test/id")).toEqual({ items: [source] });
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe("http://localhost/api/v1/human-actions/test%2Fid/credential-options");
    expect(request?.cache).toBe("no-store");
  } finally {
    globalThis.fetch = fetch;
  }
});
