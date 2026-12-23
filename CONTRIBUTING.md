# Contributing

Thanks for helping. This project aims to have several active maintainers, so contributions of any size are welcome.

## Easiest first contribution: the registry

`packages/decoder/registry/registry.json` decides what the explorer can name. Two lists are empty and need the community:

**Facilitators** (x402 facilitators, MPP fee payers):

```json
{
  "name": "Example Facilitator",
  "protocol": "x402",
  "network": "pubnet",
  "accounts": ["G..."],
  "source": "https://link-to-public-proof"
}
```

Good sources: the facilitator's `/supported` endpoint (it lists its signer addresses), its docs, or its repository.

**Anchors** (African on/off-ramps):

```json
{
  "name": "Example Anchor",
  "country": "NG",
  "currency": "NGN",
  "network": "pubnet",
  "homeDomain": "anchor.example",
  "accounts": [],
  "source": "https://anchor.example/.well-known/stellar.toml"
}
```

Use the ISO country code. Leave `accounts` empty when the anchor's `stellar.toml` lists its `ACCOUNTS`: the explorer reads them itself.

Every entry needs a public `source`. Entries without one are not merged.

## Code changes

1. Fork, then create a branch.
2. `npm install && npm test`.
3. Add a test for any change to how payments are classified. Build it from real signed transactions with the helpers in `packages/decoder/test/fixtures.js`.
4. Open a pull request describing what changed and why.

## Good first issues

Look for the `good first issue` label. Examples:

- Add a facilitator or anchor with a public source.
- Add a country name to the dashboard's list.
- Improve the dataset export (for example, a date filter).

## Maintainers

See [MAINTAINERS.md](MAINTAINERS.md). Two maintainers must be able to review and release every part of the project.
