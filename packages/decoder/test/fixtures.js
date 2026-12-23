// Builds real, signed Stellar transactions and RPC-shaped events for tests and the demo.
// Everything here is generated locally with fresh keypairs: no network calls, no real funds.
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  authorizeInvocation,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk";

export const PASSPHRASE = Networks.PUBLIC;
export const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
export const USDC = new Asset("USDC", USDC_ISSUER);
export const USDC_CONTRACT = USDC.contractId(PASSPHRASE);

const sym = (s) => nativeToScVal(s, { type: "symbol" }).toXDR("base64");
const addr = (a) => nativeToScVal(a, { type: "address" }).toXDR("base64");
const str = (s) => nativeToScVal(s, { type: "string" }).toXDR("base64");
const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" }).toXDR("base64");

let counter = 0;
const nextId = () => `0000000${(++counter).toString().padStart(12, "0")}-0000000001`;

/** RPC-shaped SAC transfer event. */
export function transferEvent({ from, to, amount, txHash, contractId = USDC_CONTRACT, asset = `USDC:${USDC_ISSUER}`, ledger = 60000000, closedAt = "2026-12-20T12:00:00Z", value }) {
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: closedAt,
    contractId,
    id: nextId(),
    txHash,
    topic: [sym("transfer"), addr(from), addr(to), str(asset)],
    value: value ?? i128(amount),
    inSuccessfulContractCall: true,
  };
}

/** RPC-shaped SAC mint or burn event (CAP-67 layout). */
export function mintBurnEvent({ kind, account, amount, txHash, contractId, asset, ledger = 60000000, closedAt = "2026-12-20T12:00:00Z" }) {
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: closedAt,
    contractId,
    id: nextId(),
    txHash,
    topic: [sym(kind), addr(account), str(asset)],
    value: i128(amount),
    inSuccessfulContractCall: true,
  };
}

/** RPC-shaped one-way-channel event, as emitted by the MPP channel contract. */
export function channelEvent({ kind, channel, data, txHash, ledger = 60000000, closedAt = "2026-12-20T12:00:00Z" }) {
  return {
    type: "contract",
    ledger,
    ledgerClosedAt: closedAt,
    contractId: channel,
    id: nextId(),
    txHash,
    topic: [sym(kind)],
    value: nativeToScVal(data).toXDR("base64"),
    inSuccessfulContractCall: true,
  };
}

function transferInvocation(contractId, from, to, amount) {
  const args = [
    nativeToScVal(from, { type: "address" }),
    nativeToScVal(to, { type: "address" }),
    nativeToScVal(BigInt(amount), { type: "i128" }),
  ];
  return {
    args,
    invocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(contractId).toScAddress(), functionName: "transfer", args }),
      ),
      subInvocations: [],
    }),
  };
}

/**
 * The x402 / MPP-charge settlement shape: the payer signs only an auth entry,
 * the facilitator builds, signs and submits the transaction from its own account.
 */
export async function sponsoredTransferTx({ payer, payee, amount, facilitator, feeBumper, contractId = USDC_CONTRACT, authV2 = false }) {
  const { args, invocation } = transferInvocation(contractId, payer.publicKey(), payee, amount);
  const auth = await authorizeInvocation({
    signer: payer,
    validUntilLedgerSeq: 60000100,
    invocation,
    networkPassphrase: PASSPHRASE,
    authV2,
  });
  const tx = new TransactionBuilder(new Account(facilitator.publicKey(), "100"), { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: "transfer", args, auth: [auth] }))
    .setTimeout(300)
    .build();
  tx.sign(facilitator);
  if (!feeBumper) return { envelope: tx.toXDR(), hash: Buffer.from(tx.hash()).toString("hex") };
  const bump = TransactionBuilder.buildFeeBumpTransaction(feeBumper, "200", tx, PASSPHRASE);
  bump.sign(feeBumper);
  return { envelope: bump.toXDR(), hash: Buffer.from(bump.hash()).toString("hex") };
}

/** An ordinary self-paid transfer: the payer is also the transaction source. Not an agent payment. */
export function selfPaidTransferTx({ payer, payee, amount, contractId = USDC_CONTRACT }) {
  const { args } = transferInvocation(contractId, payer.publicKey(), payee, amount);
  const tx = new TransactionBuilder(new Account(payer.publicKey(), "100"), { fee: "100", networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: "transfer", args, auth: [] }))
    .setTimeout(300)
    .build();
  tx.sign(payer);
  return { envelope: tx.toXDR(), hash: Buffer.from(tx.hash()).toString("hex") };
}

export const kp = () => Keypair.random();
