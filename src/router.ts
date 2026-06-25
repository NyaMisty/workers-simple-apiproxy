// Request routing + management endpoints.
//
// The management surface (editor + monitor) lives under two configurable paths
// from the `management` section of the YAML config. When UNCONFIGURED both
// default: config at "/", monitor at "/monitor".
//
//   GET  {management.config_path}   -> editor page (current config embedded)
//   POST {management.config_path}   -> save the edited YAML (empty resets)
//   GET  {management.monitor_path}  -> usage-stats dashboard (HTML, auto-refresh)
//   everything else                 -> the proxy
//
// Auth is HTTP Basic Auth (browser-native). Bootstrap: before admin.password is
// set the editor/monitor are open so the first config can be written; afterwards
// every management route requires matching admin.username / admin.password.

import { proxyRequest } from "./proxy";
import { getEditorHtml } from "./editor";
import { getMonitorHtml } from "./monitor";
import {
  parseConfig,
  isEmptyConfig,
  tryLoadConfig,
  DEFAULT_CONFIG_TEMPLATE,
  KV_CONFIG_KEY,
  type LoadedConfig,
} from "./config";
import type { StatsSnapshot } from "./stats-do";
import { checkBasicAuth, basicAuthChallenge } from "./auth";

type AdminKind = "page" | "upload" | "monitor";
interface AdminMatch {
  isAdmin: boolean;
  kind: AdminKind | null;
}

export async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const path = new URL(request.url).pathname;
  const loaded = await tryLoadConfig(env);
  const configPath = loaded.cfg?.management.config_path ?? "/";
  const monitorPath = loaded.cfg?.management.monitor_path ?? "/monitor";

  const m = matchAdmin(configPath, monitorPath, path, request.method);
  if (m.isAdmin) return handleAdmin(request, env, loaded, m);
  return proxyRequest(request, env, ctx, loaded);
}

/** Does `path` match the given base endpoint (with index.html variants)? */
function pathMatches(base: string, path: string): boolean {
  if (base === "/") return path === "/" || path === "/index.html";
  return path === base || path === base + "/" || path === base + "/index.html";
}

function matchAdmin(configPath: string, monitorPath: string, path: string, method: string): AdminMatch {
  if (pathMatches(configPath, path)) {
    if (method === "GET") return { isAdmin: true, kind: "page" };
    if (method === "POST") return { isAdmin: true, kind: "upload" };
    return { isAdmin: false, kind: null };
  }
  if (method === "GET" && pathMatches(monitorPath, path)) {
    return { isAdmin: true, kind: "monitor" };
  }
  return { isAdmin: false, kind: null };
}

async function handleAdmin(
  request: Request,
  env: Env,
  loaded: LoadedConfig,
  m: AdminMatch,
): Promise<Response> {
  const cfg = loaded.cfg;

  // Once a password is set, require HTTP Basic Auth on every management route.
  if (cfg && cfg.admin.password && !checkBasicAuth(request, cfg.admin)) {
    return basicAuthChallenge(cfg.admin.realm);
  }

  if (m.kind === "page") {
    return new Response(getEditorHtml(loaded.raw ?? DEFAULT_CONFIG_TEMPLATE), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (m.kind === "upload") {
    const text = await request.text();
    if (isEmptyConfig(text)) {
      await env.CONFIG.delete(KV_CONFIG_KEY);
      return new Response(JSON.stringify({ status: "ok", reset: true }), {
        headers: { "content-type": "application/json" },
      });
    }
    try {
      parseConfig(text);
    } catch (e) {
      return new Response("Invalid YAML: " + (e as Error).message, { status: 400 });
    }
    await env.CONFIG.put(KV_CONFIG_KEY, text);
    return new Response(JSON.stringify({ status: "ok" }), {
      headers: { "content-type": "application/json" },
    });
  }

  if (m.kind === "monitor") {
    const stub = env.STATS.get(env.STATS.idFromName("global"));
    const resp = await stub.fetch("https://stats/stats");
    const snapshot = (await resp.json()) as StatsSnapshot;
    return new Response(getMonitorHtml(snapshot.date, snapshot.stats), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  return new Response("not found", { status: 404 });
}
