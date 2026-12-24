// Generates clearly labelled DEMO data by building real signed transactions and events,
// then feeding them through the same pipeline the live indexer uses.
// Nothing here touches the network and none of it is real activity.
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { PASSPHRASES, indexRegistry, resolveRegistry } from "vyber-decoder";
import {
  channelEvent,
  mintBurnEvent,
  selfPaidTransferTx,
  sponsoredTransferTx,
  transferEvent,
} from "../../../packages/decoder/test/fixtures.js";
import { processEvents, processTransactions } from "./pipeline.js";

const PASSPHRASE = PASSPHRASES.pubnet;

/** Small deterministic random generator so the demo looks the same on every run. */
function rng(seed = 402) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

export function buildDemoRegistry(base) {
  const x402Facilitator = Keypair.random();
  const mppFeePayer = Keypair.random();
  const ngnIssuer = Keypair.random();
  const anchors = [
    { name: "Demo Anchor Lagos", country: "NG", currency: "NGN", accounts: [Keypair.random().publicKey(), ngnIssuer.publicKey()] },
    { name: "Demo Anchor Nairobi", country: "KE", currency: "KES", accounts: [Keypair.random().publicKey()] },
    { name: "Demo Anchor Accra", country: "GH", currency: "GHS", accounts: [Keypair.random().publicKey()] },
  ].map((a) => ({ ...a, network: "pubnet", source: "demo" }));

  const registry = {
    ...base,
    assets: [
      ...base.assets.filter((a) => a.kind === "stablecoin"),
      { code: "DNGN", issuer: ngnIssuer.publicKey(), label: "DNGN (demo naira)", kind: "local-currency", anchor: "Demo Anchor Lagos" },
    ],
    facilitators: [
      { name: "Demo x402 Facilitator", protocol: "x402", network: "pubnet", accounts: [x402Facilitator.publicKey()], source: "demo" },
      { name: "Demo MPP Fee Payer", protocol: "mpp-charge", network: "pubnet", accounts: [mppFeePayer.publicKey()], source: "demo" },
    ],
    anchors,
  };
  return { registry, keys: { x402Facilitator, mppFeePayer, unknownFacilitator: Keypair.random() } };
}

export async function seedDemo(store, baseRegistry, { days = 21, log = console } = {}) {
  const rand = rng();
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const { registry, keys } = buildDemoRegistry(baseRegistry);
  const resolved = resolveRegistry(registry, "pubnet");
  const index = indexRegistry(resolved, "pubnet");
  const contractOf = (code) => resolved.assets.find((a) => a.code === code).contracts.pubnet;
  const assetStr = (code) => {
    const a = resolved.assets.find((x) => x.code === code);
    return `${a.code}:${a.issuer}`;
  };

  // Agents (payers) and paid APIs (payees) with a price list.
  const agents = Array.from({ length: 40 }, () => Keypair.random());
  const apis = [
    { name: "fx-rates", price: 100000 },
    { name: "crop-prices", price: 250000 },
    { name: "weather", price: 50000 },
    { name: "llm-inference", price: 20000 },
    { name: "kyb-lookup", price: 1500000 },
    { name: "news-search", price: 80000 },
    { name: "geo-routing", price: 120000 },
    { name: "translate-yoruba", price: 300000 },
  ].map((a) => ({ ...a, account: Keypair.random().publicKey() }));

  const txs = [];
  let corridorUsers_;
  const events = [];
  const now = Date.now();
  let ledger = 60_000_000;
  const at = (dayOffset) => {
    ledger += 1 + Math.floor(rand() * 40);
    const t = now - dayOffset * 86400000 - Math.floor(rand() * 86400000);
    return { ledger, closedAt: new Date(t).toISOString().replace(/\.\d+Z$/, "Z") };
  };

  for (let d = days - 1; d >= 0; d--) {
    // Agent payments grow over the period.
    const count = Math.round(20 + (days - d) * 3.5 + rand() * 15);
    for (let i = 0; i < count; i++) {
      const api = pick(apis);
      const payer = pick(agents);
      const asset = rand() < 0.82 ? "USDC" : pick(["EURC", "USDT0"]);
      const r = rand();
      const facilitator = r < 0.6 ? keys.x402Facilitator : r < 0.9 ? keys.mppFeePayer : keys.unknownFacilitator;
      const amount = Math.round(api.price * (0.8 + rand() * 0.4));
      const { envelope, hash } = await sponsoredTransferTx({ payer, payee: api.account, amount, facilitator, contractId: contractOf(asset) });
      const t = at(d);
      txs.push({ status: "SUCCESS", txHash: hash, ledger: t.ledger, closedAt: t.closedAt, envelopeXdr: envelope });
    }

    // Ordinary self-paid transfers: the decoder must ignore these.
    for (let i = 0; i < 10; i++) {
      const payer = pick(agents);
      const { envelope, hash } = selfPaidTransferTx({ payer, payee: Keypair.random().publicKey(), amount: 50000000, contractId: contractOf("USDC") });
      const t = at(d);
      txs.push({ status: "SUCCESS", txHash: hash, ledger: t.ledger, closedAt: t.closedAt, envelopeXdr: envelope });
    }

    // Corridor flows through the demo anchors.
    const corridorUsers = corridorUsers_ ??= Array.from({ length: 220 }, () => Keypair.random().publicKey());
    for (const anchor of resolved.anchors) {
      const weight = anchor.country === "NG" ? 14 : anchor.country === "KE" ? 9 : 5;
      const flows = Math.round(weight + rand() * weight);
      for (let i = 0; i < flows; i++) {
        const user = pick(corridorUsers);
        const amount = Math.round((20 + rand() * 480) * 1e7);
        const off = rand() < 0.62;
        events.push(transferEvent({
          from: off ? user : anchor.accounts[0],
          to: off ? anchor.accounts[0] : user,
          amount, txHash: `demo-${anchor.country}-${d}-${i}`, contractId: contractOf("USDC"), asset: assetStr("USDC"), ...at(d),
        }));
      }
    }
    for (let i = 0; i < 4; i++) {
      const user = Keypair.random().publicKey();
      const kind = rand() < 0.55 ? "mint" : "burn";
      events.push(mintBurnEvent({ kind, account: user, amount: Math.round((15000 + rand() * 600000) * 1e7), txHash: `demo-ngn-${d}-${i}`, contractId: contractOf("DNGN"), asset: assetStr("DNGN"), ...at(d) }));
    }
  }

  // A few MPP payment channels opening, streaming off-chain, then settling.
  for (let c = 0; c < 6; c++) {
    const channel = new Asset(`CH${c}`, Keypair.random().publicKey()).contractId(PASSPHRASE);
    const from = pick(agents).publicKey();
    const to = pick(apis).account;
    const deposit = BigInt(Math.round((5 + rand() * 45) * 1e7));
    const openDay = Math.floor(rand() * (days - 3)) + 3;
    events.push(channelEvent({ kind: "open", channel, txHash: `demo-ch-open-${c}`, data: { from, to, token: contractOf("USDC"), amount: deposit, commitment_key: Buffer.alloc(32), refund_waiting_period: 17280 }, ...at(openDay) }));
    if (c % 2 === 0) {
      const used = (deposit * BigInt(40 + Math.floor(rand() * 55))) / 100n;
      const t = at(openDay - 2);
      events.push(channelEvent({ kind: "withdraw", channel, txHash: `demo-ch-wd-${c}`, data: { to, amount: used }, ...t }));
      events.push(channelEvent({ kind: "close", channel, txHash: `demo-ch-close-${c}`, data: { effective_at_ledger: t.ledger + 17280 }, ...at(openDay - 2) }));
    }
  }

  // Ledger order and time order must agree: hand out the generated times in ledger order.
  const all = [...events.map((e) => ({ e, ledger: e.ledger, closedAt: e.ledgerClosedAt })), ...txs.map((t) => ({ t, ledger: t.ledger, closedAt: t.closedAt }))];
  all.sort((a, b) => a.ledger - b.ledger);
  const times = all.map((x) => x.closedAt).sort();
  all.forEach((x, i) => {
    if (x.e) x.e.ledgerClosedAt = times[i];
    else x.t.createdAt = String(Math.floor(Date.parse(times[i]) / 1000));
  });
  events.sort((a, b) => a.ledger - b.ledger);
  txs.sort((a, b) => a.ledger - b.ledger);
  const ev = processEvents(events, { store, index });
  const tx = processTransactions(txs, { store, index, passphrase: PASSPHRASE });
  const counts = { events: events.length + txs.length, payments: tx.payments, unattributed: tx.unattributed, channels: ev.channels, flows: ev.flows };
  store.setState("latestLedger", ledger);
  store.setState("updatedAt", new Date().toISOString());
  log.info(`[demo] generated ${counts.events} events -> ${counts.payments} agent payments, ${counts.channels} channel events, ${counts.flows} corridor flows`);
  return { resolved, counts };
}
