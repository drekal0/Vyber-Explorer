// Follows testnet and records contract activity while a workshop is open.
import { resumeAfterRangeError } from "../../server/src/indexer.js";
import { accountKey, observe } from "./observe.js";

const wait = (ms, signal) => new Promise((r) => {
  const t = setTimeout(r, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
});

/** Observe one page of getTransactions records. A record we cannot read is skipped, not fatal. */
export function recordPage(store, transactions, passphrase) {
  const list = [];
  for (const t of transactions) {
    try {
      observe(t, passphrase).forEach((o, op) => list.push({ ...o, op }));
    } catch { /* unreadable transaction */ }
  }
  store.addObservations(list);
  return list.length;
}

/** Mark attendees whose account now exists, however it was funded. */
export async function checkFunding(store, rpc) {
  const addresses = store.unfunded();
  if (!addresses.length) return;
  const byKey = new Map(addresses.map((a) => [accountKey(a), a]));
  const r = await rpc.call("getLedgerEntries", { keys: [...byKey.keys()] });
  for (const e of r.entries ?? []) if (byKey.has(e.key)) store.markFunded(byKey.get(e.key));
}

export async function runTracker({ store, rpc, passphrase, pollMs = 4000, log = console, signal }) {
  let cursor;
  let startLedger;
  while (!signal?.aborted) {
    if (!store.hasOpenSession()) {
      cursor = startLedger = undefined; // nothing to watch: do not use the RPC
      await wait(1000, signal);
      continue;
    }
    try {
      if (!cursor && !startLedger) {
        cursor = store.getState("cursor");
        if (!cursor || Date.now() - Number(store.getState("readAt") ?? 0) > 6 * 3600_000) {
          cursor = undefined;
          startLedger = (await rpc.getLatestLedger()).sequence;
          log.info(`[live] watching testnet from ledger ${startLedger}`);
        }
      }
      await checkFunding(store, rpc);
      const page = await rpc.getTransactions(cursor ? { cursor } : { startLedger });
      const txs = page.transactions ?? [];
      recordPage(store, txs, passphrase);
      if (page.cursor) store.setState("cursor", (cursor = page.cursor));
      store.setState("readAt", Date.now());
      store.setState("latestLedger", page.latestLedger ?? 0);
      if (txs.length < 200) {
        store.prune();
        await wait(pollMs, signal);
      }
    } catch (e) {
      const resume = resumeAfterRangeError(e.message, { cursor, startLedger });
      if (resume) {
        log.warn(`[live] missed ledgers ${resume.from} to ${resume.start}: the RPC no longer has them`);
        cursor = undefined;
        startLedger = resume.start;
        continue;
      }
      log.error(`[live] ${e.message} (will retry)`);
      await wait(pollMs * 2, signal);
    }
  }
}
