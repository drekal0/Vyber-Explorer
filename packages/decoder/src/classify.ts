import type { RegistryIndex } from "./registry.js";
import type { AgentPayment, CorridorFlow, TokenEvent, TxInfo } from "./types.js";

const DECIMALS = 7;

/** Format a raw 7-decimal integer amount as a decimal string, e.g. 1500000n -> "0.15". */
export function formatAmount(raw: bigint, decimals = DECIMALS): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/**
 * Is this transfer a sponsored SEP-41 transfer, the on-chain shape of x402 and MPP charge payments?
 *
 * Both protocols settle the same way: the payer signs only a Soroban auth entry for
 * `token.transfer(payer, payee, amount)`, and a facilitator (x402) or fee payer (MPP)
 * rebuilds the transaction with its own account as source and submits it.
 * So we require:
 * - the transaction has exactly one operation, an invokeHostFunction of `transfer` on this token contract;
 * - the payer signed an auth entry for it;
 * - the transaction source is not the payer.
 */
export function isSponsoredTransfer(event: TokenEvent, tx: TxInfo): boolean {
  if (event.kind !== "transfer" || !event.from) return false;
  if (tx.operations.length !== 1) return false;
  const op = tx.operations[0];
  if (op.type !== "invokeHostFunction" || op.functionName !== "transfer") return false;
  if (op.contractId !== event.contractId) return false;
  if (tx.source === event.from) return false;
  return (op.authAddresses ?? []).includes(event.from);
}

export interface ClassifyOptions {
  /** Count transfers of any token, not only registry stablecoins. Default false. */
  anyAsset?: boolean;
}

/**
 * Turn a token transfer plus its transaction into an agent payment record, or null.
 * Payments whose submitter matches a registry facilitator get that facilitator's protocol;
 * all other sponsored transfers are kept as "sponsored-unattributed" so nothing is hidden.
 */
export function classifyAgentPayment(
  event: TokenEvent,
  tx: TxInfo,
  index: RegistryIndex,
  opts: ClassifyOptions = {},
): AgentPayment | null {
  const asset = index.assetByContract.get(event.contractId);
  if (!asset && !opts.anyAsset) return null;
  if (!isSponsoredTransfer(event, tx)) return null;

  const facilitator = index.facilitatorByAccount.get(tx.source) ?? index.facilitatorByAccount.get(tx.feeSource);
  return {
    id: event.eventId,
    txHash: event.txHash,
    ledger: event.ledger,
    closedAt: event.closedAt,
    protocol: facilitator?.protocol ?? "sponsored-unattributed",
    facilitator: facilitator?.name,
    submitter: tx.source,
    payer: event.from!,
    payee: event.to!,
    asset: asset?.label ?? event.asset ?? event.contractId,
    assetContract: event.contractId,
    amount: event.amount.toString(),
    amountDecimal: formatAmount(event.amount),
  };
}

/**
 * Turn a token event into an African corridor flow, or null.
 * - stablecoin sent to an anchor account   -> off-ramp (crypto out to local money)
 * - stablecoin sent from an anchor account -> on-ramp  (local money in to crypto)
 * - local-currency token minted / burned   -> local-mint / local-burn
 * - local-currency token sent to / from the anchor's own account -> local-to-anchor / local-from-anchor
 * Transfers between two accounts of the same anchor are internal and skipped.
 */
export function classifyCorridorFlow(event: TokenEvent, index: RegistryIndex): CorridorFlow | null {
  const asset = index.assetByContract.get(event.contractId);
  if (!asset) return null;

  const base = {
    id: event.eventId,
    txHash: event.txHash,
    ledger: event.ledger,
    closedAt: event.closedAt,
    asset: asset.label,
    assetContract: event.contractId,
    amount: event.amount.toString(),
    amountDecimal: formatAmount(event.amount),
  };

  if (asset.kind === "local-currency") {
    const anchor = asset.anchor ? index.anchorByName.get(asset.anchor) : undefined;
    if (!anchor) return null;
    const own = (a?: string) => a !== undefined && index.anchorByAccount.get(a)?.name === anchor.name;
    if (event.kind === "transfer") {
      // Anchors often hand out and take back their token from a distribution account.
      if (own(event.to) === own(event.from)) return null;
      const toAnchor = own(event.to);
      return {
        ...base, anchor: anchor.name, country: anchor.country, currency: anchor.currency,
        direction: toAnchor ? "local-to-anchor" : "local-from-anchor",
        counterparty: toAnchor ? event.from : event.to,
      };
    }
    // Minting to, or burning from, the anchor's own account is treasury activity, not a customer flow.
    if (own(event.kind === "mint" ? event.to : event.from)) return null;
    if (event.kind === "mint") {
      return { ...base, anchor: anchor.name, country: anchor.country, currency: anchor.currency, direction: "local-mint", counterparty: event.to };
    }
    if (event.kind === "burn") {
      return { ...base, anchor: anchor.name, country: anchor.country, currency: anchor.currency, direction: "local-burn", counterparty: event.from };
    }
    return null;
  }

  if (event.kind !== "transfer") return null;
  const toAnchor = event.to ? index.anchorByAccount.get(event.to) : undefined;
  const fromAnchor = event.from ? index.anchorByAccount.get(event.from) : undefined;
  if (toAnchor && fromAnchor && toAnchor.name === fromAnchor.name) return null;
  if (toAnchor) {
    return { ...base, anchor: toAnchor.name, country: toAnchor.country, currency: toAnchor.currency, direction: "off-ramp", counterparty: event.from };
  }
  if (fromAnchor) {
    return { ...base, anchor: fromAnchor.name, country: fromAnchor.country, currency: fromAnchor.currency, direction: "on-ramp", counterparty: event.to };
  }
  return null;
}
