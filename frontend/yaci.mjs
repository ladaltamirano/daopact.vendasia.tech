import { BlockfrostProvider, YaciProvider, customNetwork } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";

export const isHash = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

function localUrl(value) {
  if (!value) throw new Error("Start the loopback Yaci devnet to use chain actions.");
  const url = new URL(value);
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash)
    throw new Error("Chain actions require a loopback Yaci endpoint.");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

async function get(base, path, allowMissing = false) {
  const r = await fetch(new URL(path, base), {signal: AbortSignal.timeout(8000), redirect: "error"});
  if (allowMissing && r.status === 404) return null;
  if (!r.ok) throw new Error("The local chain provider could not verify this request (HTTP " + r.status + ").");
  return r.json();
}

export async function localChain(env = process.env) {
  const url = localUrl(env.INDEXER_URL);
  const admin = localUrl(env.YACI_ADMIN_URL);
  const [genesis, tip, adminTip] = await Promise.all([
    get(url, "genesis"), get(url, "blocks/latest"), get(admin, "local-cluster/api/admin/devnet/tip")
  ]);
  const magic = genesis.network_magic, systemStart = genesis.system_start;
  const node = adminTip.tips?.find(t => t.nodeName === "node-1");
  if (magic !== 42 || genesis.slot_length !== 1 || !Number.isSafeInteger(systemStart) ||
      !Number.isSafeInteger(genesis.epoch_length) || !Number.isSafeInteger(tip.slot) ||
      tip.time - tip.slot !== systemStart || !node || !Number.isSafeInteger(node.slot) ||
      node.slot < tip.slot || node.slot - tip.slot > 30)
    throw new Error("Cannot verify the local Yaci network and synchronized indexer.");
  const network = {id: "local", magic, systemStart};
  const provider = new YaciProvider(url.href, admin.href);
  return {
    provider, network, systemStart, tip,
    meshNetwork: customNetwork({name:"devnet", magic, systemStart:systemStart*1000,
      slotLengthMs:1000, epochLength:genesis.epoch_length}),
    async lookup(hash) {
      if (!isHash(hash)) throw new Error("A transaction hash must be 32 lowercase hex bytes.");
      const info = await get(url, "txs/"+hash, true);
      if (info === null) return "absent";
      if (info.hash!==hash || !(info.invalid===false || info.valid_contract===true) || info.invalid===true || info.valid_contract===false)
        throw new Error("The transaction was included but its script did not succeed.");
      let block = info.block ?? info.block_hash;
      if (!block && Number.isSafeInteger(info.block_height)) block = (await get(url, "blocks/"+info.block_height)).hash;
      if (!isHash(block)) throw new Error("The provider has not resolved the confirmation block.");
      const entries = await get(url, "blocks/"+block+"/txs");
      if (!Array.isArray(entries) || !entries.some(v => (typeof v === "string" ? v : v.tx_hash ?? v.hash) === hash))
        throw new Error("The reported block does not contain this transaction.");
      return "confirmed";
    }
  };
}

// Read-only; no public provider is ever constructed for a signing or submission route.
export async function receiptChain(expected, env = process.env) {
  if (expected.id === "local") {
    const chain = await localChain(env);
    return {provider:chain.provider, observed:chain.network, slotTimeZero:BigInt(chain.systemStart)*1000n};
  }
  if (env.INDEXER_URL?.trim() || env.CARDANO_NETWORK !== "preprod" ||
      !/^[a-zA-Z0-9-]+$/.test(env.DEMETER_API_KEY ?? ""))
    throw new Error("Configure a read-only Cardano Preprod provider for this receipt.");
  const url = "https://"+env.DEMETER_API_KEY+".cardano-preprod.blockfrost-m1.demeter.run/api/v0/";
  const genesis = await get(url, "genesis").catch(() => { throw new Error("The Preprod provider could not be verified."); });
  if (genesis.network_magic !== 1) throw new Error("The provider did not verify as Cardano Preprod.");
  return {provider:new BlockfrostProvider(url), observed:{id:"preprod", magic:1}};
}
