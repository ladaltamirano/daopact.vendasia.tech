# Treasury evidence walkthrough

Start with the [README commands](../README.md#reproduce-the-evidence).
Then follow these files to inspect what the implementation checks:

| Check | Where to look |
|---|---|
| Opening, accreditation, closing and rejection cases | [Validator and handler tests](../on-chain/validators/treasury.ak) |
| Founder signatures, immutable terms, exact payments and retained reserve | [Validation rules](../on-chain/lib/treasury/rules.ak) |
| Integer allocation and tie-breaking | [Distribution](../on-chain/lib/treasury/distribution.ak) and [shared expected vectors](../off-chain/test-vectors/treasury.json) |
| The same results in both languages | [Aiken vectors/properties](../on-chain/lib/treasury/vectors.test.ak) and [TypeScript tests](../off-chain/src/treasury-vectors.test.ts) |
| Blueprint-derived scripts and checks before wallet signing | [Client bindings](../off-chain/src/treasury-protocol.ts) and [tests](../off-chain/src/treasury-protocol.test.ts) |

## ContractsLibrary integration

In [rules.ak](../on-chain/lib/treasury/rules.ak), `authorized` calls
`authorization.is_authorized` for founder and accreditor signatures.
In the [handler tests](../on-chain/validators/treasury.ak), compare successful
opening/accreditation with `contracts_library_rejects_missing_founder_on_mint`
and `contracts_library_rejects_wrong_accreditor`.

The [manifest](../on-chain/aiken.toml) and [lockfile](../on-chain/aiken.lock)
pin v0.2.0 to commit `14845802e638f57c1a241a667fcc3fda1ba042fe`.
The [Apache-2.0 license](../licenses/contracts-library-aiken.LICENSE) is included.

These are validator and client checks. The Yaci E2E still exercises the
[original gift card](../off-chain/src/contract.integration.test.ts), not treasury
transactions. Real preprod capacity and treasury-chain acceptance remain pending.
The closed reserve/token have no recovery path in this MVP.

For the shared founder bound, follow the [capacity policy](../config/treasury-capacity.json),
[shared client check](../off-chain/src/capacity.ts) and the validator's immutable
`founder_limit` parameter. Tests cover the exact bound and N+1; the default
policy remains pending until a real preprod measurement report is reviewed.
Changing the bound derives a different pact address; it cannot change an active pact.
