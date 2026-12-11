# Reproduce the local chain check

With the [prerequisites](../README.md#reproduce-the-evidence) installed,
run from the repository root:

```bash
CARDANO_INIT_REQUIRE_DEVNET=1 just test-integration
```

The [test runner](scripts/devnet-test.sh) starts Yaci, waits for the chain,
indexer and faucet, runs the [smoke check](integration.test.mjs), then executes
the [gift-card baseline](../off-chain/src/contract.integration.test.ts) and
[treasury lifecycle/receipt tests](../off-chain/src/treasury.integration.test.ts)
with one, two and three founders. Test files run serially to share the faucet.
Expect `Devnet integration smoke test passed`, the off-chain tests to pass,
and teardown. Strict mode fails if Yaci is unavailable instead of accepting a
skip. First startup downloads runtime components and needs network access.

This proves the local Yaci treasury E2E and its receipts. The chain and its
throwaway funds disappear at teardown. This is not Preprod acceptance or
evidence of a supported founder limit.

For interactive baseline inspection, `just -f devnet/Justfile dev` keeps Yaci
running and publishes the connection in the root `.env`; stop it and run
`just -f devnet/Justfile clean` afterwards. Treat local runtime logs as private:
they may contain throwaway wallet keys.
