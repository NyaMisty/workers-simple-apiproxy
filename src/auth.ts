// Client pre-key authentication.
// Clients present a shared pre-key in a configurable header (optionally with a
// scheme like "Bearer "). We compare it against the configured list with a
// timing-safe routine to avoid leaking key length / early-exit timing.

import type { AdminConfig, AuthConfig } from "./config";

/** Extract the presented pre-key using the configured header + scheme. */
export function extractPreKey(request: Request, auth: AuthConfig): string | null {
  const header = (auth.header ?? "authorization").toLowerCase();
  let value = request.headers.get(header);
  if (value === null) return null;

  const scheme = (auth.scheme ?? "bearer").toLowerCase().trim();
  if (scheme) {
    const prefix = scheme + " ";
    if (value.toLowerCase().startsWith(prefix)) {
      value = value.slice(prefix.length);
    }
  }
  value = value.trim();
  return value.length === 0 ? null : value;
}

/** True if the presented key matches any configured pre-key. */
export function isPreKeyValid(presented: string | null, auth: AuthConfig): boolean {
  if (!presented) return false;
  const keys = auth.keys ?? [];
  let valid = false;
  for (const k of keys) {
    // OR into a single decision so every comparison runs (no early exit).
    valid = valid || constantTimeEqual(presented, k);
  }
  return valid;
}

/**
 * Authenticate a client request according to auth.type.
 * Returns validity plus the presented credential (token / username / "") for
 * use in templates ({{pre_key}}).
 *   - none     -> always valid
 *   - header   -> token in a custom header (header + scheme + keys)
 *   - password -> HTTP Basic Auth (username + password)
 */
export function authenticateClient(
  request: Request,
  auth: AuthConfig,
): { valid: boolean; identity: string } {
  if (auth.type === "none") return { valid: true, identity: "" };

  if (auth.type === "password") {
    const header = request.headers.get("authorization");
    if (!header || !header.toLowerCase().startsWith("basic ")) return { valid: false, identity: "" };
    let decoded: string;
    try {
      decoded = atob(header.slice(6).trim());
    } catch {
      return { valid: false, identity: "" };
    }
    const idx = decoded.indexOf(":");
    if (idx < 0) return { valid: false, identity: "" };
    const user = decoded.slice(0, idx);
    const pass = decoded.slice(idx + 1);
    const valid = constantTimeEqual(user, auth.username) && constantTimeEqual(pass, auth.password);
    return { valid, identity: valid ? user : "" };
  }

  if (auth.type === "query") {
    const token = new URL(request.url).searchParams.get(auth.param);
    const valid = isPreKeyValid(token, auth);
    return { valid, identity: valid ? token ?? "" : "" };
  }

  // type: header
  const token = extractPreKey(request, auth);
  const valid = isPreKeyValid(token, auth);
  return { valid, identity: valid ? token ?? "" : "" };
}

/** Constant-time string equality. Runs over max(len) bytes regardless of
 *  where the first difference appears. */
export function constantTimeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** Verify an HTTP Basic `Authorization` header against configured credentials. */
export function checkBasicAuth(request: Request, admin: AdminConfig): boolean {
  const header = request.headers.get("authorization");
  if (!header || !header.toLowerCase().startsWith("basic ")) return false;
  let decoded: string;
  try {
    decoded = atob(header.slice(6).trim());
  } catch {
    return false;
  }
  const idx = decoded.indexOf(":");
  if (idx < 0) return false;
  const user = decoded.slice(0, idx);
  const pass = decoded.slice(idx + 1);
  return constantTimeEqual(user, admin.username) && constantTimeEqual(pass, admin.password ?? "");
}

/** 401 response that triggers the browser's native Basic-Auth prompt. */
export function basicAuthChallenge(realm: string): Response {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": `Basic realm="${realm}", charset="UTF-8"` },
  });
}
