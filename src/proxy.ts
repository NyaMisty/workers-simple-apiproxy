// The proxy core.
//
// Flow: load config (1 KV read) -> verify pre-key -> pick a pool key at random
// -> build the upstream request (header set/remove + JSON body rewrites, with
// {{api_key}} templates) -> forward and stream the response back.
//
// On 429 / 5xx / connection error we retry with a freshly-picked key (up to
// `upstream.retry` extra attempts). Usage stats are recorded after the response
// is decided, via ctx.waitUntil, so they never add latency and cost exactly one
// Durable Object write per request.

import { tryLoadConfig, type ApiKey, type ProxyConfig, type LoadedConfig } from "./config";
import { authenticateClient } from "./auth";
import { pickKey } from "./keypool";
import { applyTemplate, type TemplateContext } from "./template";
import { setByPath } from "./jsonpath";

/** Headers that must not be forwarded to the upstream. */
const STRIP_HEADERS = new Set([
  // hop-by-hop (RFC 7230) + host/content-length (recomputed by the runtime)
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "trailers", "transfer-encoding", "upgrade", "host", "content-length",
  // Cloudflare-injected client metadata (not leaked upstream by default)
  "cf-connecting-ip", "cf-ipcountry", "cf-ray", "cf-visitor", "cf-ew-via",
  "cf-worker", "cf-block-ai-crawlers", "true-client-ip",
]);

const BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function proxyRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  loaded?: LoadedConfig,
): Promise<Response> {
  // Use the config already loaded by the router when available (keeps each
  // proxied call at a single KV read); otherwise load it here.
  let cfg = loaded?.cfg;
  if (!cfg) {
    const l = loaded ?? (await tryLoadConfig(env));
    if (!l.cfg) {
      const msg = l.hasConfig ? l.error : "no configuration saved yet — open the editor to configure it";
      return json({ error: "server misconfigured", message: msg }, 500);
    }
    cfg = l.cfg;
  }

  const authn = authenticateClient(request, cfg.auth);
  if (!authn.valid) {
    return json({ error: "unauthorized" }, 401);
  }
  const preKey = authn.identity;

  // Buffer the request body once so each retry attempt can re-template it with
  // a potentially different key. The response is still streamed back.
  const rawBody = BODY_METHODS.has(request.method.toUpperCase())
    ? new Uint8Array(await request.arrayBuffer())
    : null;
  const hasBody = rawBody !== null && rawBody.byteLength > 0;

  const requestId = crypto.randomUUID();
  const timestamp = Date.now();
  const maxAttempts = Math.max(1, cfg.upstream.retry + 1);

  let response: Response | null = null;
  let chosen: ApiKey | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    chosen = pickKey(cfg.api_keys);
    const tctx: TemplateContext = {
      api_key: chosen.key,
      api_key_name: chosen.name,
      pre_key: preKey ?? "",
      request_id: requestId,
      timestamp,
      extra: chosen.extra,
    };
    const upstreamReq = buildUpstreamRequest(request, cfg, tctx, rawBody, hasBody);

    let resp: Response;
    try {
      resp = await fetch(upstreamReq);
    } catch {
      response = null; // connection / DNS error -> try another key
      continue;
    }

    const retryable = resp.status === 429 || resp.status >= 500;
    if (retryable && attempt + 1 < maxAttempts) {
      await resp.body?.cancel(); // release the subrequest before retrying
      continue;
    }
    response = resp;
    break;
  }

  if (response === null) {
    return json({ error: "bad gateway", message: "upstream unreachable after retries" }, 502);
  }

  // Single DO write for stats, off the response path.
  const bytesIn = parseContentLength(request.headers.get("content-length"));
  const bytesOut = parseContentLength(response.headers.get("content-length"));
  ctx.waitUntil(recordStats(env, chosen?.name ?? "unknown", response.status, bytesIn, bytesOut));

  return response;
}

/** Build the request to send to the upstream, applying header + body rules. */
export function buildUpstreamRequest(
  request: Request,
  cfg: ProxyConfig,
  tctx: TemplateContext,
  rawBody: Uint8Array | null,
  hasBody: boolean,
): Request {
  const inUrl = new URL(request.url);
  // Build the upstream URL: base + incoming path, then forward the incoming
  // query and apply query.remove / query.set (templates) on top of it.
  const upstreamUrl = new URL(cfg.upstream.base_url + inUrl.pathname);
  if (inUrl.search) upstreamUrl.search = inUrl.search;
  for (const param of cfg.query.remove ?? []) upstreamUrl.searchParams.delete(param);
  if (cfg.query.set) {
    for (const [name, value] of Object.entries(cfg.query.set)) {
      upstreamUrl.searchParams.set(name, applyTemplate(value, tctx));
    }
  }
  const target = upstreamUrl.toString();

  const headers = new Headers();
  const remove = new Set((cfg.headers.remove ?? []).map((h) => h.toLowerCase()));
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    if (STRIP_HEADERS.has(lower) || remove.has(lower)) continue;
    headers.set(name, value);
  }
  if (cfg.headers.set) {
    for (const [name, value] of Object.entries(cfg.headers.set)) {
      headers.set(name, applyTemplate(value, tctx));
    }
  }

  // Body: rewrite JSON paths if applicable, otherwise forward the raw bytes.
  let bodyInit: BodyInit | null = null;
  if (hasBody && rawBody !== null) {
    const ct = (request.headers.get("content-type") ?? "").toLowerCase();
    const rules = cfg.body.json;
    if (ct.includes("application/json") && rules && rules.length > 0) {
      const rewritten = rewriteJsonBody(rawBody, rules, tctx);
      if (rewritten !== null) {
        bodyInit = rewritten;
        headers.set("content-type", "application/json; charset=utf-8");
      } else {
        bodyInit = rawBody; // body wasn't a JSON object -> passthrough unchanged
      }
    } else {
      bodyInit = rawBody;
    }
  }

  return new Request(target, {
    method: request.method,
    headers,
    body: bodyInit,
    redirect: "manual", // be a transparent proxy; never silently follow redirects
  });
}

/** Apply body.json rules to a JSON body. Returns the serialized JSON string, or
 *  null if the body is not a JSON object we can walk. */
function rewriteJsonBody(
  raw: Uint8Array,
  rules: NonNullable<ProxyConfig["body"]["json"]>,
  tctx: TemplateContext,
): string | null {
  let obj: unknown;
  try {
    obj = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return null;
  }
  if (obj === null || typeof obj !== "object") return null;

  const root = obj as Record<string | number, unknown>;
  for (const rule of rules) {
    setByPath(root, rule.path, applyTemplate(rule.value, tctx));
  }
  return JSON.stringify(root);
}

async function recordStats(
  env: Env,
  name: string,
  status: number,
  bytesIn: number,
  bytesOut: number,
): Promise<void> {
  const stub = env.STATS.get(env.STATS.idFromName("global"));
  await stub.fetch("https://stats/increment", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, status, bytesIn, bytesOut }),
  });
}

function parseContentLength(value: string | null): number {
  if (!value) return 0;
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
