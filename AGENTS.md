# AGENTS.md

Instructions for AI agents and judges running this project.

## Vyber Live (the main product)

```bash
npm install
npm run live:demo   # invented class, no network needed
npm run live        # real testnet, http://127.0.0.1:8788
```

Code is in `apps/live`. The starter contract is in `workshop/counter` (`cargo test` inside it).

## Run the explorer demo (no network needed)

```bash
npm install
npm run demo
```

Then open http://127.0.0.1:8787. The API is at `/api/...` (see the "Data and API" tab).

## Run against Stellar mainnet

```bash
npm install
npm start
```

Optional: `RPC_URL=<your Stellar RPC> RPC_RPS=10 npm start`. No secrets or keys are needed. The public RPC rate-limits, so the default is 3 calls per second.

## Test

```bash
npm test
```

Expected: 18 decoder tests, 17 explorer tests and 8 Vyber Live tests pass.

## Layout

- `packages/decoder/src` is the npm package (TypeScript). `npm run build` compiles it to `dist/`.
- `packages/decoder/registry/registry.json` is the list of tracked assets, facilitators and anchors.
- `apps/server/src/main.js` runs the live indexer and API. `demo.js` runs demo mode.
- `apps/server/public` is the dashboard (plain HTML, CSS and JS, no build step).

## Rules for changes

- Requires Node.js 22.13 or later.
- Pin `@stellar/stellar-sdk` to 17.4.0. It uses the new XDR API: union values have a `.type` field and named properties, not `.switch()`.
- Every new classification rule needs a test built from real signed transactions (see `packages/decoder/test/fixtures.js`).
- Registry entries need a public source in their `source` field.
