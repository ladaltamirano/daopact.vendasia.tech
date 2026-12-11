import { core } from "@meshsdk/core";
export interface PreprodConfig { network?: string; apiKey?: string; indexerUrl?: string }
/** Read-only provider verification. Wallet network ID alone is never accepted as preprod evidence. */
export async function verifyPreprod(keyHash:string, utxos:string[], collateral:string[], config:PreprodConfig, request:typeof fetch=fetch) {
 if(config.network!=="preprod"||config.indexerUrl?.trim())throw new Error("Set CARDANO_NETWORK=preprod and clear local INDEXER_URL before preprod verification.");
 if(!config.apiKey||!/^[a-z0-9-]+$/i.test(config.apiKey))throw new Error("Configure a private DEMETER_API_KEY on the server.");
 if(!Array.isArray(utxos)||!utxos.length||!Array.isArray(collateral)||utxos.length+collateral.length>100)throw new Error("Provide between one and 100 wallet UTxOs, including collateral.");
 const base=`https://${config.apiKey}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`;
 async function read(path:string):Promise<any>{try{const response=await request(base+path,{signal:AbortSignal.timeout(10000)});if(!response.ok)throw new Error();return await response.json();}catch{throw new Error("Preprod provider request failed. Check server configuration and retry.");}}
 const genesis=await read('/genesis');if(genesis.network_magic!==1)throw new Error("Provider genesis is not Cardano preprod.");
 const collateralRefs=new Set<string>(),seen=new Set<string>(),verified=new Map<string,{coins:bigint;pure:boolean}>();
 const transactions=new Map<string,any>();
 for(const [list,isCollateral]of [[utxos,false],[collateral,true]] as const)for(const hex of list){
  if(typeof hex!=="string"||hex.length>20000||!/^[0-9a-f]+$/i.test(hex))throw new Error("Invalid wallet UTxO encoding.");
  const u=core.deserializeTxUnspentOutput(hex),input=u.input(),output=u.output(),hash=input.transactionId(),index=Number(input.index()),address=output.address().toBech32();
  const id=`${hash}#${index}`;
  if(core.deserializeBech32Address(address).pubKeyHash!==keyHash)throw new Error("Wallet UTxO does not belong to the verified payment key.");
  if(isCollateral)collateralRefs.add(id);else if(seen.has(id))throw new Error("Duplicate wallet UTxO.");else seen.add(id);
  if(verified.has(id))continue;
  if(!transactions.has(hash))transactions.set(hash,await read(`/txs/${hash}/utxos`));
  const live=await read(`/addresses/${address}/utxos?count=100&order=asc`);
  if(!Array.isArray(live)||!live.some((o:any)=>o.tx_hash===hash&&o.output_index===index))throw new Error("Wallet UTxO is not currently unspent on this preprod provider (or is outside its first page).");
  const actual=transactions.get(hash)?.outputs?.find((o:any)=>o.output_index===index);
  const value=actual?.amount?.find((a:any)=>a.unit==="lovelace")?.quantity;
  if(actual?.address!==address||typeof value!=="string"||!/^\d+$/.test(value)||BigInt(value)!==output.amount().coin())throw new Error("Wallet output does not match the provider's preprod transaction output.");
  verified.set(id,{coins:BigInt(value),pure:actual.amount.length===1});
 }
 let feeFunds=0n,collateralFunds=0n;
 for(const [ref,v]of verified){if(collateralRefs.has(ref)){if(v.pure)collateralFunds+=v.coins;}else feeFunds+=v.coins;}
 return {network:"preprod",genesisMagic:1,verifiedUtxos:verified.size,feeFunds:feeFunds.toString(),pureAdaCollateral:collateralFunds.toString(),notice:"Read-only availability snapshot. Fee and collateral sufficiency must be recalculated for the actual transaction; outputs may be spent after this check."};
}
