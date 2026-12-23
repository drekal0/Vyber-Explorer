import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { ChannelEvent, ChannelEventKind, RpcEvent, TokenEvent, TokenEventKind } from "./types.js";

const TOKEN_KINDS = new Set<TokenEventKind>(["transfer", "mint", "burn", "clawback"]);
const CHANNEL_KINDS = new Set<ChannelEventKind>(["open", "close", "withdraw", "refund"]);

function parseScVal(b64: string): xdr.ScVal {
  return xdr.ScVal.fromXdr(b64, "base64");
}

function symbolOf(v: xdr.ScVal): string | undefined {
  return v.type === "scvSymbol" ? v.sym.toString() : undefined;
}

function addressOf(v: xdr.ScVal): string | undefined {
  return v.type === "scvAddress" ? Address.fromScAddress(v.address).toString() : undefined;
}

function stringOf(v: xdr.ScVal): string | undefined {
  return v.type === "scvString" ? v.str.toString() : undefined;
}

/** Read an i128 amount, or the `amount` field of a map (CAP-67 muxed form). */
function amountOf(v: xdr.ScVal): { amount: bigint; toMuxedId?: string } | undefined {
  const t = v.type;
  if (t === "scvI128" || t === "scvU64" || t === "scvI64" || t === "scvU128") {
    return { amount: BigInt(scValToNative(v)) };
  }
  if (t === "scvMap") {
    const native = scValToNative(v) as Record<string, unknown>;
    if (native.amount === undefined) return undefined;
    const muxed = native.to_muxed_id;
    return {
      amount: BigInt(native.amount as bigint),
      toMuxedId: muxed === undefined || muxed === null ? undefined : String(muxed),
    };
  }
  return undefined;
}

/**
 * Decode a SEP-41 token event (transfer, mint, burn, clawback) from a Stellar
 * Asset Contract or any SEP-41 token. Returns null for anything else.
 *
 * Handles both topic layouts in use:
 * - transfer: [sym, from, to, asset?]
 * - mint:     [sym, to, asset?]        (CAP-67)  or [sym, admin, to, asset?] (older)
 * - burn / clawback: [sym, from, asset?]          or [sym, admin, from, asset?] (older clawback)
 */
export function decodeTokenEvent(event: RpcEvent): TokenEvent | null {
  if (event.type !== "contract" || event.inSuccessfulContractCall === false) return null;
  if (!event.topic?.length) return null;
  let topics: xdr.ScVal[];
  try {
    topics = event.topic.map(parseScVal);
  } catch {
    return null;
  }
  const kind = symbolOf(topics[0]) as TokenEventKind | undefined;
  if (!kind || !TOKEN_KINDS.has(kind)) return null;

  const addrs: string[] = [];
  let asset: string | undefined;
  for (const t of topics.slice(1)) {
    const a = addressOf(t);
    if (a) addrs.push(a);
    else asset = stringOf(t) ?? asset;
  }

  let value;
  try {
    value = amountOf(parseScVal(event.value));
  } catch {
    return null;
  }
  if (!value) return null;

  const base = {
    kind,
    contractId: event.contractId,
    amount: value.amount,
    asset,
    toMuxedId: value.toMuxedId,
    txHash: event.txHash,
    ledger: event.ledger,
    closedAt: event.ledgerClosedAt,
    eventId: event.id,
  };

  switch (kind) {
    case "transfer":
      if (addrs.length < 2) return null;
      return { ...base, from: addrs[0], to: addrs[1] };
    case "mint":
      if (addrs.length < 1) return null;
      return { ...base, to: addrs[addrs.length - 1] };
    case "burn":
    case "clawback":
      if (addrs.length < 1) return null;
      return { ...base, from: addrs[addrs.length - 1] };
  }
}

/**
 * Decode an MPP one-way payment-channel event (open, close, withdraw, refund).
 * Matches the shapes emitted by stellar-experimental/one-way-channel and read by @stellar/mpp.
 * Returns null when the event is not a channel event.
 */
export function decodeChannelEvent(event: RpcEvent): ChannelEvent | null {
  if (event.type !== "contract" || !event.topic?.length) return null;
  let kind: ChannelEventKind | undefined;
  let data: Record<string, unknown>;
  try {
    kind = symbolOf(parseScVal(event.topic[0])) as ChannelEventKind | undefined;
    if (!kind || !CHANNEL_KINDS.has(kind)) return null;
    const native = scValToNative(parseScVal(event.value));
    if (typeof native !== "object" || native === null || Array.isArray(native)) return null;
    data = native as Record<string, unknown>;
  } catch {
    return null;
  }

  const base = {
    id: event.id,
    kind,
    channel: event.contractId,
    txHash: event.txHash,
    ledger: event.ledger,
    closedAt: event.ledgerClosedAt,
  };
  const str = (k: string) => (data[k] === undefined ? undefined : String(data[k]));

  switch (kind) {
    case "open":
      if (data.from === undefined || data.to === undefined || data.amount === undefined) return null;
      return { ...base, from: str("from"), to: str("to"), token: str("token"), amount: str("amount") };
    case "close":
      if (data.effective_at_ledger === undefined) return null;
      return { ...base, effectiveAtLedger: Number(data.effective_at_ledger) };
    case "withdraw":
      if (data.to === undefined || data.amount === undefined) return null;
      return { ...base, to: str("to"), amount: str("amount") };
    case "refund":
      if (data.from === undefined || data.amount === undefined) return null;
      return { ...base, from: str("from"), amount: str("amount") };
  }
}
