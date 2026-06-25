// Durable Object that records per-API-key usage statistics with a 1-day
// retention window.
//
// Storage layout: one value per calendar day (UTC), keyed "d:YYYY-MM-DD",
// holding a map of { keyName: KeyStat }.
//
// Cleanup policy (per project rules): NO cleanup happens on the request path.
// Retention is enforced exclusively by the hourly cron trigger, which calls the
// /purge route from the Worker's scheduled() handler.

import { DurableObject } from "cloudflare:workers";

export interface KeyStat {
  total: number;
  ok: number; // 2xx
  err4xx: number;
  err5xx: number;
  other: number; // 3xx / non-classifiable
  bytesIn: number; // incoming request body size (approx, from content-length)
  bytesOut: number; // upstream response size (approx, from content-length)
}

export interface StatsSnapshot {
  date: string;
  stats: Record<string, KeyStat>;
}

type DayBucket = Record<string, KeyStat>;

function todayUTC(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

function emptyStat(): KeyStat {
  return { total: 0, ok: 0, err4xx: 0, err5xx: 0, other: 0, bytesIn: 0, bytesOut: 0 };
}

export class Stats extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "POST" && path === "/increment") return this.increment(await request.json());
    if (request.method === "POST" && path === "/purge") return this.purge();
    if (request.method === "GET" && (path === "/stats" || path === "/")) return this.snapshot();

    return new Response("not found", { status: 404 });
  }

  /** Record one proxied request against the chosen key's daily bucket. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async increment(data: any): Promise<Response> {
    const date = todayUTC();
    const key = "d:" + date;
    const bucket: DayBucket = (await this.ctx.storage.get<DayBucket>(key)) ?? {};

    const name = String(data?.name ?? "unknown");
    const stat = bucket[name] ?? emptyStat();

    stat.total += 1;
    const status = Number(data?.status) || 0;
    if (status >= 200 && status < 300) stat.ok += 1;
    else if (status >= 400 && status < 500) stat.err4xx += 1;
    else if (status >= 500) stat.err5xx += 1;
    else stat.other += 1;
    stat.bytesIn += Number(data?.bytesIn) || 0;
    stat.bytesOut += Number(data?.bytesOut) || 0;

    bucket[name] = stat;
    await this.ctx.storage.put(key, bucket);
    return Response.json({ ok: true });
  }

  /** Return today's per-key snapshot. */
  private async snapshot(): Promise<Response> {
    const date = todayUTC();
    const bucket = (await this.ctx.storage.get<DayBucket>("d:" + date)) ?? {};
    return Response.json({ date, stats: bucket } satisfies StatsSnapshot);
  }

  /** Delete all day buckets older than today (keeps exactly 1 day).
   *  Invoked only by the cron trigger — never on the request path. */
  private async purge(): Promise<Response> {
    const today = todayUTC();
    const entries = await this.ctx.storage.list<DayBucket>({ prefix: "d:" });
    const stale: string[] = [];
    for (const key of entries.keys()) {
      const date = key.slice(2);
      if (date < today) stale.push(key);
    }
    if (stale.length > 0) await this.ctx.storage.delete(stale);
    return Response.json({ purged: stale.length });
  }
}
