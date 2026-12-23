import {
  classifyAgentPayment,
  classifyCorridorFlow,
  decodeChannelEvent,
  decodeTokenEvent,
  inspectEnvelope,
} from "stellar-agentpay-decoder";

/** Run fn over items with at most `limit` running at once. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Classify one page of RPC events and store the results.
 * `getEnvelope(txHash)` returns the transaction envelope XDR (base64), or null if unavailable.
 * Returns counts of what was stored.
 */
export async function processEvents(events, { store, index, passphrase, getEnvelope, concurrency = 8 }) {
  const payments = [];
  const flows = [];
  const channels = [];
  const transfersNeedingTx = [];

  for (const ev of events) {
    const token = decodeTokenEvent(ev);
    if (token) {
      const flow = classifyCorridorFlow(token, index);
      if (flow) flows.push(flow);
      if (token.kind === "transfer" && index.assetByContract.has(token.contractId)) transfersNeedingTx.push(token);
      continue;
    }
    const ch = decodeChannelEvent(ev);
    if (ch) channels.push(ch);
  }

  // One getTransaction per distinct hash.
  const hashes = [...new Set(transfersNeedingTx.map((t) => t.txHash))];
  const txByHash = new Map();
  let txErrors = 0;
  await mapLimit(hashes, concurrency, async (hash) => {
    try {
      const envelope = await getEnvelope(hash);
      if (envelope) txByHash.set(hash, inspectEnvelope(envelope, passphrase, hash));
    } catch {
      txErrors++;
    }
  });

  for (const t of transfersNeedingTx) {
    const tx = txByHash.get(t.txHash);
    if (!tx) continue;
    const p = classifyAgentPayment(t, tx, index);
    if (p) payments.push(p);
  }

  store.tx(() => {
    for (const p of payments) store.addPayment(p);
    for (const f of flows) store.addFlow(f);
    for (const c of channels) store.addChannelEvent(c);
  });

  return { events: events.length, payments: payments.length, flows: flows.length, channels: channels.length, txErrors };
}
