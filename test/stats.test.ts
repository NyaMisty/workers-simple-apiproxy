import { describe, it, expect, afterEach } from "vitest";
import { env, runInDurableObject, reset } from "cloudflare:test";

const stub = () => env.STATS.get(env.STATS.idFromName("global"));

async function inc(name: string, status: number) {
  await stub().fetch("https://stats/increment", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, status, bytesIn: 1, bytesOut: 2 }),
  });
}

async function statsJson(): Promise<{ date: string; stats: Record<string, unknown> }> {
  const r = await stub().fetch("https://stats/stats");
  return r.json();
}

async function purge(): Promise<{ purged: number }> {
  const r = await stub().fetch("https://stats/purge", { method: "POST" });
  return r.json();
}

const EMPTY = { total: 0, ok: 0, err4xx: 0, err5xx: 0, other: 0, bytesIn: 0, bytesOut: 0 };

afterEach(async () => {
  await reset();
});

describe("Stats Durable Object", () => {
  it("counts by status class and accumulates bytes", async () => {
    await inc("acct1", 200);
    await inc("acct1", 200);
    await inc("acct1", 429);
    await inc("acct1", 503);
    await inc("acct2", 301);

    const j = await statsJson();
    const stats = j.stats as Record<string, Record<string, number>>;
    expect(stats.acct1).toMatchObject({ total: 4, ok: 2, err4xx: 1, err5xx: 1, bytesIn: 4, bytesOut: 8 });
    expect(stats.acct2).toMatchObject({ total: 1, other: 1 });
  });

  it("purge keeps today and drops older buckets", async () => {
    await inc("acct1", 200); // creates today's bucket
    await runInDurableObject(stub(), async (_inst, state) => {
      await state.storage.put("d:2000-01-01", { acct1: { ...EMPTY, total: 999 } });
    });

    const r = await purge();
    expect(r.purged).toBe(1);

    const today = new Date().toISOString().slice(0, 10);
    const keys = await runInDurableObject(stub(), async (_inst, state) =>
      Array.from((await state.storage.list({ prefix: "d:" })).keys()),
    );
    expect(keys).toEqual(["d:" + today]);
  });
});
