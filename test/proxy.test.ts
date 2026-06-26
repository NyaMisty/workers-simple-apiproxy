import { describe, it, expect } from "vitest";
import { buildUpstreamRequest } from "../src/proxy";
import type { ProxyConfig } from "../src/config";
import type { TemplateContext } from "../src/template";

const cfg: ProxyConfig = {
  management: { config_path: "/config", monitor_path: "/monitor" },
  admin: { username: "admin", realm: "r" },
  auth: { type: "header", header: "authorization", scheme: "bearer", keys: ["pk"], username: "", password: "", param: "token" },
  upstream: { base_url: "https://up.example.com", retry: 0 },
  api_keys: [{ name: "acct1", key: "sk-real", weight: 1, extra: { org: "org-1", tier: 2 } }],
  headers: {
    set: { authorization: "Bearer {{api_key}}", "x-via": "proxy", "x-org": "{{extra.org}}" },
    remove: ["x-drop"],
  },
  query: {
    set: { ref: "{{api_key_name}}", mode: "proxy" },
    remove: ["debug"],
  },
  body: {
    json: [
      { path: "user", value: "{{api_key_name}}" },
      { path: "nested.flag", value: "on" },
      { path: "org", value: "{{extra.org}}" },
    ],
  },
};
const tctx: TemplateContext = { api_key: "sk-real", api_key_name: "acct1", extra: { org: "org-1", tier: 2 } };

describe("buildUpstreamRequest", () => {
  it("builds the target URL from base + path + query", () => {
    const inReq = new Request("https://worker/v1/chat?x=1", { headers: { "x-drop": "y" } });
    const out = buildUpstreamRequest(inReq, cfg, tctx, null, false);
    // incoming ?x=1 forwarded, then query.set (ref/mode templated) appended
    expect(out.url).toBe("https://up.example.com/v1/chat?x=1&ref=acct1&mode=proxy");
    expect(out.method).toBe("GET");
  });

  it("forwards query params, applies query.set (templated) and query.remove", () => {
    const inReq = new Request("https://worker/v1/chat?x=1&debug=yes", { headers: {} });
    const out = buildUpstreamRequest(inReq, cfg, tctx, null, false);
    const u = new URL(out.url);
    expect(u.pathname).toBe("/v1/chat");
    expect(u.searchParams.get("x")).toBe("1"); // forwarded
    expect(u.searchParams.get("debug")).toBeNull(); // removed
    expect(u.searchParams.get("ref")).toBe("acct1"); // set, templated
    expect(u.searchParams.get("mode")).toBe("proxy"); // set, static
  });

  it("sets templated headers and removes listed ones (and host)", () => {
    const inReq = new Request("https://worker/x", { headers: { "x-drop": "y", "x-keep": "v" } });
    const out = buildUpstreamRequest(inReq, cfg, tctx, null, false);
    expect(out.headers.get("authorization")).toBe("Bearer sk-real");
    expect(out.headers.get("x-via")).toBe("proxy");
    expect(out.headers.get("x-org")).toBe("org-1");
    expect(out.headers.get("x-drop")).toBeNull();
    expect(out.headers.get("x-keep")).toBe("v");
    expect(out.headers.get("host")).toBeNull();
  });

  it("rewrites JSON body paths with template substitution", async () => {
    const body = JSON.stringify({ model: "gpt", user: "orig", nested: { flag: "off" } });
    const inReq = new Request("https://worker/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const raw = new Uint8Array(await new TextEncoder().encode(body));
    const out = buildUpstreamRequest(inReq, cfg, tctx, raw, true);
    expect(await out.json()).toEqual({ model: "gpt", user: "acct1", nested: { flag: "on" }, org: "org-1" });
    expect(out.headers.get("content-type")).toContain("application/json");
  });

  it("forwards non-JSON bodies unchanged", async () => {
    const inReq = new Request("https://worker/x", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
    });
    const raw = new Uint8Array(await new TextEncoder().encode("hello"));
    const out = buildUpstreamRequest(inReq, cfg, tctx, raw, true);
    expect(await out.text()).toBe("hello");
  });
});
