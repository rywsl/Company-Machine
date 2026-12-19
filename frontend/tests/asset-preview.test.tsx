import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getAssetContent } from "../src/api";
import { AssetContentPreview, StructuredPreview } from "../src/components/AssetPreview";

test("structured assets open on demand with scoped requests and never accept another record", async () => {
  const original = globalThis.fetch;
  const abort = new AbortController();
  let calls = 0;
  const id = "report:1";
  const scope = { business_system_id: "org", project_id: "unit/1" };
  try {
    globalThis.fetch = (async (url: string, options: RequestInit) => {
      calls++;
      expect(url).toBe("/api/web/assets/report%3A1/content?business_system_id=org&project_id=unit%2F1");
      expect(options.signal).toBe(abort.signal);
      return Response.json({ id: calls === 1 ? id : "wrong", content: { total: 0 }, truncated: false });
    }) as unknown as typeof fetch;
    const html = renderToStaticMarkup(<AssetContentPreview locale="zh-CN" title="Report" scope={scope}
      asset={{ id, type: "report", sealed: true, expired: false, has_content: true }} />);
    expect(html).toContain("预览内容");
    expect(html).not.toContain("dialog");
    expect(calls).toBe(0);
    expect((await getAssetContent(id, scope, abort.signal)).content.total).toBe(0);
    await expect(getAssetContent(id, scope, abort.signal)).rejects.toThrow("Invalid asset content");
  } finally { globalThis.fetch = original; }
});

test("structured previews retain findings, evidence counts, coverage limits and safe links", () => {
  const content = {
    $preview: {
      version: 1,
      labels: { insights: "发现", coverage: "采集范围与缺口", unique: "去重后候选", details: "实读", exhaustive: "穷尽采集", evidence: "证据" },
      groups: { insights: { title: "finding", body: "value", link: "sources", linkLabel: "查看原文" } },
      summary: "coverage",
    },
    topic: "Sample", insights: Array.from({ length: 13 }, (_, i) => ({
      key: "identifier", finding: "Observation " + (i + 1), value: "人均 35 元/人",
      sources: ["https://example.org/report/" + i], evidence: [{ excerpt: "reported" }],
    })), coverage: { unique: 31, details: 12, exhaustive: false, gaps: "not exhaustive" },
  };
  const html = renderToStaticMarkup(<StructuredPreview content={content} locale="zh-CN" />);
  for (const text of ["Observation 13", "人均 35 元/人", "采集范围与缺口", "穷尽采集", "否", "实读", "去重后候选", "证据", "查看原文", "JSON"]) {
    expect(html).toContain(text);
  }
  expect(html.match(/<h3 title="finding">/g)).toHaveLength(13);
  expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(13);
  expect(html).toContain('href="https://example.org/report/12"');
  expect(html).toContain("identifier");
  expect(html).not.toContain("$preview");
  expect(html).toContain("<strong>12</strong>");
  expect(html).toContain("<strong>31</strong>");
});

test("generic previews support tables, mixed records and untrusted strings as text", () => {
  const table = renderToStaticMarkup(<StructuredPreview locale="en-US" content={
    Array.from({ length: 45 }, (_, i) => ({ qty: i, enabled: false, note: null }))
  } />);
  expect(table).toContain("<table>");
  expect(table).toContain("<td>0</td>");
  expect(table).toContain("<td>false</td>");
  expect(table).toContain("Show more");
  const mixed = renderToStaticMarkup(<StructuredPreview locale="zh-CN" truncated content={{
    任意字段: ["javascript:alert(1)", "https://someone:private@example.org/", { title: "<img onerror=alert(1)>", sources: ["data:text/html,abc"] }],
  }} />);
  expect(mixed).toContain("任意字段");
  expect(mixed).toContain("预览仅展示部分内容");
  expect(mixed).toContain("&lt;img");
  expect(mixed).not.toContain("href=");
  expect(mixed).not.toContain("<img");
  expect(renderToStaticMarkup(<StructuredPreview content={{}} locale="zh-CN" />)).toContain("暂无内容");
});

test("unannotated assets keep original field names and values even when names overlap another business", () => {
  const content = {
    records: [{ key: "K", details: "仓库盘点", unique: false, finding: "F", sources: ["X"], evidence: [1] }],
    coverage: { exhaustive: false, quantity: 36 },
  };
  const html = renderToStaticMarkup(<StructuredPreview content={content} locale="zh-CN" />);
  for (const text of ["records", "key", "K", "details", "仓库盘点", "unique", "否", "finding", "sources", "evidence", "coverage"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(/实读|去重后候选|采集范围|非穷尽|查看原文|asset-metrics|<h3/);
});

test("display declarations only select existing fields and cannot inject links, markup or hide invalid fields", () => {
  const content = {
    $preview: { version: 1, summary: "stats", labels: { records: "<img>", qty: 3 },
      groups: { records: { title: "constructor", body: "nested", link: "url", linkLabel: "<script>" } } },
    records: [{ nested: { qty: 1 }, url: "javascript:alert(1)" }], stats: { qty: 0, delta: -2 },
  };
  const html = renderToStaticMarkup(<StructuredPreview content={content} locale="zh-CN" />);
  expect(html).toContain("&lt;img&gt;");
  expect(html).toContain("nested");
  expect(html).toContain("javascript:alert(1)");
  expect(html).toContain("qty <strong>0</strong>");
  expect(html).toContain("delta <strong>-2</strong>");
  expect(html).not.toMatch(/<script|<img|href=|<h3/);
  const fallback = renderToStaticMarkup(<StructuredPreview content={{ $preview: { version: 2 }, value: false }} locale="en-US" />);
  expect(fallback).toContain("$preview");
  expect(fallback).toContain("false");
});
