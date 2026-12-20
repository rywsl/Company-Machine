import { expect, test } from "bun:test";
import { renderToStaticMarkup as markup } from "react-dom/server";
import type { A2AConnection, A2ADirectory } from "../../shared/a2a";
import { locales } from "../../shared/locales";
import {
  A2AConnectionRow, A2AGrantsForm, A2AInvite, A2AProvider, A2ASettings, grantAction,
} from "../src/components/A2AConnections";
import { LocaleContext } from "../src/locale";
import { tr } from "../src/translations";

const pending: A2AConnection = {
  peer: "p1", status: "pending", card: {
    name: "Atlas", description: "<script>claim()</script>", endpoint: "https://atlas.example/a2a",
    protocolBinding: "JSONRPC", protocolVersion: "1.0", version: "1", skills: [],
  },
  createdAt: "2026-12-20T08:30:00Z", fingerprint: "inbound-fingerprint", firstMessage: "<img src=prompt>",
  inbound: true, hasSendToken: false, sent: 0, received: 0, foreman: false, operatorIds: [], reviews: [],
};
const connected: A2AConnection = {
  ...pending, status: "connected", lastContactAt: pending.createdAt, sent: 3, received: 1, foreman: true, operatorIds: ["one", "two"], hasSendToken: true, systemId: "sys",
  sendFingerprint: "outbound-fingerprint", reviews: [
    { role: "operator", actor: "one", verdict: "caution", reason: "Check the totals", at: pending.createdAt },
    { role: "foreman", actor: "f", verdict: "positive", reason: "Good result", at: pending.createdAt },
  ],
};
const data: A2ADirectory = {
  enabled: true, publicUrl: "https://factory.example", items: [pending],
  systems: [{ id: "sys", name: "Factory" }], operators: [
    { id: "one", name: "Packing", systemId: "sys" }, { id: "two", name: "Cutting", systemId: "sys" },
  ],
};
const props = { data, busy: false, save: async () => {} };

test("A2A settings require administrator visibility and incoming requests default to conversation only", () => {
  const settings = (enabled: boolean) => markup(<A2AProvider enabled={enabled} blocked={false}><A2ASettings /></A2AProvider>);
  expect(settings(false)).toBe("");
  expect(settings(true)).toContain("A2A 连接");
  const invite = markup(<A2AInvite {...props} item={pending} later={() => {}} />);
  for (const label of ["外部 Agent 请求连接", "身份待核验", "Atlas", "atlas.example", "对方自述", "首条委托", "Agent Card",
    "inbound-fingerprint", "授权不代表可信", "仅交流", "拒绝", "稍后", "批准"]) expect(invite).toContain(label);
  expect(invite).not.toMatch(/<script>|<img | checked|name="receiveToken"/);
  expect(invite).toContain("&lt;img src=prompt&gt;");
  expect(grantAction(new FormData(), pending.card, pending)).toEqual({
    action: "approve", peer: "p1", foreman: false, operatorIds: [],
  });
});

test("A2A connection grants separate execution, outbound roles and optional write-only credentials", () => {
  const form = new FormData();
  form.set("system", "sys");
  form.append("operator", "one");
  form.append("operator", "two");
  form.set("sendToken", "  synthetic-outgoing  ");
  form.set("receiveToken", "synthetic-incoming");
  expect(grantAction(form, pending.card)).toEqual({
    action: "add", card: pending.card, foreman: false, operatorIds: ["one", "two"], systemId: "sys",
    sendToken: "synthetic-outgoing", receiveToken: "synthetic-incoming",
  });
  form.delete("system");
  form.delete("operator");
  form.set("foreman", "on");
  form.set("sendToken", "");
  expect(grantAction(form, connected.card, connected)).toEqual({
    action: "update", peer: "p1", foreman: true, operatorIds: [],
  });
  const preview = markup(<A2AGrantsForm {...props} card={pending.card} />);
  expect(preview.match(/type="password"/g)).toHaveLength(2);
  expect(preview).toContain("确认添加");
  const active = markup(<A2AConnectionRow {...props} item={connected} />);
  expect(active).toContain("已连接");
  expect(active).toContain("厂长可发送");
  expect(active).toContain("2 个工位");
  expect(active).toContain("最近评价 · 需复核");
  expect(active).toContain("Check the totals");
  expect(active).toContain("Good result");
  expect(active).toContain("outbound-fingerprint");
  expect(active).toContain("发出 3 次 · 收到 1 条");
  expect(active).toContain("撤销");
  expect(active.match(/ checked/g)).toHaveLength(3);
  expect(active).not.toMatch(/type="password"[^>]+value=|name="receiveToken"/);
  const revoked = markup(<A2AConnectionRow {...props} item={{ ...connected, status: "revoked" }} />);
  expect(revoked).toContain("已撤销");
  expect(revoked).not.toMatch(/<form|type="password"|厂长可发送/);
});

test("A2A invitations and review labels follow the interface locale while external text stays verbatim", () => {
  for (const locale of locales) {
    const html = markup(<LocaleContext.Provider value={locale}>
      <A2AInvite {...props} item={pending} later={() => {}} />
      <A2AConnectionRow {...props} item={connected} />
    </LocaleContext.Provider>);
    expect(html).toContain(tr(locale, "外部 Agent 请求连接"));
    expect(html).toContain(tr(locale, "身份待核验"));
    expect(html).toContain(tr(locale, "需复核"));
    expect(html).toContain("Check the totals");
  }
});
