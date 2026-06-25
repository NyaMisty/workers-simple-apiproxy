// Worker entry point.
//
// Exports the default handler (fetch = routing/proxy, scheduled = cron cleanup)
// and re-exports the Stats Durable Object class so the runtime can instantiate
// it (class_name "Stats" in wrangler.toml).

import { route } from "./router";

// Durable Object class must be exported from the entry module.
export { Stats } from "./stats-do";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return route(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Cleanup of stats buckets older than 1 day. Runs on the hourly cron
    // trigger — never on the request path (per project rules).
    ctx.waitUntil(
      env.STATS.get(env.STATS.idFromName("global")).fetch("https://stats/purge", { method: "POST" }),
    );
  },
} satisfies ExportedHandler<Env>;
