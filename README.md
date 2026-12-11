# DAOPact — Founder Treasury

Founders compare equal sharing with a base plus contributions, share a draft,
and review the same version using their wallets. The Aiken validators enforce
unanimous opening/closing, accreditor authorization and exact payouts.

**Current scope:** the UI supports planning and session reviews. Treasury
transaction submission and a confirmed preprod receipt are not available yet.
The executable chain demo is still the generated gift-card baseline.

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

## Reproduce the evidence

For protocol checks also install Aiken 1.1.24 and
[Yaci DevKit](https://devkit.yaci.xyz) 0.12.0
(`npm install -g @bloxbean/yaci-devkit@0.12.0`). Then run:

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

Last verified on Fedora Silverblue 44: Aiken 1.1.24, Node 22.24.0, Just 1.59.0
and Yaci 0.12.0. Build passed; 85 Aiken tests and 39 off-chain tests passed
with the devnet running. The initial integration skip occurs before Yaci starts;
the later gift-card round trip must execute, followed by teardown.

For a short route through the contracts, tests and effective ContractsLibrary
integration, see the [evidence walkthrough](docs/treasury-protocol.md).
The [local chain check](devnet/README.md) explains the integration result.

## Limits and provenance

- [Capacity policy](config/treasury-capacity.json) is pending. A reviewed report
  supplies the same founder maximum to the UI, client and immutable script
  parameter. No supported maximum is assumed before that report exists.
- Real multiwallet preprod acceptance, treasury-chain transactions, receipt
  reconciliation and supported founder-capacity measurements remain pending.
- After treasury closing, the reserve and state token remain locked; recovery
  is outside this MVP. Signing requires acknowledgement and capacity evidence.
- Ubuntu 24.04 LTS is the judging reference environment; clean-clone validation
  there has not yet been performed.
- The project started with [cardano-init](https://github.com/input-output-hk/cardano-init)
  0.6.1 (Aiken, MeshJS, Yaci). The original [gift-card example](spec/giftcard.md)
  and Git history remain identifiable. Third-party license notices are preserved,
  including [ContractsLibrary's Apache-2.0 license](licenses/contracts-library-aiken.LICENSE).
