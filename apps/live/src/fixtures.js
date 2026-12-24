// Real, signed testnet-format transactions built locally, for tests and demo mode. Never submitted.
import { Account, Address, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { contractIdFromPreimage } from "./observe.js";

export const PASSPHRASE = Networks.TESTNET;
let n = 0;

function record(kp, op, { at = Date.now(), ledger = 1000 + n, fail } = {}) {
  const tx = new TransactionBuilder(new Account(kp.publicKey(), String(++n)), { fee: "100", networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(300).build();
  tx.sign(kp);
  const X = xdr;
  const result = !fail ? undefined : fail.startsWith("tx")
    ? X.TransactionResultResult[fail]()
    : X.TransactionResultResult.txFailed([X.OperationResult.opInner(X.OperationResultTr.invokeHostFunction(X.InvokeHostFunctionResult[fail]()))]);
  return {
    status: fail ? "FAILED" : "SUCCESS", txHash: Buffer.from(tx.hash()).toString("hex"), ledger, createdAt: Math.floor(at / 1000), envelopeXdr: tx.toXDR(),
    resultXdr: result && new X.TransactionResult({ feeCharged: 100n, result, ext: X.TransactionResultExt.v0() }).toXDR("base64"),
  };
}
export const upload = (kp, o) => record(kp, Operation.uploadContractWasm({ wasm: Buffer.from("0061736d01000000", "hex") }), o);
export function deploy(kp, o) {
  const op = Operation.createCustomContract({ address: new Address(kp.publicKey()), wasmHash: Buffer.alloc(32, 7), salt: Keypair.random().rawPublicKey() });
  const r = record(kp, op, o);
  const parsed = TransactionBuilder.fromXDR(r.envelopeXdr, PASSPHRASE).operations[0].func;
  return { ...r, contractId: contractIdFromPreimage(parsed.createContractV2.contractIdPreimage, PASSPHRASE) };
}
export const invoke = (kp, contract, o) => record(kp, Operation.invokeContractFunction({ contract, function: "increment", args: [nativeToScVal(3, { type: "u32" })] }), o);
export const payment = (kp, o) => record(kp, Operation.bumpSequence({ bumpTo: "5" }), o);
