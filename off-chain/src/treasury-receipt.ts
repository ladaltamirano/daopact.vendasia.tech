import {serializeData} from "@meshsdk/core";
import type {IFetcher,UTxO} from "@meshsdk/core";
import {deriveTreasury,treasuryState} from "./treasury-protocol.js";
import type {TreasurySeed,TreasurySlotMapping} from "./treasury-protocol.js";
import {simulate} from "./treasury.js";
import type {Draft} from "./treasury.js";

export interface TreasuryReceiptRequest {
 draft:Draft; mapping:TreasurySlotMapping; seed:TreasurySeed;
 openingHash:string; closingHash:string; evidence:string;
}
const love=(u:UTxO)=>BigInt(u.output.amount.find(a=>a.unit==="lovelace")?.quantity??"0");
/** No wallet is needed. A public pact manifest is checked against chain history. */
export async function readTreasuryReceipt(provider:IFetcher & {get(path:string):Promise<any>},request:TreasuryReceiptRequest,verifyNetwork:()=>Promise<void>){
 await verifyNetwork();
 const {draft,mapping,seed,openingHash,closingHash,evidence}=request;
 if(!/^[0-9a-f]{64}$/.test(openingHash)||!/^[0-9a-f]{64}$/.test(closingHash))throw new Error("Supply opening and closing transaction hashes.");
 const pact=deriveTreasury(draft,seed,mapping);
 async function transaction(hash:string){
  const [info,raw,io,outputs]=await Promise.all([provider.fetchTxInfo(hash),provider.get("txs/"+hash),provider.get("txs/"+hash+"/utxos"),provider.fetchUTxOs(hash)]);
  let block = raw.block ?? raw.block_hash ?? info.block;
  if(!block && Number.isSafeInteger(raw.block_height))block=(await provider.get("blocks/"+raw.block_height)).hash;
  if(!block) throw new Error("Provider returned no confirmation block. Fields: "+Object.keys(raw).join(","));
  const included = await provider.get("blocks/"+block+"/txs");
  if(!Array.isArray(included)||!included.some((entry:any)=>(typeof entry==="string"?entry:entry.tx_hash??entry.hash)===hash))
   throw new Error("Transaction hash is absent from its reported confirmation block.");
  if(!Array.isArray(io.inputs))throw new Error("Provider did not return transaction inputs.");
  const inputs:UTxO[]=await Promise.all(io.inputs.filter((i:any)=>!i.collateral&&!i.reference).map(async(i:any)=>{
   const candidates=await provider.fetchUTxOs(i.tx_hash,i.output_index);
   const resolved=candidates.find(u=>u.input.txHash===i.tx_hash&&u.input.outputIndex===i.output_index);
   if(!resolved)throw new Error("Provider did not resolve an originating transaction output.");
   return resolved;
  }));
  const fees = String(raw.fees ?? raw.fee ?? info.fees);
  if(!/^[0-9]+$/.test(fees))throw new Error("Provider did not return transaction fees.");
  return {...info,hash,block,fees,validContract: typeof raw.invalid === "boolean" ? !raw.invalid : info.validContract,inputs,outputs};
 }
 const [opening,closing]=await Promise.all([transaction(openingHash),transaction(closingHash)]);
 if(opening.hash!==openingHash||closing.hash!==closingHash||!opening.block||!closing.block||opening.validContract===false||closing.validContract===false)
  throw new Error("Both transactions must be confirmed successful transactions.");
 const hasToken=(u:UTxO)=>u.output.amount.some(a=>a.unit===pact.unit&&a.quantity==="1");
 const initial=opening.outputs.filter(hasToken),final=closing.outputs.filter(hasToken),previous=closing.inputs.filter(hasToken);
 const exact=(u:UTxO,phase:"open"|"accredited"|"closed",amount:string)=>u.output.address===pact.address&&u.output.amount.length===2&&love(u)===BigInt(amount)&&u.output.plutusData===serializeData(treasuryState(draft,mapping,phase,phase==="open"?"":evidence),"Mesh");
 if(initial.length!==1||!exact(initial[0],"open",draft.treasury)||opening.inputs.some(hasToken)||!opening.inputs.some(u=>u.input.txHash===seed.txHash&&u.input.outputIndex===seed.outputIndex))
  throw new Error("Opening transaction does not establish this one-shot treasury identity.");
 if(final.length!==1||previous.length!==1||!exact(final[0],"closed",draft.reserve)||!exact(previous[0],"accredited",draft.treasury))
  throw new Error("Closing transaction does not preserve this pact's state identity and terms.");
 const accreditation=await transaction(previous[0].input.txHash);
 if(!accreditation.block||accreditation.validContract===false||accreditation.inputs.filter(hasToken).length!==1||
    !accreditation.inputs.some(u=>u.input.txHash===openingHash&&u.input.outputIndex===initial[0].input.outputIndex))
  throw new Error("Accreditation does not descend from the opening transaction.");
 const result=simulate(draft);
 for(const row of result.payouts){
  const paid=closing.outputs.filter(u=>u.output.address===row.address);
  if(row.createsOutput?paid.length!==1||paid[0].output.amount.length!==1||love(paid[0])!==BigInt(row.amount):paid.length!==0)
   throw new Error("Founder payout does not match the agreed distribution.");
 }
 const externalInputs=closing.inputs.filter(u=>!hasToken(u));
 const beneficiaryAddresses=new Set(draft.founders.map(f=>f.address));
 const change=closing.outputs.filter(u=>!hasToken(u)&&!beneficiaryAddresses.has(u.output.address));
 const fee=BigInt(closing.fees);
 if(externalInputs.reduce((s,u)=>s+love(u),0n)!==change.reduce((s,u)=>s+love(u),0n)+fee)
  throw new Error("External fee funding does not reconcile with fees and change.");
 return {status:"confirmed" as const,closingHash,openingHash,accreditationHash:accreditation.hash,stateUnit:pact.unit,initialFunds:draft.treasury,mode:draft.mode,criterion:draft.criterion,
  payouts:result.payouts,totalPaid:result.distributable,reserve:draft.reserve,reserveLocked:true,fee:closing.fees,externalInputs,feeChange:change,block:closing.block,
  notice:"The accreditor certifies external sales data. The retained reserve has no recovery path in this MVP. Confirmation is one observed inclusion, not finality."};
}
