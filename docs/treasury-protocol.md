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

1. In the founder's tab, generate a fixture, connect **Yaci Founder A**, and
   save the draft in **My Pacts**. If needed, extend both UTC timestamps before
   saving; keep them on whole seconds. Note the generated seed output and
   evidence commitment before saving, or read them by generating the fixture
   in a spare tab. Do not use another wallet's secret or personal funds.
2. Preview and confirm local mock invites for **Yaci Founder B**,
   **Yaci Treasurer**, **Yaci Accreditor** and optionally **Yaci Observer**,
   using invented email addresses. For the treasurer, connect that test
   wallet in a separate tab first and use its payment key hash to nominate it.
   Open each mock link in its own tab, connect that wallet and explicitly
   accept the matching role. The mock sends no email.
3. Both founders review the same saved draft. The treasurer supplies the
   fixture seed and commitment, acknowledges the reserve lock and builds
   opening before the period starts. Each signer uses **Reopen or check
   transaction progress** in the same saved pact, then signs. The treasurer
   submits after all signatures are verified and checks the hash for inclusion.
4. During the period, the treasurer builds accreditation; the accreditor
   confirms the counts and commitment and signs alongside the fee payer.
   After the period ends, the treasurer builds closing and collects both
   founder signatures plus the fee payer's. If submission times out, check the
   hash before retrying the same bytes.
5. Copy the public receipt link after confirmation. Open it in a fresh tab
   without connecting a wallet and verify it. Keep the same Yaci instance
   running. The verifier checks ancestry, payouts, reserve, fee and change.
   To rehearse account isolation, use **Yaci Switchable Wallet** on a private
   draft and then **Switch disposable wallet account**. Reconnect only after the
   current pact and session clear.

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
a separate baseline. Real multiwallet Preprod acceptance remains pending.
The accreditor signs the qualifying counts and a commitment to external evidence.
The chain does not know whether a sale occurred, was signed, or was paid.
The reserve and state token remain locked after closing; there is no recovery
path in this MVP. Confirmation denotes observed block inclusion, not finality.

For the shared founder bound, follow the [capacity policy](../config/treasury-capacity.json),
[shared client check](../off-chain/src/capacity.ts) and the validator's immutable
`founder_limit` parameter. Tests cover the exact bound and N+1. The [Preprod rehearsal measurements](preprod-capacity.md)
used synthetic inputs; they are not confirmed transactions.
Changing the bound derives a different pact address; it cannot change an active pact.
