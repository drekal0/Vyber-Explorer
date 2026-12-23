import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createApiServer } from "../src/api.js";
import { openDb } from "../src/db.js";
import { seedDemo } from "../src/demo-data.js";
import { buildFilters } from "../src/indexer.js";
import { processEvents } from "../src/pipeline.js";
import { indexRegistry, PASSPHRASES } from "stellar-agentpay-decoder";

const require = createRequire(import.meta.url);
const registry = JSON.parse(readFileSync(require.resolve("stellar-agentpay-decoder/registry/registry.json"), "utf8"));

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
  assert.equal(n, counts.payments);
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
  assert.ok(s.byFacilitator.some((r) => r.facilitator === "Unattributed"));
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
  assert.match(html, /AgentPay Explorer/);
});

test("getEvents filters stay within RPC limits", () => {
  const idx = indexRegistry(registry, "pubnet");
  const filters = buildFilters([...idx.assetByContract.keys()]);
  assert.ok(filters.length <= 5);
  assert.ok(filters.every((f) => !f.contractIds || f.contractIds.length <= 5));
  assert.throws(() => buildFilters(Array.from({ length: 21 }, (_, i) => `C${i}`)));
});

test("failed transaction lookups are counted, not fatal", async () => {
  const s = openDb(":memory:");
  const idx = indexRegistry(registry, "pubnet");
  const { transferEvent, kp } = await import("../../../packages/decoder/test/fixtures.js");
  const ev = transferEvent({ from: kp().publicKey(), to: kp().publicKey(), amount: 5, txHash: "f".repeat(64) });
  const r = await processEvents([ev], { store: s, index: idx, passphrase: PASSPHRASES.pubnet, getEnvelope: async () => { throw new Error("rpc down"); } });
  assert.equal(r.txErrors, 1);
  assert.equal(r.payments, 0);
  s.close();
});

test("live indexer: pages through RPC, classifies, and saves its cursor", async () => {
  const { runIndexer } = await import("../src/indexer.js");
  const { Rpc } = await import("../src/rpc.js");
  const { sponsoredTransferTx, transferEvent, kp, USDC_CONTRACT } = await import("../../../packages/decoder/test/fixtures.js");
  const { createServer } = await import("node:http");

  const payer = kp();
  const payee = kp().publicKey();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee, amount: 1000000, facilitator: kp() });
  const ev = transferEvent({ from: payer.publicKey(), to: payee, amount: 1000000, txHash: hash });
  const calls = [];

  // A tiny JSON-RPC server that behaves like Stellar RPC for the methods the indexer uses.
  const rpcServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body);
      calls.push({ method, params });
      const reply = (result) => res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "getLatestLedger") return reply({ sequence: 60000100 });
      if (method === "getHealth") return reply({ status: "healthy", oldestLedger: 59900000, latestLedger: 60000100 });
      if (method === "getEvents") {
        const first = !params.pagination?.cursor;
        return reply({ events: first ? [ev] : [], cursor: first ? "c1" : "c2", latestLedger: 60000100 });
      }
      if (method === "getTransaction") return reply({ status: "SUCCESS", envelopeXdr: envelope });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { message: "unknown" } }));
    });
  });
  await new Promise((r) => rpcServer.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${rpcServer.address().port}`;

  const s = openDb(":memory:");
  const idx = indexRegistry(registry, "pubnet");
  const ac = new AbortController();
  const config = { network: "pubnet", pollMs: 50, txConcurrency: 2, channelContracts: [] };
  const quiet = { info() {}, warn() {}, error() {} };
  const run = runIndexer({ config, rpc: new Rpc(url), store: s, index: idx, log: quiet, signal: ac.signal });
  for (let i = 0; i < 40 && s.get("SELECT COUNT(*) AS n FROM agent_payments").n === 0; i++) await new Promise((r) => setTimeout(r, 25));
  await new Promise((r) => setTimeout(r, 120));
  ac.abort();
  await run;
  rpcServer.close();

  const firstEvents = calls.find((c) => c.method === "getEvents");
  assert.equal(firstEvents.params.startLedger, 59900000, "starts at the oldest ledger the RPC keeps");
  assert.ok(firstEvents.params.filters[0].contractIds.includes(USDC_CONTRACT));
  assert.ok(calls.some((c) => c.method === "getEvents" && c.params.pagination?.cursor === "c1"), "continues from the saved cursor");
  const row = s.get("SELECT * FROM agent_payments");
  assert.equal(row.payer, payer.publicKey());
  assert.equal(row.amount_decimal, "0.1");
  assert.equal(row.protocol, "sponsored-unattributed");
  assert.ok(["c1", "c2"].includes(s.getState("cursor")));
  s.close();
});
