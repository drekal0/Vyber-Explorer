import { test } from "node:test";
import assert from "node:assert/strict";
import { Asset, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import {
  classifyAgentPayment,
  classifyCorridorFlow,
  decodeChannelEvent,
  decodeTokenEvent,
  expandAnchorsFromToml,
  formatAmount,
  indexRegistry,
  inspectEnvelope,
  parseStellarToml,
  transferFromTx,
} from "../dist/index.js";
import {
  PASSPHRASE,
  USDC_CONTRACT,
  USDC_ISSUER,
  channelEvent,
  kp,
  mintBurnEvent,
  selfPaidTransferTx,
  sponsoredTransferTx,
  transferEvent,
} from "./fixtures.js";

const baseRegistry = () => ({
  version: 1,
  assets: [{ code: "USDC", issuer: USDC_ISSUER, label: "USDC", kind: "stablecoin" }],
  facilitators: [],
  anchors: [],
});

test("formatAmount handles 7 decimals", () => {
  assert.equal(formatAmount(1500000n), "0.15");
  assert.equal(formatAmount(10000000n), "1");
  assert.equal(formatAmount(1n), "0.0000001");
  assert.equal(formatAmount(0n), "0");
});

test("decodes a SAC transfer event", () => {
  const payer = kp().publicKey();
  const payee = kp().publicKey();
  const ev = decodeTokenEvent(transferEvent({ from: payer, to: payee, amount: 1500000, txHash: "aa" }));
  assert.equal(ev.kind, "transfer");
  assert.equal(ev.from, payer);
  assert.equal(ev.to, payee);
  assert.equal(ev.amount, 1500000n);
  assert.equal(ev.asset, `USDC:${USDC_ISSUER}`);
  assert.equal(ev.contractId, USDC_CONTRACT);
});

test("decodes the CAP-67 muxed transfer value (map with amount and to_muxed_id)", () => {
  const value = nativeToScVal({ amount: 2500000n, to_muxed_id: 42n }, { type: { amount: ["symbol", "i128"], to_muxed_id: ["symbol", "u64"] } }).toXDR("base64");
  const ev = decodeTokenEvent(transferEvent({ from: kp().publicKey(), to: kp().publicKey(), txHash: "bb", value }));
  assert.equal(ev.amount, 2500000n);
  assert.equal(ev.toMuxedId, "42");
});

test("ignores events from failed contract calls and non-token topics", () => {
  const e = transferEvent({ from: kp().publicKey(), to: kp().publicKey(), amount: 1, txHash: "cc" });
  assert.equal(decodeTokenEvent({ ...e, inSuccessfulContractCall: false }), null);
  assert.equal(decodeTokenEvent(channelEvent({ kind: "close", channel: USDC_CONTRACT, data: { effective_at_ledger: 5 }, txHash: "dd" })), null);
});

test("sponsored transfer is classified as an agent payment, attributed to a registry facilitator", async () => {
  const payer = kp();
  const payee = kp().publicKey();
  const facilitator = kp();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee, amount: 1000000, facilitator });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  assert.equal(tx.source, facilitator.publicKey());
  assert.deepEqual(tx.operations[0].authAddresses, [payer.publicKey()]);

  const ev = decodeTokenEvent(transferEvent({ from: payer.publicKey(), to: payee, amount: 1000000, txHash: hash }));
  const reg = baseRegistry();
  reg.facilitators.push({ name: "Test Facilitator", protocol: "x402", network: "pubnet", accounts: [facilitator.publicKey()], source: "test" });
  const p = classifyAgentPayment(ev, tx, indexRegistry(reg, "pubnet"));
  assert.equal(p.protocol, "x402");
  assert.equal(p.facilitator, "Test Facilitator");
  assert.equal(p.payer, payer.publicKey());
  assert.equal(p.payee, payee);
  assert.equal(p.amountDecimal, "0.1");
  assert.equal(p.asset, "USDC");
});

test("unknown facilitator is kept as sponsored-unattributed", async () => {
  const payer = kp();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee: kp().publicKey(), amount: 5, facilitator: kp() });
  const ev = decodeTokenEvent(transferEvent({ from: payer.publicKey(), to: kp().publicKey(), amount: 5, txHash: hash }));
  const p = classifyAgentPayment(ev, inspectEnvelope(envelope, PASSPHRASE, hash), indexRegistry(baseRegistry(), "pubnet"));
  assert.equal(p.protocol, "sponsored-unattributed");
  assert.equal(p.facilitator, undefined);
});

test("fee-bumped settlement is matched by the fee-bump account", async () => {
  const payer = kp();
  const feeBumper = kp();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee: kp().publicKey(), amount: 7, facilitator: kp(), feeBumper });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  assert.equal(tx.feeBump, true);
  assert.equal(tx.feeSource, feeBumper.publicKey());
  const reg = baseRegistry();
  reg.facilitators.push({ name: "Bumper", protocol: "mpp-charge", network: "pubnet", accounts: [feeBumper.publicKey()], source: "test" });
  const ev = decodeTokenEvent(transferEvent({ from: payer.publicKey(), to: kp().publicKey(), amount: 7, txHash: hash }));
  assert.equal(classifyAgentPayment(ev, tx, indexRegistry(reg, "pubnet")).protocol, "mpp-charge");
});

test("V2 (address-bound) auth credentials are recognised", async () => {
  const payer = kp();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee: kp().publicKey(), amount: 3, facilitator: kp(), authV2: true });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  assert.deepEqual(tx.operations[0].authAddresses, [payer.publicKey()]);
});

test("a self-paid transfer is not an agent payment", () => {
  const payer = kp();
  const { envelope, hash } = selfPaidTransferTx({ payer, payee: kp().publicKey(), amount: 9 });
  const ev = decodeTokenEvent(transferEvent({ from: payer.publicKey(), to: kp().publicKey(), amount: 9, txHash: hash }));
  assert.equal(classifyAgentPayment(ev, inspectEnvelope(envelope, PASSPHRASE, hash), indexRegistry(baseRegistry(), "pubnet")), null);
});

test("transfers of tokens outside the registry are skipped unless anyAsset is set", async () => {
  const payer = kp();
  const other = new Asset("ABC", Keypair.random().publicKey()).contractId(PASSPHRASE);
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee: kp().publicKey(), amount: 3, facilitator: kp(), contractId: other });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  const ev = decodeTokenEvent(transferEvent({ from: payer.publicKey(), to: kp().publicKey(), amount: 3, txHash: hash, contractId: other, asset: "ABC:x" }));
  const idx = indexRegistry(baseRegistry(), "pubnet");
  assert.equal(classifyAgentPayment(ev, tx, idx), null);
  assert.equal(classifyAgentPayment(ev, tx, idx, { anyAsset: true }).protocol, "sponsored-unattributed");
});

test("decodes MPP channel events", () => {
  const ch = USDC_CONTRACT;
  const from = kp().publicKey();
  const to = kp().publicKey();
  const open = decodeChannelEvent(channelEvent({ kind: "open", channel: ch, txHash: "o", data: { from, to, token: USDC_CONTRACT, amount: 50000000n, commitment_key: Buffer.alloc(32), refund_waiting_period: 100 } }));
  assert.equal(open.kind, "open");
  assert.equal(open.from, from);
  assert.equal(open.amount, "50000000");
  const close = decodeChannelEvent(channelEvent({ kind: "close", channel: ch, txHash: "c", data: { effective_at_ledger: 60000500 } }));
  assert.equal(close.effectiveAtLedger, 60000500);
  const w = decodeChannelEvent(channelEvent({ kind: "withdraw", channel: ch, txHash: "w", data: { to, amount: 30000000n } }));
  assert.equal(w.to, to);
  assert.equal(decodeChannelEvent(channelEvent({ kind: "open", channel: ch, txHash: "x", data: { nope: 1 } })), null);
});

test("corridor: stablecoin to an anchor is an off-ramp, from an anchor is an on-ramp", () => {
  const anchorAcct = kp().publicKey();
  const user = kp().publicKey();
  const reg = baseRegistry();
  reg.anchors.push({ name: "Test Anchor NG", country: "NG", currency: "NGN", network: "pubnet", accounts: [anchorAcct], source: "test" });
  const idx = indexRegistry(reg, "pubnet");
  const off = classifyCorridorFlow(decodeTokenEvent(transferEvent({ from: user, to: anchorAcct, amount: 200000000, txHash: "t1" })), idx);
  assert.equal(off.direction, "off-ramp");
  assert.equal(off.country, "NG");
  assert.equal(off.amountDecimal, "20");
  const on = classifyCorridorFlow(decodeTokenEvent(transferEvent({ from: anchorAcct, to: user, amount: 1, txHash: "t2" })), idx);
  assert.equal(on.direction, "on-ramp");
  assert.equal(classifyCorridorFlow(decodeTokenEvent(transferEvent({ from: user, to: kp().publicKey(), amount: 1, txHash: "t3" })), idx), null);
});

test("corridor: local-currency mint and burn", () => {
  const issuer = Keypair.random().publicKey();
  const ngn = new Asset("NGNX", issuer);
  const reg = baseRegistry();
  reg.assets.push({ code: "NGNX", issuer, label: "NGNX", kind: "local-currency", anchor: "Test Anchor NG" });
  reg.anchors.push({ name: "Test Anchor NG", country: "NG", currency: "NGN", network: "pubnet", accounts: [], source: "test" });
  const idx = indexRegistry(reg, "pubnet");
  const contractId = ngn.contractId(PASSPHRASE);
  const user = kp().publicKey();
  const mint = classifyCorridorFlow(decodeTokenEvent(mintBurnEvent({ kind: "mint", account: user, amount: 10, txHash: "m", contractId, asset: `NGNX:${issuer}` })), idx);
  assert.equal(mint.direction, "local-mint");
  assert.equal(mint.counterparty, user);
  const burn = classifyCorridorFlow(decodeTokenEvent(mintBurnEvent({ kind: "burn", account: user, amount: 10, txHash: "b", contractId, asset: `NGNX:${issuer}` })), idx);
  assert.equal(burn.direction, "local-burn");
});

test("parses ACCOUNTS and CURRENCIES from a stellar.toml", () => {
  const a = Keypair.random().publicKey();
  const b = Keypair.random().publicKey();
  const toml = `# example\nVERSION="2.0.0"\nACCOUNTS=[\n "${a}",\n "${b}" # ops\n]\n\n[DOCUMENTATION]\nORG_NAME="X"\n\n[[CURRENCIES]]\ncode="NGNX"\nissuer="${a}"\n\n[[CURRENCIES]]\ncode="USDC"\nissuer="${USDC_ISSUER}"\n`;
  const parsed = parseStellarToml(toml);
  assert.deepEqual(parsed.accounts, [a, b]);
  assert.deepEqual(parsed.currencies, [{ code: "NGNX", issuer: a }, { code: "USDC", issuer: USDC_ISSUER }]);
});

test("expandAnchorsFromToml adds published accounts and the local currency asset", async () => {
  const a = Keypair.random().publicKey();
  const toml = `ACCOUNTS=["${a}"]\n[[CURRENCIES]]\ncode="NGN"\nissuer="${a}"\n`;
  const fetchImpl = async (url) => {
    assert.equal(url, "https://anchor.example/.well-known/stellar.toml");
    return new Response(toml);
  };
  const reg = baseRegistry();
  reg.anchors.push({ name: "A", country: "NG", currency: "NGN", network: "pubnet", homeDomain: "anchor.example", accounts: [], source: "test" });
  const { registry, errors } = await expandAnchorsFromToml(reg, { fetchImpl });
  assert.deepEqual(errors, []);
  assert.deepEqual(registry.anchors[0].accounts, [a]);
  assert.equal(registry.assets.find((x) => x.code === "NGN").anchor, "A");
});

test("transferFromTx reads a sponsored transfer straight from the envelope", async () => {
  const payer = kp();
  const payee = kp().publicKey();
  const facilitator = kp();
  const { envelope, hash } = await sponsoredTransferTx({ payer, payee, amount: 2500000, facilitator });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  assert.deepEqual(tx.operations[0].transferArgs, { from: payer.publicKey(), to: payee, amount: 2500000n });
  const t = transferFromTx(tx, { ledger: 66000000, closedAt: "2026-12-24T01:00:00Z" });
  assert.equal(t.contractId, USDC_CONTRACT);
  assert.equal(t.eventId, `${hash}:0`);
  const p = classifyAgentPayment(t, tx, indexRegistry(baseRegistry(), "pubnet"));
  assert.equal(p.payer, payer.publicKey());
  assert.equal(p.amountDecimal, "0.25");
  assert.equal(p.ledger, 66000000);
});

test("transferFromTx on a self-paid transfer gives a transfer that is not an agent payment", () => {
  const payer = kp();
  const { envelope, hash } = selfPaidTransferTx({ payer, payee: kp().publicKey(), amount: 9 });
  const tx = inspectEnvelope(envelope, PASSPHRASE, hash);
  const t = transferFromTx(tx, { ledger: 1, closedAt: "2026-12-24T01:00:00Z" });
  assert.ok(t);
  assert.equal(classifyAgentPayment(t, tx, indexRegistry(baseRegistry(), "pubnet")), null);
});

test("corridor: local-currency transfers with the anchor count, its internal moves do not", () => {
  const issuer = kp().publicKey();
  const dist = kp().publicKey();
  const user = kp().publicKey();
  const reg = baseRegistry();
  reg.assets.push({ code: "NGNX", issuer, label: "NGNX", kind: "local-currency", anchor: "A" });
  reg.anchors.push({ name: "A", country: "NG", currency: "NGN", network: "pubnet", accounts: [issuer, dist], source: "test" });
  const idx = indexRegistry(reg, "pubnet");
  const contractId = new Asset("NGNX", issuer).contractId(PASSPHRASE);
  const asset = `NGNX:${issuer}`;
  const t = (from, to) => classifyCorridorFlow(decodeTokenEvent(transferEvent({ from, to, amount: 10, txHash: "z", contractId, asset })), idx);
  assert.equal(t(user, dist).direction, "local-to-anchor");
  assert.equal(t(dist, user).direction, "local-from-anchor");
  assert.equal(t(dist, user).counterparty, user);
  assert.equal(t(user, kp().publicKey()), null, "user-to-user transfers are not corridor flows");
  const mint = decodeTokenEvent(mintBurnEvent({ kind: "mint", account: dist, amount: 10, txHash: "m", contractId, asset }));
  assert.equal(classifyCorridorFlow(mint, idx), null, "minting to the anchor's own account is internal");
});
