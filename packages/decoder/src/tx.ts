import { Address, FeeBumpTransaction, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { OpInfo, TxInfo } from "./types.js";

function memoText(tx: Transaction): string | undefined {
  const m = tx.memo;
  if (!m || m.type === "none") return undefined;
  const v = m.value as unknown;
  if (v === null || v === undefined) return undefined;
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  return String(v);
}

/**
 * Addresses that signed Soroban auth entries. Covers all credential kinds,
 * including V2 and Protocol 27 delegated-auth credentials.
 */
export function authAddresses(auth: xdr.SorobanAuthorizationEntry[] | undefined): string[] {
  const out: string[] = [];
  for (const entry of auth ?? []) {
    const c = entry.credentials;
    let creds: xdr.SorobanAddressCredentials | undefined;
    if (c.type === "sorobanCredentialsAddress") creds = c.address;
    else if (c.type === "sorobanCredentialsAddressV2") creds = c.addressV2;
    else if (c.type === "sorobanCredentialsAddressWithDelegates") creds = c.addressWithDelegates.addressCredentials;
    if (creds) out.push(Address.fromScAddress(creds.address).toString());
  }
  return out;
}

function inspectOp(op: Transaction["operations"][number]): OpInfo {
  const info: OpInfo = { type: op.type, source: op.source };
  if (op.type === "invokeHostFunction") {
    const fn = op.func;
    if (fn.type === "hostFunctionTypeInvokeContract") {
      info.contractId = Address.fromScAddress(fn.invokeContract.contractAddress).toString();
      info.functionName = fn.invokeContract.functionName.toString();
    }
    info.authAddresses = authAddresses(op.auth);
  }
  return info;
}

/**
 * Read the parts of a transaction envelope that matter for classifying payments:
 * who submitted it, who paid the fee, and which contract functions it invoked.
 */
export function inspectEnvelope(envelopeXdr: string, networkPassphrase: string, txHash: string): TxInfo {
  const parsed = TransactionBuilder.fromXDR(envelopeXdr, networkPassphrase);
  if (parsed instanceof FeeBumpTransaction) {
    const inner = parsed.innerTransaction;
    return {
      txHash,
      source: inner.source,
      feeSource: parsed.feeSource,
      feeBump: true,
      memo: memoText(inner),
      operations: inner.operations.map(inspectOp),
    };
  }
  const tx = parsed as Transaction;
  return {
    txHash,
    source: tx.source,
    feeSource: tx.source,
    feeBump: false,
    memo: memoText(tx),
    operations: tx.operations.map(inspectOp),
  };
}
