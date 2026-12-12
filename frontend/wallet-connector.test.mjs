import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverCip30Wallets, enableCip30Wallet, requireTestWallet, walletErrorText } from "./wallet-connector.mjs";

const preprod = async () => ({ network: "preprod" });
const methods = {
  getNetworkId: async () => 0,
  getChangeAddress: async () => "address",
  signData: async () => ({ signature: "signature", key: "key" }),
};
const lace = async (magic, supportedExtensions = [{ cip: 142 }]) => {
  const requests = [];
  const wallet = {
    name: "Lace", supportedExtensions,
    async enable(...args) {
      assert.equal(this, wallet);
      requests.push(args);
      return { ...methods, cip142: { getNetworkMagic: async () => magic } };
    },
  };
  return { connection: await enableCip30Wallet(wallet, "lace"), requests };
};

test("discovers installed Lace and Eternl side by side without connecting either", () => {
  const provider = name => ({ name, enable() { assert.fail("Discovery must not request consent"); } });
  const registry = Object.create({ inherited: provider("Inherited") });
  Object.defineProperty(registry, "lace", { value: provider("lace") });
  Object.assign(registry, { eternl: provider("eternl"), invalid: { name: "No API" } });
  assert.deepEqual(discoverCip30Wallets(registry), [
    { id: "lace", name: "Lace" }, { id: "eternl", name: "Eternl" },
  ]);
  assert.deepEqual(discoverCip30Wallets(undefined), []);
});

test("negotiates Lace CIP-142 only when advertised and preserves the wallet's proof API", async () => {
  const { connection, requests } = await lace(1);
  assert.deepEqual(requests, [[{ extensions: [{ cip: 142 }] }]]);
  assert.equal(connection.checkNetworkMagic, true);
  await requireTestWallet(connection.api, preprod);
  assert.deepEqual(await connection.api.signData("address", "challenge"), { signature: "signature", key: "key" });
  const legacy = await lace(1, []);
  assert.deepEqual(legacy.requests, [[]]);
  assert.equal(legacy.connection.checkNetworkMagic, false);
});

test("blocks Lace on Preview or when it fails to expose an advertised network check", async () => {
  const { connection } = await lace(2);
  await assert.rejects(requireTestWallet(connection.api, preprod), /Preprod \(not Preview\)/);
  await requireTestWallet(connection.api, async () => ({ network: "local" }));
  await assert.rejects(requireTestWallet(methods, preprod), /advertised network check/);
});

test("leaves existing Eternl consent unchanged and rejects mainnet even without CIP-142", async () => {
  const wallet = { supportedExtensions: [{ cip: 142 }], enable(...args) { assert.deepEqual(args, []); return methods; } };
  const result = await enableCip30Wallet(wallet, "eternl");
  assert.equal(result.api, methods);
  assert.equal(result.checkNetworkMagic, false);
  await requireTestWallet(result.api);
  await assert.rejects(requireTestWallet({ getNetworkId: async () => 1 }), /testnet wallet/);
});

test("reports plain CIP-30 errors and does not retry a declined connection", async () => {
  let requests = 0;
  const refused = { code: -3, info: "Access refused" };
  await assert.rejects(enableCip30Wallet({ enable() { requests++; throw refused; } }, "lace"),
    error => error === refused && walletErrorText(error) === "Access refused");
  assert.equal(requests, 1);
  await assert.rejects(enableCip30Wallet({ enable: () => ({}) }, "lace"), /CIP-30 methods/);
});
