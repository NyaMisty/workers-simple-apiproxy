import { describe, it, expect, afterEach } from "vitest";
import { SELF, env, reset } from "cloudflare:test";

// Block-style YAML. management.config_path moves the editor off "/" once saved;
// admin.password enables HTTP Basic Auth.
const VALID_CFG = `
management:
  config_path: "/config"
  monitor_path: "/monitor"
admin:
  username: "admin"
  password: "testadmin"
auth:
  header: "authorization"
  scheme: "bearer"
  keys:
    - "pk-client"
upstream:
  base_url: "http://127.0.0.1:1"
  retry: 0
api_keys:
  - name: "acct1"
    key: "sk-real"
    weight: 1
headers:
  set:
    authorization: "Bearer {{api_key}}"
`;

const BASIC = "Basic " + btoa("admin:testadmin");

afterEach(async () => {
  await reset();
});

describe("single-endpoint editor (GET = page, POST = save)", () => {
  it("serves the Ace editor at / when unconfigured (config embedded)", async () => {
    const r = await SELF.fetch("http://x/");
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).toContain("ace.edit");
    expect(body).toContain("editor.setValue"); // embedded config init
  });

  it("POST / (bootstrap) saves the config", async () => {
    const r = await SELF.fetch("http://x/", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: VALID_CFG,
    });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain('"ok"');
  });

  it("POST rejects invalid YAML", async () => {
    const r = await SELF.fetch("http://x/", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "auth:\n  keys: []",
    });
    expect(r.status).toBe(400);
  });

  it("saving moves the editor off / and enforces Basic Auth on the endpoint", async () => {
    await SELF.fetch("http://x/", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: VALID_CFG,
    });
    // "/" is now the proxy -> 401 (no pre-key)
    expect((await SELF.fetch("http://x/")).status).toBe(401);
    // editor endpoint /config requires Basic Auth
    const noAuth = await SELF.fetch("http://x/config");
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("www-authenticate")).toContain("Basic");
    // GET /config with auth -> editor page with embedded config
    const page = await SELF.fetch("http://x/config", { headers: { authorization: BASIC } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("pk-client");
    // POST /config with auth -> save (same endpoint)
    const save = await SELF.fetch("http://x/config", {
      method: "POST",
      headers: { "content-type": "text/plain", authorization: BASIC },
      body: VALID_CFG,
    });
    expect(save.status).toBe(200);
  });

  it("POSTing an empty body resets to the default (/) state", async () => {
    await env.CONFIG.put("config", VALID_CFG);
    const r = await SELF.fetch("http://x/config", {
      method: "POST",
      headers: { "content-type": "text/plain", authorization: BASIC },
      body: "   ",
    });
    expect(r.status).toBe(200);
    // now unconfigured -> / is the editor again
    expect((await SELF.fetch("http://x/")).status).toBe(200);
  });

  it("monitor page GET /monitor is Basic-Auth protected HTML", async () => {
    await env.CONFIG.put("config", VALID_CFG);
    expect((await SELF.fetch("http://x/monitor")).status).toBe(401);
    const r = await SELF.fetch("http://x/monitor", { headers: { authorization: BASIC } });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("usage (today)");
  });

  it("proxy: returns 401 without a valid pre-key", async () => {
    await env.CONFIG.put("config", VALID_CFG);
    expect((await SELF.fetch("http://x/v1/chat")).status).toBe(401);
  });
});
