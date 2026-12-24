import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { PASSPHRASES, expandAnchorsFromToml, indexRegistry, resolveRegistry } from "vyber-decoder";
import { processEvents, processTransactions } from "./pipeline.js";

const CHANNEL_TOPICS = ["open", "close", "withdraw", "refund"];
const sym = (s) => nativeToScVal(s, { type: "symbol" }).toXDR("base64");
const addr = (a) => nativeToScVal(new Address(a), { type: "address" }).toXDR("base64");

// Stellar RPC limits per getEvents request.
const MAX_FILTERS = 5;
const MAX_CONTRACTS = 5;
const MAX_TOPIC_PATTERNS = 5;

/**
 * getEvents filters for the corridor and channel modules.
 *
 * Agent payments do not use getEvents at all (see runTxLoop), so we only ask for:
 * - stablecoin transfers to or from a registry anchor account (topic filters on the address,
 *   so ordinary USDC traffic is never downloaded);
 * - every event of anchors' local-currency tokens (low volume);
 * - MPP channel open/close/withdraw/refund events.
 * Returns { filters, dropped } where dropped lists anchor accounts that did not fit.
 */
export function buildEventFilters(index, channelContracts = []) {
  const assets = [...index.assetByContract.entries()];
  const stable = assets.filter(([, a]) => a.kind === "stablecoin").map(([c]) => c).slice(0, MAX_CONTRACTS);
  const local = assets.filter(([, a]) => a.kind === "local-currency").map(([c]) => c);
  const accounts = [...index.anchorByAccount.keys()];

  const filters = [];
  const channelFilter = { type: "contract", topics: CHANNEL_TOPICS.map((t) => [sym(t), "**"]) };
  if (channelContracts.length) channelFilter.contractIds = channelContracts.slice(0, MAX_CONTRACTS);

  const localFilters = [];
  for (let i = 0; i < local.length; i += MAX_CONTRACTS) {
    localFilters.push({ type: "contract", contractIds: local.slice(i, i + MAX_CONTRACTS), topics: [["**"]] });
  }

  // Each anchor account needs two patterns: as receiver (off-ramp) and as sender (on-ramp).
  const perFilter = Math.floor(MAX_TOPIC_PATTERNS / 2);
  const slots = MAX_FILTERS - 1 - localFilters.length;
  const fit = Math.max(0, slots) * perFilter;
  const used = accounts.slice(0, fit);
  for (let i = 0; i < used.length && stable.length; i += perFilter) {
    const topics = used.slice(i, i + perFilter).flatMap((a) => [[sym("transfer"), "*", addr(a), "**"], [sym("transfer"), addr(a), "**"]]);
    filters.push({ type: "contract", contractIds: stable, topics });
  }
  filters.push(...localFilters.slice(0, MAX_FILTERS - 1));
  filters.push(channelFilter);
  return { filters, dropped: accounts.slice(fit) };
}

export async function prepareRegistry(config, log = console) {
  const { registry, errors } = await expandAnchorsFromToml(config.registry);
  for (const e of errors) log.warn(`[registry] ${e}`);
  const resolved = resolveRegistry(registry, config.network);
  return { resolved, index: indexRegistry(resolved, config.network) };
}

// The RPC drops its oldest ledger every few seconds, so never start exactly on the edge.
// 120 ledgers is about ten minutes of headroom.
const EDGE_MARGIN = 120;

/** Ledger encoded in an RPC cursor (a TOID, optionally followed by "-eventIndex"), or null. */
export function cursorLedger(cursor) {
  try {
    return Number(BigInt(String(cursor).split("-")[0]) >> 32n);
  } catch {
    return null;
  }
}

/** The retained range from an RPC "must be within the ledger range: A - B" error, or null. */
export function rangeFromError(message) {
  const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(message ?? "");
  return m ? { oldest: Number(m[1]), latest: Number(m[2]) } : null;
}

/**
 * After a range error, decide where to resume. Returns a new start ledger only when our
 * position is older than what the RPC still keeps; otherwise null (just retry the page).
 */
export function resumeAfterRangeError(message, { cursor, startLedger }) {
  const range = rangeFromError(message);
  if (!range) return null;
  const at = cursor ? cursorLedger(cursor) : startLedger;
  if (at === null || at === undefined || at > range.oldest) return null;
  return { from: at, start: Math.min(range.oldest + EDGE_MARGIN, range.latest) };
}

async function startLedgerFor(rpc, wantedBack, explicit) {
  const latest = await rpc.getLatestLedger();
  const health = await rpc.getHealth().catch(() => null);
  const oldest = health?.oldestLedger ?? latest.sequence - 17280;
  const wanted = explicit ?? latest.sequence - wantedBack;
  return { start: Math.min(Math.max(wanted, oldest + EDGE_MARGIN), latest.sequence), latest: latest.sequence, oldest };
}

/**
 * Agent payments: walk every transaction with getTransactions and decode envelopes locally.
 * One call covers up to 200 transactions, so live tailing needs about one call per ledger
 * and there is no per-transaction lookup. The cursor only moves after a page is stored.
 */
export async function runTxLoop({ config, rpc, store, index, log, signal }) {
  const passphrase = PASSPHRASES[config.network];
  let cursor = store.getState("txCursor");
  let startLedger;
  if (!cursor) {
    const s = await startLedgerFor(rpc, config.agentBackfillLedgers, config.startLedger);
    startLedger = s.start;
    log.info(`[agents] first run: scanning transactions from ledger ${startLedger} (latest ${s.latest}, ${s.latest - startLedger} ledgers to catch up)`);
  }
  let totals = { scanned: 0, transferCalls: 0, payments: 0, unattributed: 0 };
  let lastLog = Date.now();

  while (!signal?.aborted) {
    try {
      const page = await rpc.getTransactions(cursor ? { cursor } : { startLedger });
      const txs = page.transactions ?? [];
      const c = processTransactions(txs, { store, index, passphrase });
      if (page.cursor) {
        cursor = page.cursor;
        store.setState("txCursor", cursor);
      }
      const lastLedger = txs.length ? txs[txs.length - 1].ledger : undefined;
      if (lastLedger) store.setState("txLedger", lastLedger);
      if (page.latestLedger) store.setState("latestLedger", page.latestLedger);
      store.setState("updatedAt", new Date().toISOString());
      for (const k of Object.keys(totals)) totals[k] += c[k];
      if (Date.now() - lastLog > 30000 || c.payments || c.unattributed) {
        const behind = page.latestLedger && lastLedger ? `, ${page.latestLedger - lastLedger} ledgers behind` : "";
        log.info(`[agents] ledger ${lastLedger ?? "?"}${behind}: ${totals.scanned} txs scanned, ${totals.transferCalls} token transfer calls, ${totals.payments} agent payments, ${totals.unattributed} unattributed sponsored transfers`);
        totals = { scanned: 0, transferCalls: 0, payments: 0, unattributed: 0 };
        lastLog = Date.now();
      }
      if (txs.length < 200) await sleep(config.pollMs, signal);
    } catch (e) {
      const resume = resumeAfterRangeError(e.message, { cursor, startLedger });
      if (resume) {
        log.warn(`[agents] ledger ${resume.from} is no longer kept by the RPC: continuing from ${resume.start}, ledgers in between are not indexed`);
        cursor = undefined;
        startLedger = resume.start;
        continue;
      }
      log.error(`[agents] ${e.message} (will retry this page)`);
      await sleep(config.pollMs * 2, signal);
    }
  }
}

const EVENTS_LIMIT = 1000;
const MAX_WINDOW = 5000;

/** The RPC refused a getEvents request because searching that many ledgers costs too much. */
const isTooMuchWork = (e) => e.rpcError?.code === -32001 || /processing limit/i.test(e.message ?? "");

/**
 * Corridors and channels: getEvents with narrow filters, read in bounded ledger windows.
 *
 * Public RPCs refuse searches that cover too many ledgers, so the window halves when a request
 * is refused (or returns a full page, which could hide more events) and slowly grows again.
 * Progress moves only after a window is stored. Windows may overlap by a ledger: rows are
 * keyed by event id, so nothing is counted twice.
 */
export async function runEventsLoop({ config, rpc, store, index, log, signal }) {
  const { filters, dropped } = buildEventFilters(index, config.channelContracts);
  if (dropped.length) log.warn(`[corridors] ${dropped.length} anchor accounts did not fit in one RPC request and are not tracked yet`);
  log.info(`[corridors] watching ${index.anchorByAccount.size - dropped.length} anchor accounts and MPP channel events (${filters.length} filters)`);
  // When the registry changes, old progress was made with different filters: read history again.
  const filterKey = JSON.stringify(filters);
  let next = store.getState("eventsFilters") === filterKey ? Number(store.getState("eventsNext")) || undefined : undefined;
  let latest = 0;
  let window = 1000;
  let caughtUp = false;
  let totals = { flows: 0, channels: 0 };
  let lastLog = Date.now();

  while (!signal?.aborted) {
    try {
      if (!next) {
        const s = await startLedgerFor(rpc, Number.MAX_SAFE_INTEGER, config.startLedger);
        next = s.start;
        latest = s.latest;
        log.info(`[corridors] reading history from ledger ${next} (${latest - next} ledgers to catch up)`);
      }
      if (next > latest) latest = (await rpc.getLatestLedger()).sequence;
      if (next > latest) {
        if (!caughtUp) log.info(`[corridors] caught up at ledger ${latest}: ${totals.flows} corridor flows, ${totals.channels} channel events found`);
        caughtUp = true;
        await sleep(config.pollMs, signal);
        continue;
      }
      const end = Math.min(next + window, latest + 1); // endLedger is exclusive
      const page = await rpc.getEvents({ startLedger: next, endLedger: end, filters, limit: EVENTS_LIMIT });
      const events = page.events ?? [];
      const size = end - next;
      if (events.length >= EVENTS_LIMIT && size > 1) {
        window = Math.max(1, Math.floor(size / 2));
        continue;
      }
      if (events.length >= EVENTS_LIMIT) log.warn(`[corridors] ledger ${next} has more than ${EVENTS_LIMIT} matching events, some are not indexed`);
      const c = processEvents(events, { store, index });
      next = end;
      store.setState("eventsNext", next);
      store.setState("eventsFilters", filterKey);
      totals.flows += c.flows;
      totals.channels += c.channels;
      if (c.flows || c.channels || Date.now() - lastLog > 30000) {
        log.info(`[corridors] read to ledger ${next - 1}, ${latest - next + 1} ledgers behind: ${c.flows} new corridor flows, ${c.channels} new channel events`);
        lastLog = Date.now();
      }
      window = Math.min(MAX_WINDOW, Math.ceil(window * 1.25));
    } catch (e) {
      if (isTooMuchWork(e) && window > 1) {
        window = Math.max(1, Math.floor(window / 2));
        log.info(`[corridors] request too large for this RPC, reading ${window} ledgers at a time`);
        continue;
      }
      const resume = resumeAfterRangeError(e.message, { startLedger: next });
      if (resume) {
        log.warn(`[corridors] ledger ${resume.from} is no longer kept by the RPC: continuing from ${resume.start}, ledgers in between are not indexed`);
        next = resume.start;
        continue;
      }
      log.error(`[corridors] ${e.message} (will retry)`);
      await sleep(config.pollMs * 2, signal);
    }
  }
}

/** Run both loops until stopped. */
export async function runIndexer(opts) {
  const log = opts.log ?? console;
  await Promise.all([runTxLoop({ ...opts, log }), runEventsLoop({ ...opts, log })]);
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
