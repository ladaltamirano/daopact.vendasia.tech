# Preprod rehearsal capacity

The Preprod rehearsal limit is **three founders**. It is a tested,
conservative product boundary, not the protocol's theoretical maximum or a
mainnet recommendation. Every pact embeds that limit in its applied script.

On 2026-12-12, Demeter verified Preprod (genesis magic 1, epoch 331).
Mesh and the provider agreed on execution units for all 21 synthetic
opening, accreditation and closing transactions. We tested one to three
founders with the same script limit, including maximum contribution values,
zero counts, no payouts and odd equal division.

| Largest observed across the rehearsals | Measurement | Preprod limit |
| --- | ---: | ---: |
| Serialized transaction with witnesses | 8,220 bytes | 16,384 bytes |
| Plutus execution memory | 1,790,112 | 17,500,000 |
| Plutus execution steps | 711,912,628 | 10,000,000,000 |

The [measurement command](../off-chain/scripts/measure-preprod.mjs) uses
live protocol parameters and synthetic inputs. It can request a second
evaluation from the provider, but never broadcasts. Wallets still have to
supply actual funding and signatures, and a real ledger receipt remains to
be verified. The reserve has no withdrawal path in this demo.
