// Shows when each registry anchor account last moved money, straight from Horizon,
// and how far a running Vyber has read. Usage: npm run check-anchors
import { readFileSync } from "node:fs";

const HORIZON = process.env.HORIZON_URL ?? "https://horizon.stellar.org";
const VYBER = process.env.VYBER_URL ?? "http://127.0.0.1:8787";
const registry = JSON.parse(readFileSync(new URL("../packages/decoder/registry/registry.json", import.meta.url), "utf8"));
const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

try {
  const h = await get(`${VYBER}/api/health`);
  const behind = h.eventsLedger && h.latestLedger ? h.latestLedger - h.eventsLedger : null;
  console.log(`Vyber: mode ${h.mode}, corridor history read to ledger ${h.eventsLedger ?? "unknown"}, ${behind ?? "?"} ledgers behind`);
} catch (e) {
  console.log(`Vyber: not reachable at ${VYBER} (${e.message})`);
}

const weekAgo = Date.now() - 7 * 86400000;
for (const anchor of registry.anchors.filter((a) => a.network === "pubnet")) {
  console.log(`\n${anchor.name} (${anchor.country})`);
  for (const account of anchor.accounts) {
    try {
      const page = await get(`${HORIZON}/accounts/${account}/payments?order=desc&limit=200`);
      const rows = page?._embedded.records ?? [];
      const week = rows.filter((r) => Date.parse(r.created_at) >= weekAgo).length;
      console.log(`  ${account.slice(0, 6)}...${account.slice(-4)}: ${page ? `${rows.length}${rows.length === 200 ? "+" : ""} payments on record, ${week} in the last 7 days` : "no such account"}`);
      for (const r of rows.slice(0, 3)) {
        const changes = (r.asset_balance_changes ?? []).map((c) => `${c.amount} ${c.asset_code ?? "XLM"}`).join(", ");
        console.log(`    ${r.created_at}  ${r.type}  ${r.amount ? `${r.amount} ${r.asset_code ?? "XLM"}` : changes || "-"}`);
      }
    } catch (e) {
      console.log(`  ${account.slice(0, 6)}...${account.slice(-4)}: could not read (${e.message})`);
    }
  }
}
