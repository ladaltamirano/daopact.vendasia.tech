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
a CIP-30 extension. Never enter a seed phrase into the UI.

My Pacts lists saved drafts and accepted memberships after wallet proof. Preview
an invitation before confirming it; opening its link does not grant membership
or signing authority. Mail is disabled by default. The opt-in local wallet
fixture uses a mock sender. See [local invitation setup](docs/local-invitations.md)
for the mock walkthrough, optional server-only Graph setup and SQLite backup.
Follow the [local browser demo](docs/treasury-protocol.md#repeat-the-browser-demo-on-local-yaci) to accept roles and verify a treasury receipt.

## Connect to Cardano Preprod

Copy [`.env.example`](.env.example) to the ignored `.env.local` **if you do not
already have one**. Set `CARDANO_NETWORK=preprod`, choose `demeter` or
`blockfrost` for `BLOCKFROST_PROVIDER`, and set `BLOCKFROST_PROJECT_ID` to
your provider's Preprod key. Run `just frontend` from the repository root.
The page verifies the provider's network without a wallet and shows a specific
error for a missing or rejected key, wrong network, or unavailable provider.
The key is sent as a request header by the loopback server, never by the
browser. The root `.env` remains the local devnet connection file.

Select Preprod in [Lace](https://www.lace.io/faq) or [Eternl](https://wiki.eternl.io/using-eternl/dapp-connection-options). In DAOPact, use **Refresh wallets** if needed, select the extension, and choose **Connect and prove control**. Approve the connection and session message in the extension. No funds move at this step. If Lace advertises CIP-142, DAOPact rejects Preview before asking for a signature. The funding check still verifies actual Preprod outputs.

With a testnet wallet you can check currently unspent funds. Submission is
off by default. To rehearse on Preprod, set `DAOPACT_PREPROD_SUBMIT=1` in
your private server configuration. The [measured three-founder policy](docs/preprod-capacity.md),
treasurer authorization, founder reviews and all required wallet witnesses
still apply. Use test ADA only: the reserve stays locked. A provider check
alone does not grant permission to send. Leave `.env.local` unset for the
local planning demo.

To rehearse sizing and script costs without spending test ADA, configure a
Preprod key and run `just build-off-chain && node off-chain/scripts/measure-preprod.mjs`.
It uses live protocol parameters and synthetic inputs. Output includes the
serialized size with disposable witnesses, fees and execution budgets; it
is not proof of submission, inclusion or a supported founder count.

## Reproduce the evidence

For protocol checks also install Aiken 1.1.24 and
[Yaci DevKit](https://devkit.yaci.xyz) 0.12.0
(`npm install -g @bloxbean/yaci-devkit@0.12.0`). Then run:

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
just -f frontend/Justfile test
```

A preliminary check on Ubuntu 24.04.4 LTS used Node 22.24.0, npm 10.9.9,
Just 1.59.0, Aiken 1.1.24 and Yaci 0.12.0. The build passed. The strict suite
reported 284 Aiken checks and 58/58 off-chain tests after Yaci started, including
one, two and three founders. The frontend suite passed 23/23. This was a clean
base plus the candidate diff, not the final delivery commit.

In Chrome, two founders, a separate treasurer and the accreditor completed a
local Yaci period. A fresh tab verified the 500/300 tADA payouts, 200 tADA
locked reserve and 597,488 lovelace fee without connecting a wallet.

For the browser controls, contracts, and role walkthrough, see the
[treasury walkthrough](docs/treasury-protocol.md).
The [local chain check](devnet/README.md) explains the generated smoke test.

## Limits and provenance

- The [Preprod capacity policy](config/treasury-capacity.json) uses the same
  conservative founder limit in the UI, client and script.
- Real multiwallet Preprod acceptance remains pending. The recorded Preprod
  capacity estimates use synthetic inputs; confirmed treasury-chain tests use
  local Yaci.
- Live browser treasury acceptance is currently limited to verified local Yaci.
  Review and signing are separate. A receipt link carries the closing hash and the public manifest;
  a bare hash is not a complete receipt. The reader does not need a wallet.
- The accreditor attests to the period's qualifying counts and commits to the
  external evidence. The chain checks the attestation, not the underlying sales.
- The retained reserve and state token remain locked after closing. This MVP
  has no reserve withdrawal or recovery path. A confirmed receipt means observed
  inclusion in a block, not finality.
- Final-commit clean-clone verification and a real Preprod provider check on
  Ubuntu 24.04 LTS remain pending.
- The project started with [cardano-init](https://github.com/input-output-hk/cardano-init)
  0.6.1 (Aiken, MeshJS, Yaci). The original [gift-card example](spec/giftcard.md)
  and Git history remain identifiable. Third-party license notices are preserved,
  including [ContractsLibrary's Apache-2.0 license](licenses/contracts-library-aiken.LICENSE).
