import { defineConfig } from "vitest/config";
import { cloudflarePool, cloudflareTest } from "@cloudflare/vitest-pool-workers";

// `cloudflareTest` is the Vite plugin that resolves the virtual `cloudflare:test`
// module in test files (env, SELF, runInDurableObject, ...). `cloudflarePool` is
// the Vitest pool that runs tests inside the Workers runtime (workerd) via
// Miniflare, wired to the wrangler.toml bindings (CONFIG KV + STATS Durable Object).
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.toml" } })],
  test: {
    pool: cloudflarePool({ wrangler: { configPath: "./wrangler.toml" } }),
  },
});
