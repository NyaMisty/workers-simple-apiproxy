// Make the `cloudflare:test` virtual module (provided by
// @cloudflare/vitest-pool-workers) visible to the TypeScript compiler so that
// `import { env, SELF } from "cloudflare:test"` type-checks under `tsc`.
/// <reference path="./node_modules/@cloudflare/vitest-pool-workers/types/cloudflare-test.d.ts" />
