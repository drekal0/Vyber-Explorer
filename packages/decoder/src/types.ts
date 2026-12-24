/** A Stellar RPC `getEvents` event, as returned by the JSON-RPC API (XDR fields base64). */
export interface RpcEvent {
  type: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  id: string;
  txHash: string;
  topic: string[];
  value: string;
  inSuccessfulContractCall?: boolean;
  operationIndex?: number;
  transactionIndex?: number;
}

export type TokenEventKind = "transfer" | "mint" | "burn" | "clawback";

/** A decoded SEP-41 / Stellar Asset Contract token event. */
export interface TokenEvent {
  kind: TokenEventKind;
  contractId: string;
  /** Sender. Absent for mint. */
  from?: string;
  /** Receiver. Absent for burn and clawback. */
  to?: string;
  /** Raw integer amount in the token's smallest unit (7 decimals for Stellar assets). */
  amount: bigint;
  /** SEP-11 asset string ("native" or "CODE:ISSUER") when the event carries one. */
  asset?: string;
  /** Muxed id of the receiver, when present (CAP-67). */
  toMuxedId?: string;
  txHash: string;
  ledger: number;
  closedAt: string;
  eventId: string;
}

/** What we learn about a transaction from its envelope. */
export interface TxInfo {
  txHash: string;
  /** Inner transaction source account. */
  source: string;
  /** Account that paid the fee (fee-bump source, or the source itself). */
  feeSource: string;
  feeBump: boolean;
  memo?: string;
  operations: OpInfo[];
}

export interface OpInfo {
  type: string;
  /** Operation-level source override, if any. */
  source?: string;
  /** For invokeHostFunction calling a contract. */
  contractId?: string;
  functionName?: string;
  /** For invokeHostFunction: addresses that signed Soroban auth entries. */
  authAddresses?: string[];
  /** For a SEP-41 `transfer(from, to, amount)` call: its decoded arguments. */
  transferArgs?: { from: string; to: string; amount: bigint };
}

export type AgentProtocol = "x402" | "mpp-charge" | "sponsored-unattributed";

/** One agent payment: a sponsored SEP-41 transfer submitted by a facilitator. */
export interface AgentPayment {
  id: string;
  txHash: string;
  ledger: number;
  closedAt: string;
  protocol: AgentProtocol;
  /** Registry name of the facilitator / fee payer, if known. */
  facilitator?: string;
  /** Account that submitted (and usually paid for) the transaction. */
  submitter: string;
  payer: string;
  payee: string;
  asset: string;
  assetContract: string;
  amount: string;
  amountDecimal: string;
}

export type ChannelEventKind = "open" | "close" | "withdraw" | "refund";

/** One MPP one-way payment-channel event. */
export interface ChannelEvent {
  id: string;
  kind: ChannelEventKind;
  channel: string;
  txHash: string;
  ledger: number;
  closedAt: string;
  from?: string;
  to?: string;
  token?: string;
  amount?: string;
  effectiveAtLedger?: number;
}

export type CorridorDirection = "off-ramp" | "on-ramp" | "local-mint" | "local-burn" | "local-to-anchor" | "local-from-anchor";

/** One flow through an African anchor. */
export interface CorridorFlow {
  id: string;
  txHash: string;
  ledger: number;
  closedAt: string;
  anchor: string;
  country: string;
  currency: string;
  direction: CorridorDirection;
  counterparty?: string;
  asset: string;
  assetContract: string;
  amount: string;
  amountDecimal: string;
}

export interface RegistryAsset {
  code: string;
  issuer: string;
  /** Short label used in charts, e.g. "USDC". */
  label: string;
  kind: "stablecoin" | "local-currency";
  /** For local-currency assets: name of the anchor that issues it. */
  anchor?: string;
  /** SAC contract ids per network, filled in by `resolveRegistry`. */
  contracts?: Partial<Record<NetworkName, string>>;
}

export interface RegistryFacilitator {
  name: string;
  /** Protocol this account settles for. */
  protocol: "x402" | "mpp-charge";
  network: NetworkName;
  /** Submitter / fee-payer accounts used by this facilitator. */
  accounts: string[];
  source: string;
}

export interface RegistryAnchor {
  name: string;
  country: string;
  currency: string;
  network: NetworkName;
  /** Home domain whose stellar.toml lists ACCOUNTS and CURRENCIES. */
  homeDomain?: string;
  /** Accounts used for deposits and withdrawals. */
  accounts: string[];
  source: string;
}

export interface Registry {
  version: number;
  assets: RegistryAsset[];
  facilitators: RegistryFacilitator[];
  anchors: RegistryAnchor[];
}

export type NetworkName = "pubnet" | "testnet";
