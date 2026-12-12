# DAOPact — Founder Treasury

Founders compare equal sharing with a base plus contributions, share a draft,
and review the same version using their wallets. The Aiken validators enforce
unanimous opening/closing, accreditor authorization and exact payouts.

**Current scope:** planning is available without a chain. The treasury
lifecycle and receipt reconciliation are exercised on local Yaci with
disposable wallets. No confirmed Preprod treasury receipt is claimed.

## Try the planning demo

Install Node.js 22 (tested with 22.24.0), npm and [Just](https://just.systems)
1.37 or later. From the repository root:

```bash
just frontend
```

Open `http://127.0.0.1:3000`. Choose a one-, two-, or three-founder fixture,
compare payouts, export the draft and reopen it in another session. Expect
400/400 for equal sharing, 500/300 for mixed sharing with counts 3:1, and
375/300/225 for the three-founder fixture. These are simulated tADA amounts.

The simulator needs no wallet, provider or Yaci. Wallet session reviews require
a CIP-30 extension. Read-only preprod fund checks additionally require
`CARDANO_NETWORK=preprod`, a private `DEMETER_API_KEY` and blank `INDEXER_URL`
in ignored `.env.local`. Never enter a seed phrase into the UI.

My Pacts lists saved drafts and accepted memberships after wallet proof. Preview
an invitation before confirming it; opening its link does not grant membership
or signing authority. Mail is disabled by default. The opt-in local wallet
fixture uses a mock sender. See [local invitation setup](docs/local-invitations.md)
for the mock walkthrough, optional server-only Graph setup and SQLite backup.
Follow the [local browser demo](docs/treasury-protocol.md#repeat-the-browser-demo-on-local-yaci) to accept roles and verify a treasury receipt.

## Reproduce the evidence

For protocol checks also install Aiken 1.1.24 and
[Yaci DevKit](https://devkit.yaci.xyz) 0.12.0
(`npm install -g @bloxbean/yaci-devkit@0.12.0`). Then run:

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
just -f frontend/Justfile test
```

Last verified on Fedora Silverblue 44: Aiken 1.1.24, Node 22.24.0, Just 1.59.0
and Yaci 0.12.0. Aiken reported 283 checks with zero errors. The strict run
passed 54 off-chain tests, including opening, accreditation, closing and
receipt reconciliation with one, two and three founders. Integration tests
initially skip before Yaci starts, then execute against the ephemeral chain.
The devnet is torn down afterward. The frontend suite passed 19/19, including
transaction recovery, invitation acceptance and durable private pact access.
In Chrome, two founders, a separate treasurer and the accreditor completed a
local Yaci period. A fresh tab verified the 500/300 tADA payouts, 200 tADA
locked reserve and 597,488 lovelace fee without connecting a wallet.

For the browser controls, contracts, and role walkthrough, see the
[treasury walkthrough](docs/treasury-protocol.md).
The [local chain check](devnet/README.md) explains the generated smoke test.

## Limits and provenance

- [Capacity policy](config/treasury-capacity.json) is pending. A reviewed report
  supplies the same founder maximum to the UI, client and immutable script
  parameter. No supported maximum is assumed before that report exists.
- Real multiwallet preprod acceptance and supported founder-capacity measurements
  remain pending. Treasury-chain tests use local Yaci, not preprod.
- Browser chain actions only use verified local Yaci. Review and signing are
  separate. A receipt link carries the closing hash and the public manifest;
  a bare hash is not a complete receipt. The reader does not need a wallet.
- The accreditor attests to the period's qualifying counts and commits to the
  external evidence. The chain checks the attestation, not the underlying sales.
- The retained reserve and state token remain locked after closing. This MVP
  has no reserve withdrawal or recovery path. A confirmed receipt means observed
  inclusion in a block, not finality.
- Ubuntu 24.04 LTS is the judging reference environment; clean-clone validation
  there has not yet been performed.
- The project started with [cardano-init](https://github.com/input-output-hk/cardano-init)
  0.6.1 (Aiken, MeshJS, Yaci). The original [gift-card example](spec/giftcard.md)
  and Git history remain identifiable. Third-party license notices are preserved,
  including [ContractsLibrary's Apache-2.0 license](licenses/contracts-library-aiken.LICENSE).
