import { nativeToScVal } from "@stellar/stellar-sdk";
import { PASSPHRASES, expandAnchorsFromToml, indexRegistry, resolveRegistry } from "stellar-agentpay-decoder";
import { processEvents } from "./pipeline.js";

const CHANNEL_TOPICS = ["open", "close", "withdraw", "refund"];
const sym = (s) => nativeToScVal(s, { type: "symbol" }).toXDR("base64");

/**
 * Build getEvents filters. RPC allows at most 5 filters with up to 5 contract ids each.
 * Token contracts: all topics (transfer, mint, burn, clawback).
 * Channels: events whose first topic is open/close/withdraw/refund, from the listed
 * channel contracts or from any contract when none are listed.
 */
export function buildFilters(tokenContracts, channelContracts = []) {
  const filters = [];
  for (let i = 0; i < tokenContracts.length; i += 5) {
    filters.push({ type: "contract", contractIds: tokenContracts.slice(i, i + 5), topics: [["**"]] });
  }
  const channelFilter = { type: "contract", topics: CHANNEL_TOPICS.map((t) => [sym(t), "**"]) };
  if (channelContracts.length) channelFilter.contractIds = channelContracts.slice(0, 5);
  // A single filter's topics list is OR-ed, so one filter covers all four channel kinds.
  filters.push(channelFilter);
  if (filters.length > 5) {
    throw new Error(`Too many filters (${filters.length}). RPC allows 5: keep the registry to 20 token contracts or fewer.`);
  }
  return filters;
}

export async function prepareRegistry(config, log = console) {
  const { registry, errors } = await expandAnchorsFromToml(config.registry);
  for (const e of errors) log.warn(`[registry] ${e}`);
  const resolved = resolveRegistry(registry, config.network);
  return { resolved, index: indexRegistry(resolved, config.network) };
}

/** Poll RPC forever, storing agent payments, channel events and corridor flows. */
export async function runIndexer({ config, rpc, store, index, log = console, signal }) {
  const passphrase = PASSPHRASES[config.network];
  const tokenContracts = [...index.assetByContract.keys()];
  const filters = buildFilters(tokenContracts, config.channelContracts);

  const getEnvelope = async (hash) => {
    const r = await rpc.getTransaction(hash);
    return r.status === "SUCCESS" ? r.envelopeXdr : null;
  };

  let cursor = store.getState("cursor");
  let startLedger;
  if (!cursor) {
    const latest = await rpc.getLatestLedger();
    const health = await rpc.getHealth().catch(() => null);
    const oldest = health?.oldestLedger ?? latest.sequence - 17280;
    startLedger = Math.max(config.startLedger ?? oldest, oldest);
    log.info(`[indexer] first run: starting at ledger ${startLedger} (latest ${latest.sequence})`);
  }

  while (!signal?.aborted) {
    try {
      const page = await rpc.getEvents(cursor ? { cursor, filters } : { startLedger, filters });
      const counts = await processEvents(page.events ?? [], { store, index, passphrase, getEnvelope, concurrency: config.txConcurrency });
      if (page.cursor) {
        cursor = page.cursor;
        store.setState("cursor", cursor);
      }
      if (page.latestLedger) store.setState("latestLedger", page.latestLedger);
      store.setState("updatedAt", new Date().toISOString());
      if (counts.events) {
        log.info(`[indexer] ${counts.events} events -> ${counts.payments} agent payments, ${counts.channels} channel events, ${counts.flows} corridor flows` +
          (counts.txErrors ? ` (${counts.txErrors} tx lookups failed)` : ""));
      }
      // A full page means more history to catch up on; otherwise wait for new ledgers.
      if ((page.events?.length ?? 0) < 1000) await sleep(config.pollMs, signal);
    } catch (e) {
      log.error(`[indexer] ${e.message}`);
      await sleep(config.pollMs * 2, signal);
    }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
