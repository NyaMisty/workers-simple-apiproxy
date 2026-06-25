// Template substitution for header/body values.
// Replaces {{name}} tokens with runtime values from the context.
// Unknown tokens are left untouched so misconfiguration is visible.

export interface TemplateContext {
  /** The real upstream API key chosen from the pool for this request. */
  api_key?: string;
  /** The `name` of the chosen pool key (for tagging/stats attribution). */
  api_key_name?: string;
  /** The client-presented pre-key (rarely needed upstream, but available). */
  pre_key?: string;
  /** Per-request UUID, handy for traceability. */
  request_id?: string;
  /** Unix epoch milliseconds at request start. */
  timestamp?: number;
  /** The chosen key's optional `extra` mapping — fields are referenceable as
   *  {{extra.<path>}} (dot-path into the mapping). */
  extra?: Record<string, unknown>;
}

/** Matches {{ name }} or {{ extra.dot.path }} (word chars + dots). */
const TOKEN = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

export function applyTemplate(input: string, ctx: TemplateContext): string {
  return input.replace(TOKEN, (match, name: string) => {
    const resolved = resolveVar(name, ctx);
    return resolved === undefined ? match : resolved;
  });
}

function resolveVar(name: string, ctx: TemplateContext): string | undefined {
  if (name.startsWith("extra.")) {
    return resolveExtraPath(name.slice("extra.".length), ctx.extra);
  }
  switch (name) {
    case "api_key":
      return ctx.api_key;
    case "api_key_name":
      return ctx.api_key_name;
    case "pre_key":
      return ctx.pre_key;
    case "request_id":
      return ctx.request_id;
    case "timestamp":
      return ctx.timestamp !== undefined ? String(ctx.timestamp) : undefined;
    default:
      return undefined;
  }
}

/** Resolve a dot-path (e.g. "org_id" or "a.b") within the extra mapping,
 *  stringifying the leaf scalar. Unknown / non-scalar leaves -> undefined. */
function resolveExtraPath(path: string, extra: unknown): string | undefined {
  if (extra == null || typeof extra !== "object") return undefined;
  let cur: unknown = extra;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur == null || typeof cur === "object") return undefined;
  return String(cur);
}
