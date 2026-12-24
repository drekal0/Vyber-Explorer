import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createApiServer } from "../src/api.js";
import { openDb } from "../src/db.js";
import { seedDemo } from "../src/demo-data.js";
import { buildEventFilters } from "../src/indexer.js";
import { processTransactions } from "../src/pipeline.js";
import { indexRegistry, PASSPHRASES } from "vyber-decoder";

const require = createRequire(import.meta.url);
const registry = JSON.parse(readFileSync(require.resolve("vyber-decoder/registry/registry.json"), "utf8"));

/** The registry with stablecoins only. */
const bare = () => ({ ...structuredClone(registry), anchors: [], assets: registry.assets.filter((a) => a.kind === "stablecoin") });

let server, base, store, counts;

before(async () => {
  store = openDb(":memory:");
  const seeded = await seedDemo(store, registry, { days: 5, log: { info() {} } });
  counts = seeded.counts;
  server = createApiServer(store, { mode: "demo", network: "pubnet", registry: seeded.resolved });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  store.close();
});

const get = async (path) => {
  const r = await fetch(base + path);
  assert.equal(r.status, 200, path);
  return r.headers.get("content-type").includes("json") ? r.json() : r.text();
};

test("demo data goes through the real pipeline and self-paid transfers are excluded", () => {
  assert.ok(counts.payments > 0);
  // The demo adds 10 self-paid transfers per day; none may be counted.
  const n = store.get("SELECT COUNT(*) AS n FROM agent_payments").n;
  assert.equal(n, counts.payments + counts.unattributed);
  const selfPaid = store.get("SELECT COUNT(*) AS n FROM agent_payments WHERE payer = submitter").n;
  assert.equal(selfPaid, 0);
});

test("health reports demo mode", async () => {
  const h = await get("/api/health");
  assert.equal(h.mode, "demo");
  assert.equal(h.network, "pubnet");
});

test("agent summary totals match the stored rows", async () => {
  const s = await get("/api/agents/summary");
  assert.equal(s.payments, counts.payments);
  assert.equal(s.byProtocol.reduce((a, r) => a + r.payments, 0), counts.payments);
  assert.ok(s.byProtocol.some((r) => r.protocol === "x402"));
  assert.ok(counts.unattributed > 0);
  assert.equal(s.unattributed.transfers, counts.unattributed, "unattributed transfers are reported apart from the totals");
  assert.ok(!s.byProtocol.some((r) => r.protocol === "sponsored-unattributed"));
  const leads = await get("/api/agents/unattributed?limit=200");
  assert.equal(leads.reduce((a, r) => a + r.transfers, 0), counts.unattributed);
  assert.ok(s.channels.opens >= 1);
});

test("daily, top and recent endpoints respond", async () => {
  const daily = await get("/api/agents/daily");
  assert.ok(daily.length > 0 && daily[0].day && daily[0].asset);
  const payees = await get("/api/agents/top-payees?limit=3");
  assert.ok(payees.length <= 3);
  const recent = await get("/api/agents/recent?limit=5");
  assert.equal(recent.length, 5);
  assert.ok(recent[0].ledger >= recent[4].ledger);
});

test("corridor summary keeps local-currency rows separate", async () => {
  const s = await get("/api/corridors/summary");
  assert.equal(s.countries, 3);
  const dirs = new Set(s.byCorridor.map((r) => r.direction));
  for (const d of ["off-ramp", "on-ramp"]) assert.ok(dirs.has(d));
  const daily = await get("/api/corridors/daily");
  assert.ok(daily.every((r) => r.direction === "off-ramp" || r.direction === "on-ramp"));
});

test("open datasets export as CSV and JSON", async () => {
  const csv = await get("/api/dataset/agent-payments.csv");
  const [header, first] = csv.split("\n");
  assert.ok(header.startsWith("id,tx_hash,ledger"));
  assert.match(first.split(",")[1], /^[0-9a-f]{64}$/);
  const json = await get("/api/dataset/corridor-flows.json");
  assert.ok(Array.isArray(json) && json.length > 0);
});

test("unknown API paths return 404 and writes are refused", async () => {
  assert.equal((await fetch(base + "/api/nope")).status, 404);
  assert.equal((await fetch(base + "/api/health", { method: "POST" })).status, 405);
  assert.equal((await fetch(base + "/../../etc/passwd")).status, 404);
});

test("the dashboard is served", async () => {
  const html = await get("/");
  assert.match(html, /Vyber Explorer/);
});

test("getEvents filters stay within RPC limits and never pull all stablecoin traffic", async () => {
  const { Keypair } = await import("@stellar/stellar-sdk");
  const noAnchors = buildEventFilters(indexRegistry(bare(), "pubnet"));
  assert.equal(noAnchors.filters.length, 1, "with no anchors only the channel filter is sent");

  const reg = bare();
  reg.anchors = Array.from({ length: 12 }, (_, i) => ({ name: `A${i}`, country: "NG", currency: "NGN", network: "pubnet", accounts: [Keypair.random().publicKey()], source: "test" }));
  const { filters, dropped } = buildEventFilters(indexRegistry(reg, "pubnet"));
  assert.ok(filters.length <= 5);
  for (const f of filters) {
    assert.ok(!f.contractIds || f.contractIds.length <= 5);
    assert.ok(f.topics.length <= 5);
  }
  const transferFilters = filters.filter((f) => f.contractIds);
  assert.ok(transferFilters.every((f) => f.topics.every((t) => t.length >= 3)), "every transfer pattern names an anchor address");
  assert.equal(dropped.length, 12 - 8, "4 filters x 2 accounts fit, the rest are reported");
});

test("processTransactions keeps only sponsored transfers from successful transactions", async () => {
  const { sponsoredTransferTx, selfPaidTransferTx, kp } = await import("../../../packages/decoder/test/fixtures.js");
  const s = openDb(":memory:");
  const idx = indexRegistry(registry, "pubnet");
  const a = await sponsoredTransferTx({ payer: kp(), payee: kp().publicKey(), amount: 1000000, facilitator: kp() });
  const b = await sponsoredTransferTx({ payer: kp(), payee: kp().publicKey(), amount: 1000000, facilitator: kp() });
  const c = selfPaidTransferTx({ payer: kp(), payee: kp().publicKey(), amount: 5 });
  const txs = [
    { status: "SUCCESS", txHash: a.hash, ledger: 10, createdAt: 1766538000, envelopeXdr: a.envelope },
    { status: "FAILED", txHash: b.hash, ledger: 10, createdAt: "1766538000", envelopeXdr: b.envelope },
    { status: "SUCCESS", txHash: c.hash, ledger: 11, createdAt: 1766538005, envelopeXdr: c.envelope },
    { status: "SUCCESS", txHash: "x", ledger: 11, createdAt: 1766538005, envelopeXdr: "not-xdr" },
  ];
  const r = processTransactions(txs, { store: s, index: idx, passphrase: PASSPHRASES.pubnet });
  assert.deepEqual(r, { scanned: 4, transferCalls: 2, payments: 0, unattributed: 1, parseErrors: 1 });
  const row = s.get("SELECT * FROM agent_payments");
  assert.equal(row.tx_hash, a.hash);
  assert.equal(row.closed_at, "2025-12-24T01:00:00Z");
  s.close();
});

/** A tiny JSON-RPC server that behaves like Stellar RPC for the methods the indexer uses. */
async function mockRpc(handler) {
  const { createServer } = await import("node:http");
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body);
      calls.push({ method, params });
      const out = handler(method, params, calls);
      if (out?.httpStatus) {
        res.writeHead(out.httpStatus, out.headers ?? {}).end();
        return;
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: out }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() };
}

test("RPC client retries HTTP 429 and keeps to its rate limit", async () => {
  const { Rpc } = await import("../src/rpc.js");
  let n = 0;
  const m = await mockRpc((method) => (method === "getLatestLedger" && n++ < 2 ? { httpStatus: 429, headers: { "retry-after": "0" } } : { sequence: 7 }));
  const rpc = new Rpc(m.url, { rps: 50, baseDelayMs: 10 });
  const t0 = Date.now();
  assert.deepEqual(await rpc.getLatestLedger(), { sequence: 7 });
  assert.equal(rpc.stats.retries, 2);
  await Promise.all([rpc.getLatestLedger(), rpc.getLatestLedger(), rpc.getLatestLedger(), rpc.getLatestLedger(), rpc.getLatestLedger()]);
  assert.ok(Date.now() - t0 >= 5 * 20 - 5, "7 calls at 50 per second take at least ~100 ms");
  m.close();
});

test("RPC client does not retry JSON-RPC errors", async () => {
  const { Rpc } = await import("../src/rpc.js");
  const { createServer } = await import("node:http");
  let hits = 0;
  const server = createServer((req, res) => { hits++; req.resume(); req.on("end", () => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "bad params" } }))); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const rpc = new Rpc(`http://127.0.0.1:${server.address().port}`, { rps: 0 });
  await assert.rejects(rpc.getHealth(), /bad params/);
  assert.equal(hits, 1);
  server.close();
});

test("live indexer: both loops page through RPC, classify, and only move cursors after storing", async () => {
  const { runIndexer } = await import("../src/indexer.js");
  const { Rpc } = await import("../src/rpc.js");
  const { sponsoredTransferTx, channelEvent, kp, USDC_CONTRACT } = await import("../../../packages/decoder/test/fixtures.js");

  const payer = kp();
  const payee = kp().publicKey();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee, amount: 1000000, facilitator: kp() });
  const chEv = channelEvent({ kind: "open", channel: USDC_CONTRACT, txHash: "c".repeat(64), data: { from: payer.publicKey(), to: payee, token: USDC_CONTRACT, amount: 50000000n } });
  let txFailOnce = true;

  const m = await mockRpc((method, params) => {
    if (method === "getLatestLedger") return { sequence: 66000720 };
    if (method === "getHealth") return { status: "healthy", oldestLedger: 65900000, latestLedger: 66000720 };
    if (method === "getTransactions") {
      if (!params.pagination?.cursor) {
        // The first page fails once: the indexer must retry it, not skip it.
        if (txFailOnce) { txFailOnce = false; return { httpStatus: 503 }; }
        return { transactions: [{ status: "SUCCESS", txHash: hash, ledger: 66000001, createdAt: 1766538000, envelopeXdr: envelope }], cursor: "t1", latestLedger: 66000720 };
      }
      return { transactions: [], cursor: "t2", latestLedger: 66000720 };
    }
    if (method === "getEvents") {
      const first = !params.pagination?.cursor;
      return { events: first ? [chEv] : [], cursor: first ? "e1" : "e2", latestLedger: 66000720 };
    }
  });

  const s = openDb(":memory:");
  const idx = indexRegistry(bare(), "pubnet");
  const ac = new AbortController();
  const config = { network: "pubnet", pollMs: 30, agentBackfillLedgers: 720, channelContracts: [] };
  const quiet = { info() {}, warn() {}, error() {} };
  const run = runIndexer({ config, rpc: new Rpc(m.url, { rps: 0, baseDelayMs: 5, maxRetries: 0 }), store: s, index: idx, log: quiet, signal: ac.signal });
  for (let i = 0; i < 80 && (s.get("SELECT COUNT(*) AS n FROM agent_payments").n === 0 || s.get("SELECT COUNT(*) AS n FROM channel_events").n === 0); i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await run;
  m.close();

  const firstTx = m.calls.find((c) => c.method === "getTransactions");
  assert.equal(firstTx.params.startLedger, 66000000, "agent scan starts AGENT_BACKFILL_LEDGERS back");
  const txStarts = m.calls.filter((c) => c.method === "getTransactions" && !c.params.pagination?.cursor);
  assert.ok(txStarts.length >= 2, "the failed first page was retried from the same start");
  assert.ok(m.calls.some((c) => c.method === "getTransactions" && c.params.pagination?.cursor === "t1"));
  const firstEv = m.calls.find((c) => c.method === "getEvents");
  assert.equal(firstEv.params.startLedger, 65900120, "event scan starts just inside the oldest ledger the RPC keeps");
  assert.equal(firstEv.params.filters.length, 1, "no anchors: only the channel filter");
  assert.equal(m.calls.filter((c) => c.method === "getTransaction").length, 0, "no per-transaction lookups");

  const row = s.get("SELECT * FROM agent_payments");
  assert.equal(row.payer, payer.publicKey());
  assert.equal(row.amount_decimal, "0.1");
  assert.equal(s.get("SELECT kind FROM channel_events").kind, "open");
  assert.ok(["t1", "t2"].includes(s.getState("txCursor")));
  assert.ok(Number(s.getState("eventsNext")) > 65900120, "event progress is saved");
  s.close();
});

test("events loop recovers when its start or saved cursor falls out of the RPC's retained range", async () => {
  const { runEventsLoop } = await import("../src/indexer.js");
  const quiet = { info() {}, warn() {}, error() {} };
  const idx = indexRegistry(bare(), "pubnet");
  const config = { network: "pubnet", pollMs: 5, channelContracts: [] };
  for (const saved of [undefined, 65000000]) {
    const s = openDb(":memory:");
    if (saved) {
      s.setState("eventsNext", saved);
      s.setState("eventsFilters", JSON.stringify(buildEventFilters(idx).filters));
    }
    const ac = new AbortController();
    const starts = [];
    // The window has moved on since getHealth, as it did on the first mainnet runs.
    const oldest = 66035889;
    const rpc = {
      getLatestLedger: async () => ({ sequence: 66156847 }),
      getHealth: async () => ({ oldestLedger: 66030000 }),
      getEvents: async ({ startLedger: at }) => {
        starts.push(at);
        if (at < oldest) throw new Error(`RPC getEvents: startLedger must be within the ledger range: ${oldest} - 66156848`);
        ac.abort();
        return { events: [], cursor: "1", latestLedger: 66156848 };
      },
    };
    const guard = setTimeout(() => ac.abort(), 2000);
    await runEventsLoop({ config, rpc, store: s, index: idx, log: quiet, signal: ac.signal });
    clearTimeout(guard);
    assert.equal(starts.length, 2, "one failure, then straight back in range");
    assert.equal(starts[1], oldest + 120);
    s.close();
  }
});

test("adding a facilitator to the registry relabels transfers already stored", async () => {
  const { sponsoredTransferTx, kp } = await import("../../../packages/decoder/test/fixtures.js");
  const s = openDb(":memory:");
  const facilitator = kp();
  const a = await sponsoredTransferTx({ payer: kp(), payee: kp().publicKey(), amount: 1000000, facilitator });
  processTransactions([{ status: "SUCCESS", txHash: a.hash, ledger: 10, createdAt: 1766538000, envelopeXdr: a.envelope }],
    { store: s, index: indexRegistry(registry, "pubnet"), passphrase: PASSPHRASES.pubnet });
  assert.equal(s.get("SELECT COUNT(*) AS n FROM confirmed_payments").n, 0);
  const reg = structuredClone(registry);
  reg.facilitators.push({ name: "F", protocol: "x402", network: "pubnet", accounts: [facilitator.publicKey()], source: "test" });
  assert.equal(s.relabel(indexRegistry(reg, "pubnet")), 1);
  assert.equal(s.get("SELECT facilitator FROM confirmed_payments").facilitator, "F");
  s.close();
});

test("the shipped registry: every anchor account is watched, and adding anchors re-reads history", async () => {
  const { runEventsLoop } = await import("../src/indexer.js");
  const idx = indexRegistry(registry, "pubnet");
  const { filters, dropped } = buildEventFilters(idx);
  assert.deepEqual(dropped, []);
  assert.ok(filters.length <= 5);
  for (const a of registry.anchors) assert.ok(a.source.startsWith("https://"), "every anchor has a public source");

  const s = openDb(":memory:");
  s.setState("eventsNext", 990000);
  s.setState("eventsFilters", JSON.stringify(buildEventFilters(indexRegistry(bare(), "pubnet")).filters));
  const ac = new AbortController();
  let first;
  const rpc = {
    getLatestLedger: async () => ({ sequence: 1000000 }),
    getHealth: async () => ({ oldestLedger: 900000 }),
    getEvents: async (p) => { first ??= p; ac.abort(); return { events: [], cursor: "9", latestLedger: 1000000 }; },
  };
  await runEventsLoop({ config: { pollMs: 5, channelContracts: [] }, rpc, store: s, index: idx, log: { info() {}, warn() {}, error() {} }, signal: ac.signal });
  assert.equal(first.startLedger, 900120);
  s.close();
});

test("events loop shrinks its window when the RPC refuses a large search, and skips no ledger", async () => {
  const { runEventsLoop } = await import("../src/indexer.js");
  const s = openDb(":memory:");
  const ac = new AbortController();
  const read = [];
  let refused = 0;
  const latest = 1000000;
  const rpc = {
    getLatestLedger: async () => { if (read.length) ac.abort(); return { sequence: latest }; },
    getHealth: async () => ({ oldestLedger: 995000 }),
    getEvents: async ({ startLedger, endLedger }) => {
      if (endLedger - startLedger > 200) {
        refused++;
        throw new Error("RPC getEvents: [-32001] request exceeded processing limit threshold");
      }
      read.push([startLedger, endLedger]);
      return { events: [], latestLedger: latest };
    },
  };
  const guard = setTimeout(() => ac.abort(), 5000);
  await runEventsLoop({ config: { pollMs: 5, channelContracts: [] }, rpc, store: s, index: indexRegistry(registry, "pubnet"), log: { info() {}, warn() {}, error() {} }, signal: ac.signal });
  clearTimeout(guard);
  assert.ok(refused > 0);
  assert.equal(read[0][0], 995120);
  for (let i = 1; i < read.length; i++) assert.equal(read[i][0], read[i - 1][1], "each window starts where the last one ended");
  assert.equal(read.at(-1)[1], latest + 1, "reads up to and including the latest ledger");
  assert.equal(Number(s.getState("eventsNext")), latest + 1);
  s.close();
});
