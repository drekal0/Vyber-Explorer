import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { cursorLedger } from "./indexer.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

// Amounts are stored as 7-decimal integers. Sums are converted to decimal numbers for charts.
const UNITS = 1e7;
const n = (v) => (v === null || v === undefined ? 0 : Number(v) / UNITS);

const DATASETS = {
  "agent-payments": "SELECT id, tx_hash, ledger, closed_at, protocol, facilitator, submitter, payer, payee, asset, asset_contract, amount_decimal FROM agent_payments ORDER BY ledger, id",
  "channel-events": "SELECT id, kind, channel, tx_hash, ledger, closed_at, from_addr, to_addr, token, amount, effective_at_ledger FROM channel_events ORDER BY ledger, id",
  "corridor-flows": "SELECT id, tx_hash, ledger, closed_at, anchor, country, currency, direction, counterparty, asset, asset_contract, amount_decimal FROM corridor_flows ORDER BY ledger, id",
};

function clampLimit(v, def = 20, max = 200) {
  const x = Number(v ?? def);
  return Number.isFinite(x) ? Math.max(1, Math.min(max, Math.floor(x))) : def;
}

/** Optional ?days=N window, applied to the `day` column. */
function sinceDay(params) {
  const days = Number(params.get("days"));
  if (!Number.isFinite(days) || days <= 0) return "0000-00-00";
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

function toCsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

/** All read-only routes. Every route is free and needs no key. */
export function routes(store, meta) {
  return {
    "/api/health": () => ({
      ok: true,
      mode: meta.mode,
      network: meta.network,
      latestLedger: Number(store.getState("latestLedger") ?? 0) || null,
      eventsLedger: store.getState("eventsCursor") ? cursorLedger(store.getState("eventsCursor")) : null,
      updatedAt: store.getState("updatedAt") ?? null,
    }),

    "/api/registry": () => meta.registry,

    "/api/agents/summary": (p) => {
      const since = sinceDay(p);
      const totals = store.get(`SELECT COUNT(*) AS payments, COUNT(DISTINCT payer) AS payers, COUNT(DISTINCT payee) AS payees,
        COUNT(DISTINCT submitter) AS submitters FROM confirmed_payments WHERE day >= ?`, since);
      const byAsset = store.all(`SELECT asset, COUNT(*) AS payments, SUM(amount) AS volume, AVG(amount) AS avg FROM confirmed_payments
        WHERE day >= ? GROUP BY asset ORDER BY payments DESC`, since).map((r) => ({ asset: r.asset, payments: r.payments, volume: n(r.volume), avgPrice: n(r.avg) }));
      const byProtocol = store.all(`SELECT protocol, COUNT(*) AS payments FROM confirmed_payments WHERE day >= ? GROUP BY protocol ORDER BY payments DESC`, since);
      const byFacilitator = store.all(`SELECT facilitator, submitter, COUNT(*) AS payments
        FROM confirmed_payments WHERE day >= ? GROUP BY facilitator ORDER BY payments DESC LIMIT 10`, since);
      const channels = store.get(`SELECT COUNT(DISTINCT channel) AS channels,
        SUM(CASE WHEN kind = 'open' THEN 1 ELSE 0 END) AS opens, SUM(CASE WHEN kind = 'close' THEN 1 ELSE 0 END) AS closes,
        SUM(CASE WHEN kind = 'open' THEN amount ELSE 0 END) AS deposited, SUM(CASE WHEN kind = 'withdraw' THEN amount ELSE 0 END) AS withdrawn
        FROM channel_events WHERE day >= ?`, since);
      const unattributed = store.get(`SELECT COUNT(*) AS transfers, COUNT(DISTINCT submitter) AS submitters, COUNT(DISTINCT payer) AS payers
        FROM agent_payments WHERE protocol = 'sponsored-unattributed' AND day >= ?`, since);
      return {
        ...totals,
        unattributed,
        byAsset,
        byProtocol,
        byFacilitator,
        channels: { channels: channels.channels, opens: channels.opens ?? 0, closes: channels.closes ?? 0, deposited: n(channels.deposited), withdrawn: n(channels.withdrawn) },
      };
    },

    "/api/agents/daily": (p) => store.all(`SELECT day, asset, COUNT(*) AS payments, SUM(amount) AS volume FROM confirmed_payments
      WHERE day >= ? GROUP BY day, asset ORDER BY day`, sinceDay(p)).map((r) => ({ day: r.day, asset: r.asset, payments: r.payments, volume: n(r.volume) })),

    "/api/agents/top-payees": (p) => store.all(`SELECT payee, COUNT(*) AS payments, COUNT(DISTINCT payer) AS payers, SUM(amount) AS volume,
      MIN(amount) AS minPrice, MAX(amount) AS maxPrice, asset FROM confirmed_payments WHERE day >= ? GROUP BY payee, asset ORDER BY payments DESC LIMIT ?`,
      sinceDay(p), clampLimit(p.get("limit"))).map((r) => ({ ...r, volume: n(r.volume), minPrice: n(r.minPrice), maxPrice: n(r.maxPrice) })),

    "/api/agents/top-payers": (p) => store.all(`SELECT payer, COUNT(*) AS payments, COUNT(DISTINCT payee) AS payees, SUM(amount) AS volume, asset
      FROM confirmed_payments WHERE day >= ? GROUP BY payer, asset ORDER BY payments DESC LIMIT ?`,
      sinceDay(p), clampLimit(p.get("limit"))).map((r) => ({ ...r, volume: n(r.volume) })),

    "/api/agents/recent": (p) => store.all(`SELECT id, tx_hash AS txHash, ledger, closed_at AS closedAt, protocol, facilitator, payer, payee, asset,
      amount_decimal AS amount FROM confirmed_payments ORDER BY ledger DESC, id DESC LIMIT ?`, clampLimit(p.get("limit"))),

    /** Sponsored transfers by unknown submitters: leads for the registry, not counted as agent payments. */
    "/api/agents/unattributed": (p) => store.all(`SELECT submitter, payer, asset, COUNT(*) AS transfers, COUNT(DISTINCT payee) AS payees,
      MIN(amount) AS minAmount, MAX(amount) AS maxAmount, MAX(closed_at) AS lastSeen, MAX(tx_hash) AS sampleTx FROM agent_payments
      WHERE protocol = 'sponsored-unattributed' AND day >= ? GROUP BY submitter, payer, asset ORDER BY transfers DESC LIMIT ?`,
      sinceDay(p), clampLimit(p.get("limit"))).map((r) => ({ ...r, minAmount: n(r.minAmount), maxAmount: n(r.maxAmount) })),

    "/api/channels/recent": (p) => store.all(`SELECT id, kind, channel, tx_hash AS txHash, ledger, closed_at AS closedAt, from_addr AS "from", to_addr AS "to",
      amount FROM channel_events ORDER BY ledger DESC, id DESC LIMIT ?`, clampLimit(p.get("limit"))).map((r) => ({ ...r, amount: r.amount === null ? null : n(r.amount) })),

    "/api/corridors/summary": (p) => {
      const since = sinceDay(p);
      const byCorridor = store.all(`SELECT country, currency, anchor, direction, asset, COUNT(*) AS flows, SUM(amount) AS volume, COUNT(DISTINCT counterparty) AS users
        FROM corridor_flows WHERE day >= ? GROUP BY country, currency, anchor, direction, asset ORDER BY country, anchor, direction`, since)
        .map((r) => ({ ...r, volume: n(r.volume) }));
      const totals = store.get(`SELECT COUNT(*) AS flows, COUNT(DISTINCT anchor) AS anchors, COUNT(DISTINCT country) AS countries,
        COUNT(DISTINCT counterparty) AS users FROM corridor_flows WHERE day >= ?`, since);
      return { ...totals, byCorridor };
    },

    "/api/corridors/daily": (p) => store.all(`SELECT day, country, direction, COUNT(*) AS flows, SUM(amount) AS volume FROM corridor_flows
      WHERE day >= ? AND direction IN ('off-ramp', 'on-ramp') GROUP BY day, country, direction ORDER BY day`, sinceDay(p))
      .map((r) => ({ ...r, volume: n(r.volume) })),

    "/api/corridors/recent": (p) => store.all(`SELECT id, tx_hash AS txHash, ledger, closed_at AS closedAt, anchor, country, currency, direction,
      counterparty, asset, amount_decimal AS amount FROM corridor_flows ORDER BY ledger DESC, id DESC LIMIT ?`, clampLimit(p.get("limit"))),
  };
}

export function createApiServer(store, meta) {
  const table = routes(store, meta);
  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("access-control-allow-origin", "*");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    try {
      const dataset = url.pathname.match(/^\/api\/dataset\/([a-z-]+)\.(csv|json)$/);
      if (dataset && DATASETS[dataset[1]]) {
        const rows = store.all(DATASETS[dataset[1]]);
        if (dataset[2] === "csv") {
          res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${dataset[1]}.csv"` });
          res.end(toCsv(rows));
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(rows));
        }
        return;
      }
      const handler = table[url.pathname];
      if (handler) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=15" });
        res.end(JSON.stringify(handler(url.searchParams), (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
        return;
      }
      serveStatic(url.pathname, res);
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: e.message }));
    }
  });
}

function serveStatic(pathname, res) {
  const rel = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end("Not found");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}
