import { describe, it, expect } from "vitest";
import { parseConfig, isEmptyConfig, ConfigError, DEFAULT_CONFIG_TEMPLATE } from "../src/config";

const VALID = `
management:
  config_path: "/config"
  monitor_path: "/monitor"
admin:
  username: "admin"
  password: "p"
auth:
  header: "authorization"
  scheme: "bearer"
  keys:
    - "pk1"
upstream:
  base_url: "https://api.example.com"
  retry: 2
api_keys:
  - name: "a"
    key: "k1"
    weight: 1
  - name: "b"
    key: "k2"
    weight: 2
headers:
  set:
    authorization: "Bearer {{api_key}}"
  remove:
    - "x-drop"
body:
  json:
    - path: "user"
      value: "{{api_key_name}}"
`;

describe("parseConfig", () => {
  it("parses a valid block-style config", () => {
    const cfg = parseConfig(VALID);
    expect(cfg.management.config_path).toBe("/config");
    expect(cfg.management.monitor_path).toBe("/monitor");
    expect(cfg.auth.type).toBe("header");
    expect(cfg.auth.keys).toEqual(["pk1"]);
    expect(cfg.api_keys).toHaveLength(2);
    expect(cfg.api_keys[1].weight).toBe(2);
    expect(cfg.upstream.retry).toBe(2);
    expect(cfg.upstream.base_url).toBe("https://api.example.com");
    expect(cfg.body.json?.[0].path).toBe("user");
  });

  it("applies defaults for editor path, header, scheme, name, weight, admin", () => {
    const cfg = parseConfig(`
auth:
  keys:
    - "x"
upstream:
  base_url: "https://u.com/"
api_keys:
  - key: "k"
`);
    expect(cfg.management.config_path).toBe("/"); // default
    expect(cfg.management.monitor_path).toBe("/monitor"); // default
    expect(cfg.auth.header).toBe("authorization");
    expect(cfg.auth.scheme).toBe("bearer");
    expect(cfg.admin.username).toBe("admin");
    expect(cfg.admin.realm).toBe("simple-apiproxy Editor");
    expect(cfg.api_keys[0].name).toBe("key-1");
    expect(cfg.api_keys[0].weight).toBe(1);
    expect(cfg.upstream.base_url).toBe("https://u.com"); // trailing slash stripped
  });

  it("normalizes management paths (adds leading slash, strips trailing)", () => {
    const cfg = parseConfig(`
management:
  config_path: "panel/"
  monitor_path: "stats/"
auth:
  keys:
    - "x"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.management.config_path).toBe("/panel");
    expect(cfg.management.monitor_path).toBe("/stats");
  });

  it("rejects a missing api_keys pool", () => {
    expect(() => parseConfig(`auth:\n  keys:\n    - "x"\nupstream:\n  base_url: "https://u.com"`)).toThrow(
      ConfigError,
    );
  });

  it("omitting the auth section entirely -> open proxy (type none)", () => {
    const cfg = parseConfig(`upstream:\n  base_url: "https://u.com"\napi_keys:\n  - key: "k"`);
    expect(cfg.auth.type).toBe("none");
    expect(cfg.auth.keys).toEqual([]);
  });

  it("rejects an invalid base_url", () => {
    expect(() =>
      parseConfig(
        `auth:\n  keys:\n    - "x"\nupstream:\n  base_url: "not a url"\napi_keys:\n  - key: "k"`,
      ),
    ).toThrow(ConfigError);
  });

  it("parses an optional extra mapping on api keys", () => {
    const cfg = parseConfig(`
auth:
  keys:
    - "x"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
    extra:
      org_id: "org-1"
      tier: 2
`);
    expect(cfg.api_keys[0].extra).toEqual({ org_id: "org-1", tier: 2 });
  });

  it("rejects a non-mapping extra", () => {
    expect(() =>
      parseConfig(`
auth:
  keys:
    - "x"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
    extra: "not a mapping"
`),
    ).toThrow(ConfigError);
  });

  it("parses query set/remove rules", () => {
    const cfg = parseConfig(`
auth:
  keys:
    - "x"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
query:
  set:
    ref: "r"
  remove:
    - "debug"
`);
    expect(cfg.query.set).toEqual({ ref: "r" });
    expect(cfg.query.remove).toEqual(["debug"]);
  });

  it("the shipped default template parses", () => {
    expect(() => parseConfig(DEFAULT_CONFIG_TEMPLATE)).not.toThrow();
  });
});

describe("auth.type", () => {
  it("auth present without type -> 'header' (backward compatible)", () => {
    expect(parseConfig(VALID).auth.type).toBe("header");
  });

  it("auth section entirely absent -> 'none' (open proxy)", () => {
    const cfg = parseConfig(`
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.auth.type).toBe("none");
    expect(cfg.auth.keys).toEqual([]);
  });

  it("an unknown type falls back to 'header'", () => {
    const cfg = parseConfig(`
auth:
  type: "weird"
  keys:
    - "x"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.auth.type).toBe("header");
  });

  it("'none' needs no keys / username / password (open proxy)", () => {
    const cfg = parseConfig(`
auth:
  type: "none"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.auth.type).toBe("none");
    expect(cfg.auth.keys).toEqual([]);
  });

  it("'header' requires at least one key", () => {
    expect(() =>
      parseConfig(`
auth:
  type: "header"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`),
    ).toThrow(ConfigError);
  });

  it("'password' requires username + password", () => {
    expect(() =>
      parseConfig(`
auth:
  type: "password"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`),
    ).toThrow(ConfigError);
    const cfg = parseConfig(`
auth:
  type: "password"
  username: "u"
  password: "p"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.auth.type).toBe("password");
    expect(cfg.auth.username).toBe("u");
    expect(cfg.auth.password).toBe("p");
  });

  it("'query' requires param + keys, and defaults param to 'token'", () => {
    expect(() =>
      parseConfig(`
auth:
  type: "query"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`),
    ).toThrow(ConfigError);
    const cfg = parseConfig(`
auth:
  type: "query"
  param: "tok"
  keys:
    - "t1"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg.auth.type).toBe("query");
    expect(cfg.auth.param).toBe("tok");
    expect(cfg.auth.keys).toEqual(["t1"]);
    // default param name when omitted (with keys)
    const cfg2 = parseConfig(`
auth:
  type: "query"
  keys:
    - "t1"
upstream:
  base_url: "https://u.com"
api_keys:
  - key: "k"
`);
    expect(cfg2.auth.param).toBe("token");
  });
});

describe("isEmptyConfig", () => {
  it("treats blank / whitespace as empty", () => {
    expect(isEmptyConfig("")).toBe(true);
    expect(isEmptyConfig("   \n\t  ")).toBe(true);
  });

  it("treats comment-only or null documents as empty", () => {
    expect(isEmptyConfig("# just a comment")).toBe(true);
  });

  it("treats an empty mapping as empty", () => {
    expect(isEmptyConfig("{}")).toBe(true);
  });

  it("does NOT treat real config as empty", () => {
    expect(isEmptyConfig(VALID)).toBe(false);
  });

  it("does not treat invalid YAML as empty (let parseConfig report it)", () => {
    expect(isEmptyConfig("auth: { keys: [] }\nupstream: { base_url: \"https://u\" }\napi_keys: []")).toBe(false);
  });
});
