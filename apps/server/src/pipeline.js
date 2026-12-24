import {
  classifyAgentPayment,
  classifyCorridorFlow,
  decodeChannelEvent,
  decodeTokenEvent,
  inspectEnvelope,
  transferFromTx,
} from "vyber-decoder";

/** RPC getTransactions gives createdAt as unix seconds (number or string). */
export function toIso(createdAt) {
  const n = Number(createdAt);
  const d = Number.isFinite(n) ? new Date(n * 1000) : new Date(createdAt);
  return d.toISOString().replace(/\.\d+Z$/, "Z");
}

/**
 * Agent payments: classify one page of RPC getTransactions results and store them.
 * No extra RPC calls: everything comes from each transaction's envelope.
 */
export function processTransactions(transactions, { store, index, passphrase }) {
  const counts = { scanned: 0, transferCalls: 0, payments: 0, unattributed: 0, parseErrors: 0 };
  const payments = [];
  for (const t of transactions) {
    counts.scanned++;
    if (t.status !== "SUCCESS") continue;
    let tx;
    try {
      tx = inspectEnvelope(t.envelopeXdr, passphrase, t.txHash);
    } catch {
      counts.parseErrors++;
      continue;
    }
    const transfer = transferFromTx(tx, { ledger: t.ledger, closedAt: toIso(t.createdAt) });
    if (!transfer) continue;
    counts.transferCalls++;
    const p = classifyAgentPayment(transfer, tx, index);
    if (p) payments.push(p);
  }
  store.tx(() => {
    for (const p of payments) store.addPayment(p);
  });
  counts.unattributed = payments.filter((p) => p.protocol === "sponsored-unattributed").length;
  counts.payments = payments.length - counts.unattributed;
  return counts;
}

/** Corridors and MPP channels: classify one page of RPC getEvents results and store them. */
export function processEvents(events, { store, index }) {
  const flows = [];
  const channels = [];
  for (const ev of events) {
    const token = decodeTokenEvent(ev);
    if (token) {
      const flow = classifyCorridorFlow(token, index);
      if (flow) flows.push(flow);
      continue;
    }
    const ch = decodeChannelEvent(ev);
    if (ch) channels.push(ch);
  }
  store.tx(() => {
    for (const f of flows) store.addFlow(f);
    for (const c of channels) store.addChannelEvent(c);
  });
  return { events: events.length, flows: flows.length, channels: channels.length };
}
