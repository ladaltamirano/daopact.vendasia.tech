# Treasury evidence walkthrough

From the repository root, run the [README commands](../README.md#reproduce-the-evidence).
The Yaci test provisions disposable wallets, then exercises the roles in order:

1. **Founders:** agree on a payout rule and sign the opening body. The treasurer
   funds the treasury and supplies a separate address for fee-payer change.
2. **Accreditor:** signs one count per founder and a commitment to the external
   evidence for that period. This is not an independent check of the sales.
3. **Treasurer and founders:** after the period ends, prepare the closing body,
   collect the required witnesses without changing the body, and submit it.
4. **Accountant:** check the confirmed closing against chain history. Verify
   the founder amounts, locked reserve, actual fee, fee inputs and change.

The test prints a `closing` transaction hash for each pact. One historical
local-Yaci example is
`813692af79ec3e30dd8cac0242ea752716d796b9098e4bf0853c2621f53524ee`
(the two-founder browser run: 500/300 tADA paid, 200 tADA locked,
597,488 lovelace fee). It is not on Preprod and cannot be retrieved after its
ephemeral chain is torn down. Use a receipt link from your own running devnet.

| Check | Where to look |
|---|---|
| Opening, accreditation, closing and rejection cases | [Validator and handler tests](../on-chain/validators/treasury.ak) |
| Founder signatures, immutable terms, exact payments and retained reserve | [Validation rules](../on-chain/lib/treasury/rules.ak) |
| Integer allocation and tie-breaking | [Distribution](../on-chain/lib/treasury/distribution.ak) and [shared expected vectors](../off-chain/test-vectors/treasury.json) |
| The same results in both languages | [Aiken vectors/properties](../on-chain/lib/treasury/vectors.test.ak) and [TypeScript tests](../off-chain/src/treasury-vectors.test.ts) |
| Blueprint-derived scripts and checks before wallet signing | [Client bindings](../off-chain/src/treasury-protocol.ts) and [tests](../off-chain/src/treasury-protocol.test.ts) |

## Repeat the browser demo on local Yaci

Build once with `just build`. From the repository root, run
`just -f devnet/Justfile dev` in one terminal. It writes the local connection
settings to `.env`. In another run
`just -f frontend/Justfile dev-with-local-test-wallets`, then open
`http://127.0.0.1:3000`. This opt-in adapter only uses loopback Yaci and
generates disposable wallets in memory. Do not use personal wallets.

1. Click **Generate local fixture draft**. In the wallet selector connect
   **Yaci Founder A** and then **Yaci Founder B**, recording a session review
   for each on the same draft. Session reviews are not transaction signatures.
2. Connect **Yaci Treasurer** as **Treasurer**, acknowledge the reserve lock
   and click **Build opening** before the period starts. Each signer reconnects
   and uses **Reopen or check transaction progress**, then **Sign with
   connected wallet**. Share the **Progress ID**, or use **Export partial
   transaction** and **Import signatures** in a separate tab.
3. The treasurer submits once all witnesses are verified and checks progress
   for inclusion. During the period, build accreditation and collect the
   **Yaci Accreditor** and fee-payer signatures. After the period, build
   closing and collect both founders' and the fee payer's signatures. After
   a timeout, look up the body hash before retrying the same bytes.
4. Open **Open public receipt** in a new tab. Its link contains both the
   closing hash and public manifest. The verifier checks the local network,
   ancestry, payouts, reserve, fee and change. No wallet is needed. Keep the
   same Yaci instance running while checking the receipt.

Editing a draft invalidates its local review/witness record, and rebuilding
uses a different body. Cancelling local progress cannot revoke a fully signed
copy already exported; never share that copy outside the pact participants.

## ContractsLibrary integration

In [rules.ak](../on-chain/lib/treasury/rules.ak), `authorized` calls
`authorization.is_authorized` for founder and accreditor signatures.
In the [handler tests](../on-chain/validators/treasury.ak), compare successful
opening/accreditation with `contracts_library_rejects_missing_founder_on_mint`
and `contracts_library_rejects_wrong_accreditor`.

The [manifest](../on-chain/aiken.toml) and [lockfile](../on-chain/aiken.lock)
pin v0.2.0 to commit `14845802e638f57c1a241a667fcc3fda1ba042fe`.
The [Apache-2.0 license](../licenses/contracts-library-aiken.LICENSE) is included.

Run `CARDANO_INIT_REQUIRE_DEVNET=1 just test` from the repository root. The
[treasury E2E](../off-chain/src/treasury.integration.test.ts) opens, accredits and
closes pacts for one, two and three founders on Yaci, then compares the
[receipt reader](../off-chain/src/treasury-receipt.ts) with chain history. Follow
the [transaction builders](../off-chain/src/treasury-transactions.ts) and
[partial-signature/retry tests](../off-chain/src/treasury-transactions.test.ts).
The [original gift card](../off-chain/src/contract.integration.test.ts) remains
a separate baseline. Real Preprod and capacity acceptance remain pending.
The accreditor signs the qualifying counts and a commitment to external evidence.
The chain does not know whether a sale occurred, was signed, or was paid.
The reserve and state token remain locked after closing; there is no recovery
path in this MVP. Confirmation denotes observed block inclusion, not finality.

For the shared founder bound, follow the [capacity policy](../config/treasury-capacity.json),
[shared client check](../off-chain/src/capacity.ts) and the validator's immutable
`founder_limit` parameter. Tests cover the exact bound and N+1; the default
policy remains pending until a real preprod measurement report is reviewed.
Changing the bound derives a different pact address; it cannot change an active pact.
