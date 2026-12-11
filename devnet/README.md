# Reproduce the local chain check

With the [prerequisites](../README.md#reproduce-the-evidence) installed,
run from the repository root:

```bash
CARDANO_INIT_REQUIRE_DEVNET=1 just test-integration
```

The [test runner](scripts/devnet-test.sh) starts Yaci, waits for the chain,
indexer and faucet, runs the [smoke check](integration.test.mjs), then executes
the [gift-card mint/lock/redeem test](../off-chain/src/contract.integration.test.ts).
Expect `Devnet integration smoke test passed`, the off-chain tests to pass,
and teardown. Strict mode fails if Yaci is unavailable instead of accepting a
skip. First startup downloads runtime components and needs network access.

This is a local test chain with throwaway funds, not preprod. Passing it does
not establish a treasury-chain E2E or a confirmed treasury receipt.

For interactive baseline inspection, `just -f devnet/Justfile dev` keeps Yaci
running and publishes the connection in the root `.env`; stop it and run
`just -f devnet/Justfile clean` afterwards. Treat local runtime logs as private:
they may contain throwaway wallet keys.
