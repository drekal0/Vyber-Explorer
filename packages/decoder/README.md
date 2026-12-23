# stellar-agentpay-decoder

Decode x402 and MPP agent payments, MPP payment-channel events and African anchor corridor flows from Stellar RPC data.

```bash
npm install stellar-agentpay-decoder @stellar/stellar-sdk
```

```js
import {
  decodeTokenEvent, decodeChannelEvent, inspectEnvelope,
  classifyAgentPayment, classifyCorridorFlow, indexRegistry, PASSPHRASES,
} from "stellar-agentpay-decoder";
import registry from "stellar-agentpay-decoder/registry/registry.json" with { type: "json" };

const index = indexRegistry(registry, "pubnet");

// `event` is one item from Stellar RPC getEvents; `envelopeXdr` comes from getTransaction.
const transfer = decodeTokenEvent(event);
const tx = inspectEnvelope(envelopeXdr, PASSPHRASES.pubnet, event.txHash);
const payment = classifyAgentPayment(transfer, tx, index);
// -> { protocol: "x402" | "mpp-charge" | "sponsored-unattributed", payer, payee, asset, amountDecimal, ... } or null
```

## API

| Function | Does |
|---|---|
| `decodeTokenEvent(event)` | SEP-41 / SAC `transfer`, `mint`, `burn`, `clawback` event to a record, or null |
| `decodeChannelEvent(event)` | MPP one-way channel `open`, `close`, `withdraw`, `refund` event, or null |
| `inspectEnvelope(xdr, passphrase, hash)` | Source, fee source, fee bump, and invoked contract functions with auth signers |
| `isSponsoredTransfer(transfer, tx)` | True for the x402 / MPP-charge settlement shape |
| `classifyAgentPayment(transfer, tx, index)` | Agent payment record, or null |
| `classifyCorridorFlow(event, index)` | Off-ramp, on-ramp, local mint or burn through an anchor, or null |
| `indexRegistry(registry, network)` | Lookup tables; computes SAC contract ids |
| `expandAnchorsFromToml(registry)` | Adds anchor accounts and local currencies from each anchor's `stellar.toml` |
| `parseStellarToml(text)` | Reads `ACCOUNTS` and `[[CURRENCIES]]` from a SEP-1 file |
| `formatAmount(raw)` | 7-decimal integer to decimal string |

Peer dependency: `@stellar/stellar-sdk` 17.4.0 or later. MIT licensed.
