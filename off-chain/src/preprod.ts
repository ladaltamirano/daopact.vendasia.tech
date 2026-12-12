import { core } from "@meshsdk/core";
import type { TransactionInfo, UTxO } from "@meshsdk/core";

const endpoints = {
  demeter: "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/",
  blockfrost: "https://cardano-preprod.blockfrost.io/api/v0/",
} as const;

export interface PreprodConfig {
  network?: string;
  apiKey?: string;
  provider?: string;
}

export function preprodConfig(env: Record<string, string | undefined>): PreprodConfig {
  return {
    network: env.CARDANO_NETWORK,
    provider: env.BLOCKFROST_PROVIDER,
    apiKey: env.BLOCKFROST_PROJECT_ID?.trim() || (
      !env.BLOCKFROST_PROVIDER || env.BLOCKFROST_PROVIDER === "demeter"
        ? env.DEMETER_API_KEY?.trim()
        : undefined
    ),
  };
}

type PreprodErrorCode = "not-configured" | "unauthorized" | "unavailable" | "wrong-network" | "not-found";
class PreprodError extends Error {
  constructor(readonly code: PreprodErrorCode, message: string) {
    super(message);
  }
}

const hexHash = "[0-9a-f]{64}";
const transaction = new RegExp(`^txs/${hexHash}(?:/utxos)?$`);
const block = new RegExp(`^blocks/(?:${hexHash}|[0-9]+)(?:/txs)?$`);
const addressUtxos = /^addresses\/addr_test1[a-z0-9]+\/utxos\?count=100&order=asc(?:&page=[2-5])?$/;

/** Server-only, read-only transport. The key is never part of a URL. */
export function createPreprodReader(config: PreprodConfig, request: typeof fetch = fetch,
  options: {allowSubmit?: boolean} = {}) {
  if (config.network !== "preprod")
    throw new PreprodError("not-configured", "Set CARDANO_NETWORK=preprod in .env.local to enable the Preprod provider.");
  const provider = config.provider ?? "demeter";
  if (provider !== "demeter" && provider !== "blockfrost")
    throw new PreprodError("not-configured", "Set BLOCKFROST_PROVIDER to demeter or blockfrost in .env.local.");
  const key = config.apiKey;
  if (!key || !/^[a-z0-9_-]{1,256}$/i.test(key))
    throw new PreprodError("not-configured", "Set a valid BLOCKFROST_PROJECT_ID in .env.local.");

  const base = endpoints[provider];
  const headers = { project_id: key, accept: "application/json" };

  async function providerRequest(path: string, payload?: Uint8Array): Promise<any> {
    let response: Response;
    try {
      response = await request(new URL(path, base), {
        method: payload ? "POST" : "GET",
        headers: payload ? {...headers, "content-type":"application/cbor"} : headers,
        body: payload ? Buffer.from(payload) : undefined,
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
    } catch {
      throw new PreprodError("unavailable", "Preprod provider could not be reached. Check connectivity and retry.");
    }
    if ([401, 403].includes(response.status))
      throw new PreprodError("unauthorized", "Preprod provider rejected the key. Check the provider and project key in .env.local.");
    if (response.status === 404 && path !== "genesis")
      throw new PreprodError("not-found", "This output or transaction was not found on Preprod.");
    if (!response.ok)
      throw new PreprodError("unavailable", "Preprod provider is unavailable or rate limited. Retry later.");
    try {
      if (!payload) return await response.json();
      const answer = (await response.text()).trim();
      return /^[a-f0-9]{64}$/.test(answer) ? answer : JSON.parse(answer);
    } catch { throw new PreprodError("unavailable", "Preprod provider returned an unreadable response."); }
  }

  async function get(path: string): Promise<any> {
    if (!["genesis", "blocks/latest", "epochs/latest/parameters"].includes(path) &&
        !transaction.test(path) && !block.test(path) && !addressUtxos.test(path))
      throw new Error("Unsupported Preprod read operation.");
    return providerRequest(path);
  }

  async function verifyNetwork() {
    const genesis = await get("genesis");
    if (genesis?.network_magic !== 1)
      throw new PreprodError("wrong-network", "The provider returned a different network. Use a Cardano Preprod key.");
    return { id: "preprod" as const, magic: 1 as const };
  }

  function checkedHash(hash: string) {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid transaction hash.");
    return hash;
  }

  async function fetchTxInfo(hash: string): Promise<Pick<TransactionInfo, "block" | "fees" | "validContract">> {
    const result = await get("txs/" + checkedHash(hash));
    return {
      block: result?.block ?? result?.block_hash,
      fees: result?.fees ?? result?.fee,
      validContract: result?.valid_contract ?? (typeof result?.invalid === "boolean" ? !result.invalid : undefined),
    };
  }

  async function fetchUTxOs(hash: string, index?: number): Promise<UTxO[]> {
    const result = await get("txs/" + checkedHash(hash) + "/utxos");
    if (!Array.isArray(result?.outputs)) throw new Error("Provider did not return transaction outputs.");
    return result.outputs.filter((row: any) => index === undefined || row.output_index === index)
      .map((row: any) => ({
        input: { txHash: hash, outputIndex: row.output_index },
        output: {
          address: row.address,
          amount: row.amount,
          dataHash: row.data_hash ?? undefined,
          plutusData: row.inline_datum ?? undefined,
          scriptHash: row.reference_script_hash ?? undefined,
        },
      }));
  }
  async function fetchAddressUTxOs(address: string): Promise<UTxO[]> {
    const results: UTxO[] = [];
    for(let page=1;page<=5;page++) {
      let data;
      try { data=await get("addresses/"+address+"/utxos?count=100&order=asc"+(page===1?"":"&page="+page)); }
      catch(error) {
        if(error instanceof PreprodError && error.code==="not-found" && page===1) return [];
        throw error;
      }
      if(!Array.isArray(data)) throw new Error("Preprod returned an invalid UTxO page.");
      for(const row of data) {
        if(!/^[0-9a-f]{64}$/.test(row?.tx_hash) || !Number.isSafeInteger(row?.output_index) ||
            row.output_index<0 || !Array.isArray(row.amount))
          throw new Error("Preprod returned an invalid address output.");
        if (row.address !== undefined && row.address !== address)
          throw new Error("Preprod returned an output for a different address.");
        results.push({input:{txHash:row.tx_hash,outputIndex:row.output_index},
          output:{address,amount:row.amount,dataHash:row.data_hash??undefined,
            plutusData:row.inline_datum??undefined,scriptHash:row.reference_script_hash??undefined}});
      }
      if(data.length<100) return results;
    }
    throw new Error("Use a dedicated test wallet with fewer Preprod outputs.");
  }

  async function lookup(hash: string): Promise<"confirmed" | "absent"> {
    let info;
    try { info=await get("txs/"+checkedHash(hash)); }
    catch(error) {
      if(error instanceof PreprodError && error.code==="not-found") return "absent";
      throw error;
    }
    if (info?.hash!==hash || info.invalid===true || info.valid_contract===false ||
        (info.invalid!==false && info.valid_contract!==true))
      throw new Error("Preprod has not verified successful execution for this transaction.");
    const blockHash=checkedHash(info.block??info.block_hash);
    const included=await get("blocks/"+blockHash+"/txs");
    if(!Array.isArray(included)||!included.some(row=>row===hash||row?.hash===hash||row?.tx_hash===hash))
      throw new Error("Preprod did not confirm inclusion in the reported block.");
    return "confirmed";
  }

  async function submitTx(cbor: string): Promise<string> {
    if (!options.allowSubmit) throw new Error("Preprod submission is disabled.");
    if (!/^(?:[a-f0-9]{2})+$/.test(cbor) || cbor.length>131072)
      throw new Error("Invalid signed Preprod transaction.");
    const tx = core.deserializeTx(cbor);
    if (!tx.witnessSet().vkeys()?.values().length)
      throw new Error("A signed transaction is required.");
    const hash=checkedHash(tx.body().hash());
    await verifyNetwork();
    const accepted = await providerRequest("tx/submit", Buffer.from(cbor, "hex"));
    if (accepted !== hash) throw new Error("The provider did not acknowledge this transaction hash.");
    return hash;
  }

  return { get, verifyNetwork, fetchTxInfo, fetchUTxOs, fetchAddressUTxOs, lookup,
    ...(options.allowSubmit ? {submitTx} : {}) };
}

export async function preprodStatus(config: PreprodConfig, request: typeof fetch = fetch) {
  try {
    const { magic } = await createPreprodReader(config, request).verifyNetwork();
    return { network: "preprod", status: "verified", genesisMagic: magic,
      message: "Cardano Preprod provider verified (genesis magic 1). Treasury transactions remain disabled in this mode." };
  } catch (error) {
    if (error instanceof PreprodError)
      return { network: "preprod", status: error.code, message: error.message };
    return { network: "preprod", status: "unavailable", message: "The Preprod provider could not be verified." };
  }
}

/** Wallet network ID alone is never accepted as Preprod evidence. */
export async function verifyPreprod(keyHash: string, utxos: string[], collateral: string[],
  config: PreprodConfig, request: typeof fetch = fetch) {
 const reader = createPreprodReader(config, request);
 if(!Array.isArray(utxos)||!utxos.length||!Array.isArray(collateral)||utxos.length+collateral.length>100)
   throw new Error("Provide between one and 100 wallet UTxOs, including collateral.");
 await reader.verifyNetwork();
 const collateralRefs=new Set<string>(),seen=new Set<string>(),verified=new Map<string,{coins:bigint;pure:boolean}>();
 const transactions=new Map<string,any>();
 for(const [list,isCollateral]of [[utxos,false],[collateral,true]] as const)for(const hex of list){
  if(typeof hex!=="string"||hex.length>20000||!/^[0-9a-f]+$/i.test(hex))throw new Error("Invalid wallet UTxO encoding.");
  const u=core.deserializeTxUnspentOutput(hex),input=u.input(),output=u.output(),hash=input.transactionId(),index=Number(input.index()),address=output.address().toBech32();
  const id=`${hash}#${index}`;
  if(core.deserializeBech32Address(address).pubKeyHash!==keyHash)throw new Error("Wallet UTxO does not belong to the verified payment key.");
  if(isCollateral)collateralRefs.add(id);else if(seen.has(id))throw new Error("Duplicate wallet UTxO.");else seen.add(id);
  if(verified.has(id))continue;
  if(!transactions.has(hash))transactions.set(hash,await reader.get(`txs/${hash}/utxos`));
  const live=await reader.get(`addresses/${address}/utxos?count=100&order=asc`);
  if(!Array.isArray(live)||!live.some((o:any)=>o.tx_hash===hash&&o.output_index===index))throw new Error("Wallet UTxO is not currently unspent on this Preprod provider (or is outside its first page).");
  const actual=transactions.get(hash)?.outputs?.find((o:any)=>o.output_index===index);
  const value=actual?.amount?.find((a:any)=>a.unit==="lovelace")?.quantity;
  if(actual?.address!==address||typeof value!=="string"||!/^\d+$/.test(value)||BigInt(value)!==output.amount().coin())throw new Error("Wallet output does not match the provider's Preprod transaction output.");
  verified.set(id,{coins:BigInt(value),pure:actual.amount.length===1});
 }
 let feeFunds=0n,collateralFunds=0n;
 for(const [ref,v]of verified){if(collateralRefs.has(ref)){if(v.pure)collateralFunds+=v.coins;}else feeFunds+=v.coins;}
 return {network:"preprod",genesisMagic:1,verifiedUtxos:verified.size,feeFunds:feeFunds.toString(),pureAdaCollateral:collateralFunds.toString(),notice:"Read-only availability snapshot. Fee and collateral sufficiency must be recalculated for the actual transaction; outputs may be spent after this check."};
}
