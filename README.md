# Vyber

**Vyber Live shows a workshop instructor who is stuck, and why, while the class is still running.**

Attendees join with a code and their Stellar testnet address. The board then follows each person on-chain: account funded, contract deployed, contract called. When someone gets stuck, both they and the instructor see a plain-language explanation with one next step.

It is built for people who run Stellar developer workshops: community leads, university clubs and bootcamps.

## Try Vyber Live

Requires **Node.js 22.13 or later**. The repo includes an `.nvmrc`.

```bash
npm install
npm run live:demo
```

Open the host board link it prints. Demo mode uses an invented class and says so on every page.

### Run a real workshop on testnet

```bash
npm run live
```

Open http://127.0.0.1:8788, create a workshop and share the code. So that people on the same wifi can join, start it with `HOST=0.0.0.0 npm run live` and give them your computer's network address. For a public class, put it behind HTTPS.

Attendees need Rust, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) and this repo. The starter contract is in [`workshop/counter`](workshop/counter), and the attendee page shows each command.

### How it works

- **One request stream for the whole class.** The tracker reads testnet with RPC `getTransactions`, so its cost does not grow with class size. It makes no RPC calls when no workshop is open.
- **Progress comes from the chain, not from clicks.** "Deployed" means a successful contract creation by that attendee during the session. "Called" means a successful transaction to a contract they deployed themselves.
- **Two sources for problems.** Failed transactions are read from their result codes. Many beginner errors never reach the chain, because the build or the CLI stops first, so attendees can also paste an error. Unknown errors are passed to the instructor, not guessed at.
- **Privacy.** Only the host link can open the board. Secret keys are refused on joining and removed from pasted errors. Names and errors stay in the SQLite file on the host's computer.

### Status of Vyber Live

- **Tested:** 8 automated tests built on real signed transactions, including the join flow, access control, late joiners and recovery after a failure. The starter contract's own Rust test passes.
- **On testnet (Dec 24, 2026):** the starter contract was built and deployed with Stellar CLI 30.1.0, then called, by following the attendee steps.
  - Contract: `CDC65B67YNZNPZPEVAEBNUVMJN6FOZIGSOYO2ZA46GXF2EF55RP2DVYI`
  - [Upload](https://stellar.expert/explorer/testnet/tx/af61ba6a2f16ce0f96d42079ee26be1dd2134963af6910ca3cec82998af370b2), [deploy](https://stellar.expert/explorer/testnet/tx/817d087080b9ad0f94d4927582bc3c8d2d1675aabd5e1a6033c57789e49ebfe4) and [`increment`](https://stellar.expert/explorer/testnet/tx/56447b5a28a598c70d49add2d64e06d858683881d87a5fbf4ae95d71dc99269e) transactions
- **Not done yet:** confirming the live board against those transactions, and use in a real class.
- **Limits:** up to 300 people per workshop. Calls that only read a contract send no transaction, so they cannot count as progress. An attendee's address is not proven to be theirs, so do not use the report as a certificate.

---

## Vyber Explorer

The earlier part of this project, which Vyber Live reuses for its RPC client. Open data on two kinds of Stellar payments, in one place:

1. **Agent payments**: x402 and MPP payments made by AI agents and machines.
2. **African corridors**: stablecoin flows through anchors into and out of local money in Nigeria, Kenya, Ghana and beyond.

It is a public good: open source (MIT), free to use, no API keys, and built so other projects can depend on its parts.

| Part | What it is | Who uses it |
|---|---|---|
| [`vyber-decoder`](packages/decoder) | npm package that turns Stellar RPC events and transactions into clean payment records | Facilitators, wallets, dashboards, researchers |
| Indexer and free API | Polls Stellar RPC, stores results in SQLite, serves JSON endpoints and CSV/JSON datasets | Anyone who wants the numbers |
| Dashboard | Charts and tables on top of the API | SDF, x402 sellers, anchors, the community |

## Who it is for

- **API sellers and facilitators** who want to see how agent payments on Stellar are growing, who is paying and what APIs charge.
- **SDF and ecosystem analysts** who need agent-payment and corridor numbers side by side.
- **Anchors and builders in Africa** who want to see corridor volume by country without building their own indexer.

## Related work

Other projects also track agent payments on Stellar:

- [stellar-x402-tracker](https://github.com/charlie-morrison/stellar-x402-tracker) counts x402 payments and MPP channel sessions, and checks payees against the public x402 Bazaar.
- [EmanuXBe/x402scan](https://github.com/EmanuXBe/x402scan) adds Stellar to the x402scan explorer.

Vyber differs by adding African anchor corridors and by shipping its decoder as a reusable package.

## How to run the explorer

Requires **Node.js 22.13 or later** (uses the built-in `node:sqlite`, and Stellar SDK 17 needs Node 22). With nvm, run `nvm install 22 && nvm use 22` first. The repo includes an `.nvmrc`.

```bash
npm install
npm run demo
```

Open http://127.0.0.1:8787. Demo mode generates sample data locally through the real decoder, so it works with no network access. The dashboard shows a "Demo data" banner in this mode.

To index **Stellar mainnet**:

```bash
npm start
```

To run the tests:

```bash
npm test
```

### Settings

All optional, set as environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `NETWORK` | `pubnet` | `pubnet` or `testnet` |
| `RPC_URL` | `https://mainnet.sorobanrpc.com` (pubnet), `https://soroban-testnet.stellar.org` (testnet) | Any Stellar RPC. Providers: https://developers.stellar.org/docs/data/apis/rpc/providers |
| `START_LEDGER` | see the next two rows | Where both loops start on the first run |
| `AGENT_BACKFILL_LEDGERS` | `720` (about 1 hour) | How far back the agent-payment scan starts on the first run |
| `RPC_RPS` | `3` | RPC calls per second. Public endpoints rate-limit hard; raise this on a dedicated RPC |
| `DB_PATH` | `./data/vyber-<network>.db` | SQLite file |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Where the API and dashboard listen |
| `POLL_MS` | `6000` | Wait between polls once caught up |
| `CHANNEL_CONTRACTS` | empty (any contract) | Comma-separated MPP channel contract ids to watch |
| `REGISTRY_PATH` | the decoder's `registry/registry.json` | Your own registry file |

## How it works

### Agent payments

x402 payments and MPP one-time charges settle the same way on Stellar. The paying agent signs only a Soroban authorization for `token.transfer(payer, payee, amount)`. The facilitator (x402) or fee payer (MPP) then builds the transaction with its own account as the source and submits it, sometimes wrapped in a fee bump. This was checked against the source of `@x402/stellar` 2.35.0 and `@stellar/mpp` 0.7.1.

So the explorer counts a token transfer as an agent payment when:

1. the transaction has exactly one operation, an `invokeHostFunction` calling `transfer` on that token contract;
2. the payer signed a Soroban auth entry for it (all credential kinds, including Protocol 27 delegated auth);
3. the transaction source is not the payer.

The protocol label comes from the **registry** of known facilitator and fee-payer accounts. Sponsored transfers from accounts not in the registry are listed separately as **unattributed** and are never counted as agent payments. Other gasless apps settle the same way: the first ones found on mainnet were $100 to $130 USDC transfers from a single account, which does not look like API traffic.

**MPP channels**: the indexer also reads `open`, `withdraw`, `refund` and `close` events from the one-way payment-channel contract. Payments inside a channel are off-chain, so only deposits and settlements are visible.

### African corridors

Since Protocol 23 (CAP-67), ordinary Stellar payments emit the same `transfer`, `mint` and `burn` events as Soroban tokens. So one event pipeline covers both modules.

- Stablecoin sent **to** an anchor account: **off-ramp** (cash out to local money).
- Stablecoin sent **from** an anchor account: **on-ramp** (local deposit into stablecoin).
- Local-currency token (such as NGNC) **minted, burned, or sent to or from** the anchor's own account: reported in that currency's own units and never added to stablecoin totals.

These are on-chain movements, not proof of a customer cash-out: an anchor's treasury transfers with outside accounts look the same.

Anchor accounts and local-currency assets are read from each anchor's own `stellar.toml` (SEP-1) using the `homeDomain` in the registry, so the explorer does not rely on hand-copied addresses.

### Pipeline

Two loops share one rate-limited RPC client. Each loop saves its progress only after a page is stored, so a failed request is retried rather than skipped. The corridor loop reads a bounded range of ledgers per request and halves it when the RPC says a search is too large.

```
Agent payments   RPC getTransactions (every tx, 200 per call)
                   -> inspectEnvelope -> transferFromTx -> classifyAgentPayment -> SQLite
                   No per-transaction lookups: one call covers up to 200 transactions.

Corridors and    RPC getEvents, filtered to: stablecoin transfers to/from registry anchor accounts,
MPP channels       anchors' local-currency token events, and channel events
                   -> decodeTokenEvent / decodeChannelEvent -> classifyCorridorFlow -> SQLite
                   Ordinary stablecoin traffic is never downloaded.

SQLite -> free JSON API and CSV/JSON datasets -> dashboard
```

The RPC client keeps to `RPC_RPS` calls per second and retries HTTP 429, 5xx and network errors with exponential backoff, honouring `Retry-After`.

## The registry

`packages/decoder/registry/registry.json` lists what is tracked:

- **Assets**: USDC, EURC, USDT0, MGUSD and USDGLO, with issuers taken from the [Stellar Ecosystem DB](https://github.com/lumenloop/stellar-ecosystem-db). Contract ids are computed from code and issuer.
- **Facilitators**: x402 facilitators and MPP fee payers, by account. **Empty at launch**: see below.
- **Anchors**: SeevCash (Ghana, accounts not yet created on mainnet as of Dec 24, 2026) and Link's NGNC (Nigeria), with accounts taken from their own `stellar.toml` files.

The registry only accepts entries with a public source. See [CONTRIBUTING.md](CONTRIBUTING.md).

## What is finished and what is not

Being upfront, as the hackathon asks:

**Working and tested (35 tests):**
- The decoder, tested on real signed Stellar transactions built with `@stellar/stellar-sdk` 17.4.0: sponsored transfers, fee bumps, V2 auth, self-paid transfers (correctly ignored), muxed transfer values, channel events, corridor flows, and `stellar.toml` parsing.
- Both live indexer loops, tested end to end against a mock Stellar RPC: start ledgers, cursor paging, retrying a failed page instead of skipping it, classification and storage.
- The rate-limited RPC client: 429 retries with `Retry-After`, no retries on JSON-RPC errors, and the calls-per-second limit.
- The API, datasets and dashboard, tested against demo data.

**Not yet done:**
- **Only partly run against live mainnet.** A first live run on Dec 24 confirmed the RPC connection and `getEvents` paging. It also showed that per-transaction lookups were too heavy for the public RPC (HTTP 429), which led to the `getTransactions` design above. The new agent scan has since run on mainnet without rate-limit errors and found its first sponsored transfer. The corridor and channel loop reads mainnet history correctly but had not finished its first full week when this was written.
- **The facilitator list is empty.** Real accounts need verifying from public sources before they go in. Until then, the live agent-payment count stays at zero and matching transfers appear only in the unattributed table.
- **African corridor data is close to empty.** Checked on Dec 24, 2026: the two mainnet accounts SeevCash lists in its `stellar.toml` did not exist on Horizon, and the latest payments on Link's NGNC accounts were tiny amounts (under 0.001 of a token). The module works, but there is little real activity to show from these two anchors. Run `npm run check-anchors` to repeat the check.
- **History is limited.** Corridors and channels go back as far as the RPC keeps events (often about 7 days). The agent scan reads every transaction, so it starts one hour back by default; set `AGENT_BACKFILL_LEDGERS` higher on a dedicated RPC. Longer history needs a data lake source such as Galexie.
- Demo mode data is generated, not real activity, and is labelled that way everywhere.

## Built with

Stellar RPC, Stellar Asset Contract events (CAP-46-6, CAP-67), Soroban authorization entries (including CAP-71 address-bound and Protocol 27 delegated credentials), SEP-1 `stellar.toml`, SEP-11 asset strings, `@stellar/stellar-sdk` 17.4.0, Node.js `node:sqlite`.

## License

MIT. See [LICENSE](LICENSE).
