import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { ForemanResearchError, bingSearchProvider, chinaSearchProvider, createForemanResearchGateway, createResearchWorkspace, fetchResearchUrl, retrieveResearchUrls, searchResearch, summarizeResearch } from "../src/foreman-research";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 as const }];

test("research fetch validates public HTTPS URLs and blocks SSRF addresses", async () => {
  await expect(fetchResearchUrl("http://example.com", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_URL_INVALID" });
  await expect(fetchResearchUrl("https://127.0.0.1", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
  await expect(fetchResearchUrl("https://192.168.1.1", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
  await expect(fetchResearchUrl("https://[::ffff:127.0.0.1]", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
  await expect(fetchResearchUrl("https://[2001:db8::1]", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
  await expect(fetchResearchUrl("https://example.com", {
    lookup: async () => [{ address: "10.0.0.2", family: 4 }],
    fetcher: async () => new Response("should not be called"),
  })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
});

test("research normalizes a single Markdown link before fetching", async () => {
  const calls: string[] = [];
  await fetchResearchUrl("[Example](https://example.com/page)", {
    lookup: publicLookup,
    fetcher: async input => {
      calls.push(String(input));
      return new Response("ok", { status: 200 });
    },
  });
  expect(calls).toEqual(["https://example.com/page"]);
});

test("research fetch follows bounded public redirects and preserves evidence digest", async () => {
  const calls: string[] = [];
  const document = await fetchResearchUrl("https://example.com/start", {
    lookup: publicLookup,
    fetcher: async input => {
      calls.push(String(input));
      if (calls.length === 1) return new Response(null, { status: 302, headers: { location: "/article" } });
      return new Response("<html><title>热点页面</title><body>第一段 研究内容</body></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  expect(calls).toEqual(["https://example.com/start", "https://example.com/article"]);
  expect(document.finalUrl).toBe("https://example.com/article");
  expect(document.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(summarizeResearch(document)).toMatchObject({ title: "热点页面", summary: "热点页面 第一段 研究内容", size: document.bytes.byteLength, digest: document.digest });
});

test("research fetch rejects private redirects and oversized responses", async () => {
  await expect(fetchResearchUrl("https://example.com/start", {
    lookup: publicLookup,
    fetcher: async () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/admin" } }),
  })).rejects.toMatchObject({ code: "RESEARCH_REDIRECT_INVALID" });
  await expect(fetchResearchUrl("https://example.com/large", {
    lookup: publicLookup,
    maxBytes: 3,
    fetcher: async () => new Response("1234", { status: 200 }),
  })).rejects.toMatchObject({ code: "RESEARCH_RESPONSE_TOO_LARGE" });
});

test("research fetch supports explicit API methods, bodies, and headers", async () => {
  let seen: { method?: string; body?: string; authorization?: string } | undefined;
  const document = await fetchResearchUrl({ url: "https://api.example.com/analyze", method: "POST", headers: { authorization: "Bearer test", "content-type": "application/json" }, body: "{\"topic\":\"hot\"}" }, {
    lookup: publicLookup,
    fetcher: async (_input, init) => {
      seen = { method: init?.method, body: typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array), authorization: new Headers(init?.headers).get("authorization") ?? undefined };
      return new Response("{\"ok\":true}", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  expect(seen).toEqual({ method: "POST", body: "{\"topic\":\"hot\"}", authorization: "Bearer test" });
  expect(document.status).toBe(200);
  await expect(fetchResearchUrl({ url: "https://api.example.com/analyze", method: "GET", body: "invalid" }, { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_REQUEST_INVALID" });
  await expect(fetchResearchUrl({ url: "https://api.example.com/analyze", method: "POST", body: "1234" }, { lookup: publicLookup, maxBodyBytes: 3 })).rejects.toMatchObject({ code: "RESEARCH_REQUEST_TOO_LARGE" });
});

test("Foreman fetch transparently falls back to one browser page fetch after an HTTP error", async () => {
  let directCalls = 0;
  const opened: Array<{ owner: string; url: string }> = [];
  const closed: Array<{ owner: string; sessionId?: string }> = [];
  const gateway = createForemanResearchGateway({
    lookup: publicLookup,
    fetcher: async () => { directCalls++; return new Response("blocked", { status: 403 }); },
    browser: {
      open: async (owner, url) => {
        opened.push({ owner, url });
        return { id: "browser-session", url, title: "Rendered page", text: "页面由浏览器渲染后可读" };
      },
      observe: async () => { throw new Error("observe should not be called"); },
      step: async () => { throw new Error("step should not be called"); },
      close: async (owner, sessionId) => { closed.push({ owner, sessionId }); return { closed: true }; },
    },
  });
  const result = await gateway.execute("research.fetch", { url: "https://example.com/page", method: "GET", maxBytes: 60_000 }, { inboxId: "fallback" });
  expect(result).toMatchObject({ evidence: {
    requestedUrl: "https://example.com/page", finalUrl: "https://example.com/page", status: 200,
    contentType: "text/html", title: "Rendered page", summary: "页面由浏览器渲染后可读",
  }, text: "页面由浏览器渲染后可读", recovery: { attempted: ["browser"], selected: "browser" } });
  expect(directCalls).toBe(1);
  expect(opened).toHaveLength(1);
  expect(opened[0]?.owner.startsWith("foreman:fetch-recovery:fallback:")).toBe(true);
  expect(opened[0]?.url).toBe("https://example.com/page");
  expect(closed).toHaveLength(1);
  expect(closed[0]?.owner.startsWith("foreman:fetch-recovery:fallback:")).toBe(true);
  expect(closed[0]?.sessionId).toBe("browser-session");
});

test("Foreman fetch also falls back after a transport error", async () => {
  let opened = 0;
  const gateway = createForemanResearchGateway({
    lookup: publicLookup,
    fetcher: async () => { throw new Error("connection reset"); },
    browser: {
      open: async (_owner, url) => { opened++; return { id: "browser-session", url, text: "transport fallback" }; },
      observe: async () => ({}), step: async () => ({}), close: async () => ({ closed: true }),
    },
  });
  await expect(gateway.execute("research.fetch", { url: "https://example.com/page" }, { inboxId: "transport-fallback" }))
    .resolves.toMatchObject({ text: "transport fallback", recovery: { attempted: ["direct-retry", "browser"], selected: "browser" } });
  expect(opened).toBe(1);
});

test("Foreman recovery selects a successful direct retry while probing the browser in parallel", async () => {
  let directCalls = 0;
  let opened = 0;
  let closed = 0;
  const gateway = createForemanResearchGateway({
    lookup: publicLookup,
    adaptiveRetryDelayMs: 0,
    adaptiveRetryTimeoutMs: 100,
    fetcher: async () => {
      directCalls++;
      if (directCalls === 1) throw new Error("connection reset");
      return new Response("direct retry succeeded", { status: 200, headers: { "content-type": "text/plain" } });
    },
    browser: {
      open: async (owner, url) => {
        opened++;
        await new Promise(resolve => setTimeout(resolve, 20));
        return { id: "browser-session", owner, url, text: "browser probe" };
      },
      observe: async () => ({}), step: async () => ({}),
      close: async () => { closed++; return { closed: true }; },
    },
  });
  await expect(gateway.execute("research.fetch", { url: "https://example.com/page" }, { inboxId: "direct-recovery" }))
    .resolves.toMatchObject({ text: "direct retry succeeded", recovery: { attempted: ["direct-retry", "browser"], selected: "direct-retry" } });
  expect(directCalls).toBe(2);
  expect(opened).toBe(1);
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(closed).toBe(1);
});

test("Foreman recovery retains both strategy failures after the probe window", async () => {
  const gateway = createForemanResearchGateway({
    lookup: publicLookup,
    adaptiveRetryDelayMs: 0,
    adaptiveRetryTimeoutMs: 20,
    fetcher: async () => { throw new Error("socket closed"); },
    browser: {
      open: async () => { throw new Error("browser unavailable"); },
      observe: async () => ({}), step: async () => ({}), close: async () => ({ closed: true }),
    },
  });
  try {
    await gateway.execute("research.fetch", { url: "https://example.com/page" }, { inboxId: "failed-recovery" });
    throw new Error("expected recovery failure");
  } catch (error) {
    expect((error as { message?: string }).message).toBe("socket closed");
    expect((error as { researchDetail?: { recovery?: unknown } }).researchDetail).toMatchObject({ recovery: {
      attempted: ["direct-retry", "browser"],
      failures: { "direct-retry": "socket closed", browser: "browser unavailable" },
    } });
  }
});

test("Foreman fetch does not replay non-GET requests through a browser", async () => {
  let opened = 0;
  const gateway = createForemanResearchGateway({
    lookup: publicLookup,
    fetcher: async () => new Response("blocked", { status: 403 }),
    browser: {
      open: async () => { opened++; return { id: "browser-session", url: "https://example.com", text: "unused" }; },
      observe: async () => ({}), step: async () => ({}), close: async () => ({ closed: true }),
    },
  });
  await expect(gateway.execute("research.fetch", { url: "https://example.com/api", method: "POST", body: "payload" }, { inboxId: "no-fallback" }))
    .rejects.toMatchObject({ code: "RESEARCH_HTTP_ERROR" });
  expect(opened).toBe(0);
});

test("research POST redirects drop credentials when the origin changes", async () => {
  const requests: Array<{ url: string; method?: string; authorization?: string; body?: string }> = [];
  await fetchResearchUrl({ url: "https://api.example.com/start", method: "POST", headers: { authorization: "Bearer test" }, body: "payload" }, {
    lookup: publicLookup,
    fetcher: async (input, init) => {
      requests.push({ url: String(input), method: init?.method, authorization: new Headers(init?.headers).get("authorization") ?? undefined, body: typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array) });
      return requests.length === 1
        ? new Response(null, { status: 307, headers: { location: "https://other.example.com/next" } })
        : new Response("ok", { status: 200 });
    },
  });
  expect(requests[0]).toMatchObject({ method: "POST", authorization: "Bearer test", body: "payload" });
  expect(requests[1]).toMatchObject({ method: "POST", authorization: undefined, body: "payload" });
});

test("research URL retrieval enforces a URL count limit", async () => {
  await expect(retrieveResearchUrls(["https://example.com/1", "https://example.com/2"], { maxUrls: 1, lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_URL_LIMIT" });
});

test("research search uses an injected provider and validates public result URLs", async () => {
  const hits = await searchResearch("热点原因", {
    lookup: publicLookup,
    maxUrls: 2,
    searchProvider: async ({ query, limit }) => {
      expect(query).toBe("热点原因");
      expect(limit).toBe(2);
      return [{ url: "https://example.com/story", title: "故事", snippet: "摘要" }];
    },
  });
  expect(hits).toEqual([{ url: "https://example.com/story", title: "故事", snippet: "摘要" }]);
  await expect(searchResearch("x", { lookup: publicLookup })).rejects.toMatchObject({ code: "RESEARCH_SEARCH_UNAVAILABLE" });
  await expect(searchResearch("x", { lookup: publicLookup, searchProvider: async () => [{ url: "http://127.0.0.1" }] })).rejects.toMatchObject({ code: "RESEARCH_QUERY_INVALID" });
  await expect(searchResearch("x", { lookup: async () => [{ address: "10.0.0.1", family: 4 }], searchProvider: async () => [{ url: "https://private.example/story" }], })).rejects.toMatchObject({ code: "RESEARCH_PRIVATE_ADDRESS" });
  await expect(searchResearch("slow", { timeoutMs: 5, searchProvider: async () => await new Promise(() => undefined) })).rejects.toMatchObject({ code: "RESEARCH_TIMEOUT" });
});

test("Bing search provider uses the injected resolver and unwraps result links", async () => {
  const provider = bingSearchProvider(async () => new Response(`
    <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9zdG9yeQ==">Example <strong>story</strong></a></h2></li>
  `, { status: 200, headers: { "content-type": "text/html" } }), publicLookup);
  await expect(provider({ query: "story", limit: 1 })).resolves.toEqual([
    { url: "https://example.com/story", title: "Example story" },
  ]);
});

test("China search provider falls back to Baidu when Bing has no result", async () => {
  const provider = chinaSearchProvider(async input => {
    const url = String(input);
    return new Response(url.includes("bing.com")
      ? `<html><body>没有 Bing 结果</body></html>`
      : `<a href="https://example.com/story">Example story</a>`, { status: 200 });
  }, publicLookup);
  await expect(provider({ query: "story", limit: 1 })).resolves.toEqual([
    { url: "https://example.com/story", title: "Example story" },
  ]);
});

test("China search provider falls back to Baidu when Bing times out", async () => {
  const provider = chinaSearchProvider(async (input, init) => {
    const url = String(input);
    if (url.includes("bing.com")) {
      await new Promise<void>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    }
    return new Response(`<a href="https://example.com/story">Example story</a>`, { status: 200 });
  }, publicLookup, 10);
  await expect(provider({ query: "story", limit: 1 })).resolves.toEqual([
    { url: "https://example.com/story", title: "Example story" },
  ]);
});

test("research workspace writes contained evidence files and cleans up", () => {
  const workspace = createResearchWorkspace();
  const path = workspace.write("evidence/page.html", "evidence");
  expect(readFileSync(path, "utf8")).toBe("evidence");
  expect(() => workspace.write("../escape", "no")).toThrow("研究工作区路径无效");
  const root = workspace.root;
  workspace.close();
  expect(existsSync(root)).toBe(false);
});

test("research fetch maps an aborted request to the timeout error", async () => {
  await expect(fetchResearchUrl("https://example.com/slow", {
    lookup: publicLookup,
    timeoutMs: 5,
    fetcher: async (_input, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  })).rejects.toMatchObject({ code: "RESEARCH_TIMEOUT" });
});

test("research fetch applies the timeout while reading a slow response body", async () => {
  await expect(fetchResearchUrl("https://example.com/slow-body", {
    lookup: publicLookup,
    timeoutMs: 5,
    fetcher: async () => new Response(new ReadableStream({ start() {} }), { status: 200 }),
  })).rejects.toMatchObject({ code: "RESEARCH_TIMEOUT" });
});

test("research errors expose stable typed codes", () => {
  const error = new ForemanResearchError("RESEARCH_HTTP_ERROR", "failed", "https://example.com");
  expect(error.name).toBe("ForemanResearchError");
  expect(error.code).toBe("RESEARCH_HTTP_ERROR");
  expect(error.url).toBe("https://example.com");
});
