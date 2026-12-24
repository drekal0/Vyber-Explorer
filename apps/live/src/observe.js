// Turns one RPC getTransactions record into the few facts a workshop needs.
import { Address, FeeBumpTransaction, Keypair, StrKey, TransactionBuilder, hash, xdr } from "@stellar/stellar-sdk";

/** Contract id created by an address + salt, computed the way the network does it. */
export function contractIdFromPreimage(preimage, networkPassphrase) {
  const id = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({ networkId: hash(Buffer.from(networkPassphrase)), contractIdPreimage: preimage }),
  );
  return StrKey.encodeContract(hash(id.toXDR()));
}

/** The most specific failure name in a transaction result, e.g. "invokeHostFunctionTrapped" or "txBadSeq". */
export function failureCode(resultXdr) {
  let r = xdr.TransactionResult.fromXdr(resultXdr, "base64").result;
  if (r.type === "txFeeBumpInnerFailed") r = r.innerResultPair.result.result;
  if (r.type !== "txFailed") return r.type;
  for (const op of r.results) {
    if (op.type !== "opInner") return op.type;
    const inner = Object.values(op.tr).find((v) => v && typeof v === "object" && typeof v.type === "string");
    if (inner && !/Success$/.test(inner.type)) return inner.type;
  }
  return "txFailed";
}

/**
 * Contract activity in one transaction: uploads, deployments and calls, successful or failed.
 * Returns [] for everything else (payments, trades and so on).
 */
export function observe(record, networkPassphrase) {
  const parsed = TransactionBuilder.fromXDR(record.envelopeXdr, networkPassphrase);
  const tx = parsed instanceof FeeBumpTransaction ? parsed.innerTransaction : parsed;
  const out = [];
  for (const op of tx.operations) {
    if (op.type !== "invokeHostFunction") continue;
    const o = { source: op.source ?? tx.source, txHash: record.txHash, ledger: record.ledger, at: Number(record.createdAt) * 1000, ok: record.status === "SUCCESS" };
    const fn = op.func;
    if (fn.type === "hostFunctionTypeUploadContractWasm") o.kind = "upload";
    else if (fn.type === "hostFunctionTypeInvokeContract") {
      o.kind = "invoke";
      o.contractId = Address.fromScAddress(fn.invokeContract.contractAddress).toString();
      o.functionName = fn.invokeContract.functionName.toString();
    } else {
      o.kind = "deploy";
      const args = fn.createContractV2 ?? fn.createContract;
      o.contractId = contractIdFromPreimage(args.contractIdPreimage, networkPassphrase);
    }
    if (!o.ok) {
      try {
        o.failure = failureCode(record.resultXdr);
      } catch {
        o.failure = "txFailed";
      }
    }
    out.push(o);
  }
  return out;
}

/** Ledger key of an account, for asking the RPC whether it exists. */
export function accountKey(address) {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() })).toXDR("base64");
}
