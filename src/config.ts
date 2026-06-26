// Configuration model.
//
// The whole proxy is driven by a single YAML document stored in KV under
// `config`. This module parses + validates it into a typed ProxyConfig and
// applies defaults. The same parse runs on save, so invalid YAML is rejected
// before it ever reaches KV.

import { load } from "js-yaml";

export interface ApiKey {
  name: string;
  key: string;
  weight: number;
  /** Optional mapping of extra fields, referenceable in templates as {{extra.<path>}}. */
  extra?: Record<string, unknown>;
}

/** How clients authenticate to the proxy. */
export type AuthType = "none" | "header" | "password" | "query";

export interface AuthConfig {
  /** none = open proxy; header = token in a header; password = HTTP Basic Auth; query = token in a URL param. */
  type: AuthType;
  // type: header
  header: string;
  scheme: string;
  keys: string[]; // used by type: header AND type: query
  // type: password
  username: string;
  password: string;
  // type: query
  param: string;
}

export interface UpstreamConfig {
  base_url: string;
  retry: number;
}

export interface AdminConfig {
  username: string;
  password?: string;
  realm: string;
}

export interface ManagementConfig {
  /** Path of the config editor endpoint (GET page / POST save). "/" by default. */
  config_path: string;
  /** Path of the monitor (usage-stats) page. "/monitor" by default. */
  monitor_path: string;
}

export interface HeaderRule {
  set?: Record<string, string>;
  remove?: string[];
}

export interface QueryRule {
  set?: Record<string, string>;
  remove?: string[];
}

export interface BodyJsonRule {
  path: string;
  value: string;
}

export interface BodyRule {
  json?: BodyJsonRule[];
}

export interface ProxyConfig {
  management: ManagementConfig;
  admin: AdminConfig;
  auth: AuthConfig;
  upstream: UpstreamConfig;
  api_keys: ApiKey[];
  headers: HeaderRule;
  query: QueryRule;
  body: BodyRule;
}

export class ConfigError extends Error {}

/** KV key that holds the YAML config document. */
export const KV_CONFIG_KEY = "config";

/** Parse + validate a YAML document into a ProxyConfig. Throws ConfigError. */
export function parseConfig(text: string): ProxyConfig {
  let doc: unknown;
  try {
    doc = load(text);
  } catch (e) {
    throw new ConfigError("YAML parse error: " + (e as Error).message);
  }
  if (doc == null) throw new ConfigError("config is empty");
  return normalize(doc);
}

export interface LoadedConfig {
  cfg?: ProxyConfig;
  hasConfig: boolean;
  error?: string;
  /** The raw YAML text (for the editor to embed), when a config is present. */
  raw?: string;
}

/**
 * Best-effort load: returns the parsed config (and raw text) if present + valid,
 * or metadata about why not. Never throws — used by routing to resolve the
 * editor path and by the proxy without a second KV read.
 */
export async function tryLoadConfig(env: Env): Promise<LoadedConfig> {
  const text = await env.CONFIG.get(KV_CONFIG_KEY);
  if (text == null) return { hasConfig: false };
  try {
    return { cfg: parseConfig(text), hasConfig: true, raw: text };
  } catch (e) {
    return { hasConfig: true, error: (e as Error).message, raw: text };
  }
}

/** Read + parse the config from KV. Throws ConfigError if missing/invalid. */
export async function loadConfig(env: Env): Promise<ProxyConfig> {
  const text = await env.CONFIG.get(KV_CONFIG_KEY);
  if (text == null) {
    throw new ConfigError("no configuration saved yet — open the editor to configure it");
  }
  return parseConfig(text);
}

/** True if `text` is an "empty" config (blank, comment-only, or an empty map) —
 *  saving such a value resets to the unconfigured (default) state. */
export function isEmptyConfig(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  try {
    const doc = load(trimmed);
    if (doc == null) return true;
    if (typeof doc === "object" && !Array.isArray(doc) && Object.keys(doc as object).length === 0) {
      return true;
    }
    return false;
  } catch (e) {
    // js-yaml throws on comment-only / separator-only documents (the document
    // node is empty) — treat those as empty so they reset to the default.
    const msg = (e as Error).message.toLowerCase();
    if (msg.includes("empty") || msg.includes("end of the stream")) return true;
    return false; // a real parse error — not empty; parseConfig will report it
  }
}

function requireString(v: unknown, field: string): string {
  if (typeof v !== "string" || v.length === 0) {
    throw new ConfigError(`${field} must be a non-empty string`);
  }
  return v;
}

function toRetry(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function normalizePath(v: unknown, def = "/"): string {
  if (v == null) return def;
  let p = String(v).trim();
  if (p.length === 0) return def;
  if (!p.startsWith("/")) p = "/" + p;
  p = p.replace(/\/+$/, ""); // strip trailing slashes
  return p.length === 0 ? "/" : p;
}

function normalize(doc: unknown): ProxyConfig {
  if (!doc || typeof doc !== "object") {
    throw new ConfigError("config must be a YAML mapping at the top level");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const root = doc as Record<string, any>;
  const managementRaw = root.management ?? {};
  const authRaw = root.auth ?? {};
  const adminRaw = root.admin ?? {};
  const upstreamRaw = root.upstream ?? {};
  const headersRaw = root.headers ?? {};
  const queryRaw = root.query ?? {};
  const bodyRaw = root.body ?? {};

  // --- api key pool ---
  if (!Array.isArray(root.api_keys) || root.api_keys.length === 0) {
    throw new ConfigError("api_keys must contain at least one entry");
  }
  const api_keys: ApiKey[] = root.api_keys.map((entry: unknown, i: number) => {
    if (!entry || typeof entry !== "object") {
      throw new ConfigError(`api_keys[${i}] must be a mapping`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const e = entry as Record<string, any>;
    const key = requireString(e.key, `api_keys[${i}].key`);
    const name = e.name != null ? String(e.name) : `key-${i + 1}`;
    const weightRaw = e.weight != null ? Number(e.weight) : 1;
    const weight = Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : 1;
    let extra: Record<string, unknown> | undefined;
    if (e.extra != null) {
      if (typeof e.extra !== "object" || Array.isArray(e.extra)) {
        throw new ConfigError(`api_keys[${i}].extra must be a mapping`);
      }
      extra = e.extra as Record<string, unknown>;
    }
    return { key, name, weight, extra };
  });

  // --- client auth (OMITTABLE: no `auth` section = open proxy) ---
  const authPresent = Object.keys(authRaw).length > 0;
  const authTypeRaw = (authPresent ? String(authRaw.type ?? "header") : "none").toLowerCase();
  const type: AuthType = ["none", "header", "password", "query"].includes(authTypeRaw)
    ? (authTypeRaw as AuthType)
    : "header";
  const keys: string[] = Array.isArray(authRaw.keys)
    ? authRaw.keys.map(String).filter((s: string) => s.length > 0)
    : [];
  const cParam = authRaw.param != null ? String(authRaw.param) : "token";
  if (type === "header" && keys.length === 0) {
    throw new ConfigError("auth.keys must contain at least one token when auth.type is 'header'");
  }
  if (type === "query" && (cParam.length === 0 || keys.length === 0)) {
    throw new ConfigError(
      "auth.param and auth.keys are required when auth.type is 'query'",
    );
  }
  const cUsername = authRaw.username != null ? String(authRaw.username) : "";
  const cPassword = authRaw.password != null ? String(authRaw.password) : "";
  if (type === "password" && (cUsername.length === 0 || cPassword.length === 0)) {
    throw new ConfigError(
      "auth.username and auth.password are required when auth.type is 'password'",
    );
  }

  // --- upstream ---
  const base_url = requireString(upstreamRaw.base_url, "upstream.base_url").replace(/\/+$/, "");
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(base_url);
  } catch {
    throw new ConfigError("upstream.base_url must be a valid http(s) URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new ConfigError("upstream.base_url must use http or https");
  }

  // --- header rules ---
  const headerSet =
    headersRaw.set && typeof headersRaw.set === "object" ? stringifyMap(headersRaw.set) : undefined;
  const headerRemove = Array.isArray(headersRaw.remove) ? headersRaw.remove.map(String) : undefined;

  // --- query-param rules ---
  const querySet =
    queryRaw.set && typeof queryRaw.set === "object" ? stringifyMap(queryRaw.set) : undefined;
  const queryRemove = Array.isArray(queryRaw.remove) ? queryRaw.remove.map(String) : undefined;

  // --- body rules ---
  let bodyJson: BodyJsonRule[] | undefined;
  if (Array.isArray(bodyRaw.json)) {
    bodyJson = bodyRaw.json.map((rule: unknown, i: number) => {
      if (!rule || typeof rule !== "object") {
        throw new ConfigError(`body.json[${i}] must be a mapping with 'path' and 'value'`);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = rule as Record<string, any>;
      return {
        path: requireString(r.path, `body.json[${i}].path`),
        value: r.value != null ? String(r.value) : "",
      };
    });
  }

  return {
    management: {
      config_path: normalizePath(managementRaw.config_path, "/"),
      monitor_path: normalizePath(managementRaw.monitor_path, "/monitor"),
    },
    admin: {
      username: adminRaw.username != null ? String(adminRaw.username) : "admin",
      password: adminRaw.password != null ? String(adminRaw.password) : undefined,
      realm: adminRaw.realm != null ? String(adminRaw.realm) : "simple-apiproxy Editor",
    },
    auth: {
      type,
      header: authRaw.header != null ? String(authRaw.header) : "authorization",
      scheme: authRaw.scheme != null ? String(authRaw.scheme) : "bearer",
      keys,
      username: cUsername,
      password: cPassword,
      param: cParam,
    },
    upstream: { base_url, retry: toRetry(upstreamRaw.retry) },
    api_keys,
    headers: { set: headerSet, remove: headerRemove },
    query: { set: querySet, remove: queryRemove },
    body: { json: bodyJson },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function stringifyMap(obj: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = v == null ? "" : String(v);
  return out;
}

/** Default YAML shown in the editor on first open / bootstrap. Every config
 *  line carries an inline comment. All sections except `api_keys` are OPTIONAL:
 *  omit `auth` for an open proxy, omit `admin` for an open editor, etc.
 *  Saving an EMPTY config resets back to unconfigured. */
export const DEFAULT_CONFIG_TEMPLATE = `# simple-apiproxy configuration — edit, then Ctrl-S to save. Docs: see README.md
# Every section below is OPTIONAL except api_keys. Omit what you don't need.
# Saving an EMPTY config resets back to unconfigured.

management:                       # management endpoints (both optional)
  config_path: "/"                # the config editor endpoint (GET = page / POST = save); "/" = worker root
  monitor_path: "/monitor"        # the usage-stats page endpoint

admin:                             # editor access (HTTP Basic Auth); omit the whole section = open editor
  username: "admin"                #   Basic Auth username
  password: "change-me"            #   Basic Auth password (omit to disable editor auth)
  realm: "simple-apiproxy Editor"  #   text shown in the browser's auth prompt (omittable)

# How clients authenticate to the proxy. Pick ONE 'type' and fill its fields.
# Omitting the whole 'auth' section = open proxy (same as 'type: none').
# The other types are shown commented below; swap the active block to switch.
#
# auth:                             # open proxy — no check
#   type: "none"
#
# auth:                             # token in a custom header
#   type: "header"
#   header: "authorization"         #   header carrying the token
#   scheme: "bearer"                #   "bearer" strips a "Bearer " prefix; "" = raw value
#   keys:                           #   accepted tokens (clients may send any)
#     - "client-pre-key-1"
#
# auth:                             # HTTP Basic Auth (browser/curl -u)
#   type: "password"
#   username: "client-user"
#   password: "client-pass"
#
# auth:                             # token in a URL query param
#   type: "query"
#   param: "token"                  #   query-param name (default "token")
#   keys:                           #   accepted tokens
#     - "client-pre-key-1"
#
# Active auth (default = header):
auth:                               # how clients authenticate to the proxy
  type: "header"                    # none | header | password | query
  header: "authorization"           # header carrying the token
  scheme: "bearer"                  # "bearer" strips a "Bearer " prefix; "" = raw value
  keys:                             # accepted tokens (clients may send any)
    - "client-pre-key-1"            # one accepted token clients may send

upstream:                          # the real API to forward requests to
  base_url: "https://httpbun.com"  #   origin (+ optional path prefix); incoming path + query are appended
  retry: 0                         #   extra attempts on 429/5xx/connection error, re-picking a key (default 0)

api_keys:                          # the rotating API-key pool (REQUIRED — at least one entry)
  - name: "acct-1"                 #   label shown in stats (omittable; defaults to key-1, key-2, ...)
    key: "sk-real-api-key-aaaa"    #   a real upstream API key
    weight: 1                      #   relative odds of being picked (omittable; default 1)
    extra:                         #   optional mapping (omittable); fields are usable as {{extra.<field>}}
      org_id: "org-111"            #     e.g. referenced in templates as {{extra.org_id}}
  - name: "acct-2"                 #   its label
    key: "sk-real-api-key-bbbb"    #   a second key so requests rotate across the pool
    weight: 1                      #   its weight
    extra:                         #   extra fields are per-key
      org_id: "org-222"            #     this key's org_id

headers:                           # rewrite headers on the upstream request (omittable)
  set:                             #   add / overwrite these headers before forwarding
    authorization: "Bearer {{api_key}}"  # templates: {{api_key}} {{api_key_name}} {{pre_key}} {{request_id}} {{timestamp}} {{extra.<field>}}
  remove:                          #   strip these headers before forwarding (omittable)
    - "x-debug"                    #     a header to drop

query:                             # rewrite query params on the upstream URL (omittable)
  set:                             #   add / overwrite these params before forwarding (templates supported)
    source: "simple-apiproxy"      #     e.g. a static or {{extra.<field>}} / {{api_key}} value
  remove:                          #   strip these params before forwarding (omittable)
    - "debug"                      #     e.g. drop a client-only param

body:                              # rewrite JSON body fields (omittable; application/json requests only)
  json:                            #   list of { path, value } rules
    - path: "user"                 #     dot-path to set (supports a.b[0].c)
      value: "{{api_key_name}}"    #     value to set (templates supported)
`;
