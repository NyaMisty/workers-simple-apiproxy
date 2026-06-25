import { describe, it, expect, afterEach } from "vitest";
import {
  env,
  runInDurableObject,
  createScheduledController,
  createExecutionContext,
  waitOnExecutionContext,
  reset,
} from "cloudflare:test";
import worker from "../src/index";

const stub = () => env.STATS.get(env.STATS.idFromName("global"));
const EMPTY = { total: 0, ok: 0, err4xx: 0, err5xx: 0, other: 0, bytesIn: 0, bytesOut: 0 };

afterEach(async () => {
  await reset();
});

describe("scheduled (cron) cleanup", () => {
  it("purges stats buckets older than 1 day via the hourly cron", async () => {
    const today = new Date().toISOString().slice(0, 10);
    await runInDurableObject(stub(), async (_inst, state) => {
      await state.storage.put("d:" + today, { acct1: { ...EMPTY, total: 5 } });
      await state.storage.put("d:2000-01-01", { acct1: { ...EMPTY, total: 99 } });
    });

    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController(), env, ctx);
    await waitOnExecutionContext(ctx);

    const keys = await runInDurableObject(stub(), async (_inst, state) =>
      Array.from((await state.storage.list({ prefix: "d:" })).keys()),
    );
    expect(keys).toEqual(["d:" + today]);
  });
});
