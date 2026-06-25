// Monitor page — a simple, auto-refreshing usage-stats dashboard.
//
// Served at the configured management.monitor_path (default /monitor), behind
// the same HTTP Basic Auth as the editor. The stats are read from the Stats
// Durable Object and rendered server-side into the page (no client-side fetch);
// a 30s meta refresh re-fetches the page so the numbers stay current.

import type { KeyStat } from "./stats-do";

export function getMonitorHtml(date: string, stats: Record<string, KeyStat>): string {
  const names = Object.keys(stats);
  const grandTotal = names.reduce((sum, n) => sum + stats[n].total, 0);

  const rows = names
    .map((n) => {
      const s = stats[n];
      return (
        `<tr><td>${esc(n)}</td><td>${s.total}</td><td>${s.ok}</td><td>${s.err4xx}</td>` +
        `<td>${s.err5xx}</td><td>${s.other}</td><td>${fmt(s.bytesIn)}</td><td>${fmt(s.bytesOut)}</td></tr>`
      );
    })
    .join("");

  const empty =
    names.length === 0
      ? `<p class="muted" style="text-align:center">No requests recorded today yet.</p>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="30">
<title>simple-apiproxy — monitor</title>
<style>
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:#0d1117; color:#c9d1d9; }
  .wrap { max-width:900px; margin:0 auto; padding:24px 16px; }
  h1 { font-size:18px; font-weight:600; margin:0; }
  .muted { color:#8b949e; font-size:13px; margin-top:6px; }
  table { width:100%; border-collapse:collapse; margin-top:14px; font-size:14px; }
  th, td { text-align:right; padding:8px 10px; border-bottom:1px solid #21262d; }
  th:first-child, td:first-child { text-align:left; }
  th { color:#8b949e; font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  td { font-variant-numeric:tabular-nums; }
</style>
</head>
<body>
<div class="wrap">
  <h1>📊 simple-apiproxy — usage (today)</h1>
  <div class="muted">date: ${esc(date)} · total: ${grandTotal} · auto-refresh 30s</div>
  ${empty}
  <table>
    <thead><tr><th>key</th><th>total</th><th>2xx</th><th>4xx</th><th>5xx</th><th>other</th><th>↑ in</th><th>↓ out</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>
</body>
</html>`;
}

function esc(s: string): string {
  return String(s).replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

function fmt(n: number): string {
  n = Number(n) || 0;
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
