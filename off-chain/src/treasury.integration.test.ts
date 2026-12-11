import { MeshWallet, YaciProvider, core } from "@meshsdk/core";
import { describe, it, expect, vi } from "vitest";
import { TreasuryDelivery, TreasuryTransactions, exportTreasuryTransaction, importTreasuryWitnesses } from "./treasury-transactions.js";
import type { TreasuryDeliveryChain } from "./treasury-transactions.js";
import type { BuiltTx } from "@meshsdk/core";
import {readTreasuryReceipt} from "./treasury-receipt.js";
import { fixture, simulate } from "./treasury.js";
import { resolveNetwork } from "./node.js";
// Exercise only an explicitly selected disposable local chain, never .env.local or a public provider.
const url=process.env.INDEXER_URL?.trim();
const adminUrl=process.env.YACI_ADMIN_URL??"http://localhost:10000";
function localEndpoint(value:string):URL {
 const parsed=new URL(value);
 if(parsed.protocol!=="http:"||!["localhost","127.0.0.1","[::1]"].includes(parsed.hostname)||parsed.username||parsed.password)
  throw new Error("Treasury acceptance requires an HTTP loopback Yaci endpoint.");
 return parsed;
}
const sameRef=(a:{txHash:string;outputIndex:number},b:{txHash:string;outputIndex:number})=>
 a.txHash===b.txHash&&a.outputIndex===b.outputIndex;

function yaciEndpoint(root:URL,path:string):URL {
 return new URL(root.href.replace(/\/+$/, "")+"/"+path);
}

function differingFounderPayments(close:BuiltTx,addresses:string[]):string {
 const tx=core.deserializeTx(close.tx);
 const body=tx.body();
 const changes=new Map(addresses.map((address,index)=>[address,index===0?1_000_000n:-1_000_000n]));
 body.setOutputs(body.outputs().map(item=>{
  const delta=changes.get(item.address().toBech32());
  if(delta===undefined)return item;
  changes.delete(item.address().toBech32());
  return new core.TransactionOutput(item.address(),new core.Value(item.amount().coin()+delta));
 }));
 expect(changes.size).toBe(0);
 tx.setBody(body);
 expect(tx.body().hash()).not.toBe(close.txHash);
 return tx.toCbor();
}
// Mesh freezes BuiltTx instances; emulate a transport failure without changing the body or witnesses.
function withSubmit(transaction:BuiltTx,submit:BuiltTx["submit"]):BuiltTx {
 return new Proxy(transaction,{get(target,key){return key==="submit"?submit:Reflect.get(target,key,target);}});
}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function poll<T>(read:()=>Promise<T>,ok:(v:T)=>boolean):Promise<T>{
 for(let n=0;n<90;n++){try{const v=await read();if(ok(v))return v;}catch{}await sleep(1000);}
 throw new Error("Yaci did not reach the required state.");
}
(url?describe:describe.skip)("Treasury period on Yaci",()=>{
 for(const count of [1,2,3])it("opens, accredits and closes with "+count+" founders",async()=>{
  const api=localEndpoint(url!);
  const admin=localEndpoint(adminUrl);
  const provider=new YaciProvider(api.href,admin.href);
  async function wallet(){const brewed=MeshWallet.brew();const w=new MeshWallet({networkId:0,fetcher:provider,submitter:provider,key:{type:"mnemonic",words:Array.isArray(brewed)?brewed:String(brewed).split(" ")}});await w.init();return w;}
  const payer=await wallet(),founders=await Promise.all(Array.from({length:count},()=>wallet())),accreditor=await wallet();
  const address=await payer.getChangeAddress();await provider.addressTopup(address,"10");await provider.addressTopup(address,"10000");
  const funds=await poll(()=>provider.fetchAddressUTxOs(address),v=>v.length>=2);
  const network=await resolveNetwork({network:"preprod",networkId:0,provider:{kind:"yaci",url:api.href,adminUrl:admin.href},mnemonic:[]},provider);
  const block=await provider.get("blocks/latest");const zero=BigInt(Number(block.time)*1000-Number(block.slot)*1000);
  const now=Number(block.time)*1000,start=now+25000,end=start+18000;
  const draft=fixture(count);draft.validFrom=new Date(start).toISOString();draft.validUntil=new Date(end).toISOString();
  draft.founders=await Promise.all(founders.map(async w=>{const address=await w.getChangeAddress();return {address,keyHash:core.deserializeBech32Address(address).pubKeyHash};}));
  draft.accreditor=core.deserializeBech32Address(await accreditor.getChangeAddress()).pubKeyHash;
  draft.contributions=Object.fromEntries(draft.founders.map((f,i)=>[f.keyHash,String(count===2?(i===0?3:1):count-i)]));
  const seed=funds.find(u=>BigInt(u.output.amount[0].quantity)>10000000n)!.input;
  const mapping={network:"preprod" as const,slotTimeZero:zero,source:"Ephemeral Yaci clock, not preprod evidence",capacity:{network:"preprod" as const,maxFounders:3,evidenceReference:"Synthetic local fixture, not measured capacity"}};
  const context={provider,network,wallet:payer,draft,seed,mapping,reserveLockAcknowledged:true};
  const transactions=new TreasuryTransactions(context);
  expect(()=>new TreasuryTransactions({...context,draft:{...draft,reserve:String(BigInt(draft.treasury)+1n)}})).toThrow(/reserve exceeds treasury/i);
  const open=await transactions.build("open",{from:now,until:start});
  await open.sign({signers:payer});expect(open.missing.length).toBe(count);
  await expect(open.submit()).rejects.toThrow();
  for(const w of founders)await open.sign({signers:w});
  const exported=exportTreasuryTransaction(open);await importTreasuryWitnesses(open,exported);expect(open.missing.length).toBe(0);
  await open.submit();
  async function state(hash:string){return (await poll(()=>provider.fetchUTxOs(hash),v=>v.some(u=>u.output.address===transactions.pact.address))).find(u=>u.output.address===transactions.pact.address)!;}
  const opened=await state(open.txHash);
  await sleep(Math.max(0,start-Date.now()+1500));
  const evidence="e".repeat(64);
  const accredit=await transactions.build("accredit",{from:start,until:end},opened,evidence);
  await accredit.sign({signers:[payer,accreditor]});await accredit.submit();const accredited=await state(accredit.txHash);
  await sleep(Math.max(0,end-Date.now()+1500));
  const close=await transactions.build("close",{from:end,until:end+120000},accredited,evidence);
  if(count===2){
   // Yaci evaluates the agreed close first; the otherwise balanced alternate split must fail Plutus evaluation.
   expect((await provider.evaluateTx(close.tx)).map(result=>result.tag)).toContain("SPEND");
   const counterexample=differingFounderPayments(close,draft.founders.map(founder=>founder.address));
   const rejectedEvaluation=await fetch(yaciEndpoint(api,"utils/txs/evaluate"),{
    method:"POST",headers:{"Content-Type":"application/cbor"},body:counterexample,
    redirect:"error",signal:AbortSignal.timeout(10000)
   });
   const failureText=await rejectedEvaluation.text();
   expect(failureText).not.toContain('"EvaluationResult"');
   expect(failureText).toMatch(/EvaluationFailure|ScriptFailure|script.{0,80}(failed|failure|execution)|validator.{0,80}(failed|failure)|Plutus.{0,80}(failed|failure)/i);
   const alternate=await transactions.build("close",{from:end,until:end+119000},accredited,evidence);
   expect(alternate.txHash).not.toBe(close.txHash);
   await alternate.sign({signers:[payer,...founders]});

   const events:string[]=[];
   const chain:TreasuryDeliveryChain={
    lookup:async(hash)=>{
     events.push("lookup:"+hash);
     const response=await fetch(yaciEndpoint(api,"txs/"+hash),{redirect:"error",signal:AbortSignal.timeout(10000)});
     if(response.status===404)return "absent";
     if(!response.ok)throw new Error("Yaci transaction lookup failed with HTTP "+response.status+".");
     const raw=await response.json();
     const observed=raw.hash??raw.tx_hash;
     if(observed!==hash||raw.invalid===true)throw new Error("Yaci returned different or invalid transaction metadata.");
     return "confirmed";
    },
    currentTime:async()=>Date.now(),
    unspent:async(refs)=>{
     const current=new Map<string,Awaited<ReturnType<YaciProvider["fetchAddressUTxOs"]>>>();
     for(const ref of refs){
      const origin=(await provider.fetchUTxOs(ref.txHash,ref.outputIndex)).find(utxo=>sameRef(utxo.input,ref));
      if(!origin)throw new Error("Yaci did not return the transaction's originating output.");
      const address=origin.output.address;
      if(!current.has(address))current.set(address,await provider.fetchAddressUTxOs(address));
      if(!current.get(address)!.some(utxo=>sameRef(utxo.input,ref)))return false;
     }
     return true;
    }
   };
   const send=vi.fn(async()=>{
    events.push("submit:"+close.txHash);
    await close.submit();
    throw new Error("Simulated loss of the response after Yaci accepted the close.");
   });
   const delivery=new TreasuryDelivery(withSubmit(close,send),chain);
   await close.sign({signers:[payer,founders[0]]});
   expect(close.missing).toHaveLength(1);
   await expect(delivery.submit()).rejects.toThrow("Required transaction signatures are missing.");
   expect(events).toEqual([]);
   // Exercise the actual ledger gate as well as the application's preflight.
   const ledgerRejection=await fetch(yaciEndpoint(api,"tx/submit"),{
    method:"POST",headers:{"Content-Type":"text/plain"},body:close.partialTx,
    redirect:"error",signal:AbortSignal.timeout(10000)
   });
   expect([400,422,500]).toContain(ledgerRejection.status);
   expect(await ledgerRejection.text()).toMatch(/MissingVKeyWitnesses|MissingRequiredSigners|missing.+(witness|signer)/i);
   await close.sign({signers:founders[1]});
   expect(close.missing).toHaveLength(0);
   const first=delivery.submit();
   const duplicate=delivery.submit();
   expect(first).toBe(duplicate);
   expect(await first).toBe("provider-failed");
   expect(send).toHaveBeenCalledTimes(1);
   expect(events).toEqual(["lookup:"+close.txHash,"submit:"+close.txHash]);
   await state(close.txHash);
   expect(await delivery.submit()).toBe("confirmed");
   expect(events).toEqual(["lookup:"+close.txHash,"submit:"+close.txHash,"lookup:"+close.txHash]);
   expect(send).toHaveBeenCalledTimes(1);
   const staleSend=vi.fn(alternate.submit.bind(alternate));
   expect(await new TreasuryDelivery(withSubmit(alternate,staleSend),chain).submit()).toBe("stale");
   expect(staleSend).not.toHaveBeenCalled();
   expect(events.at(-1)).toBe("lookup:"+alternate.txHash);
  }else{
   await close.sign({signers:[payer,...founders]});await Promise.all([close.submit(),close.submit()]);
  }
  const closed=await state(close.txHash);
  const liveState=await poll(()=>provider.fetchAddressUTxOs(transactions.pact.address),items=>items.some(utxo=>sameRef(utxo.input,closed.input)));
  expect(liveState.filter(utxo=>utxo.output.amount.some(asset=>asset.unit===transactions.pact.unit))).toHaveLength(1);
  expect(liveState.some(utxo=>sameRef(utxo.input,accredited.input))).toBe(false);
  expect(closed.output.amount.find(a=>a.unit==="lovelace")?.quantity).toBe(draft.reserve);
  const outputs=await provider.fetchUTxOs(close.txHash);
  const expected=count===1?["800000000"]:count===2?["500000000","300000000"]:["375000000","300000000","225000000"];
  expect(draft.founders.map(founder=>outputs.find(utxo=>utxo.output.address===founder.address)?.output.amount.find(asset=>asset.unit==="lovelace")?.quantity)).toEqual(expected);
  for(const row of simulate(draft).payouts)expect(outputs.find(u=>u.output.address===row.address)?.output.amount.map(a=>({unit:a.unit,quantity:a.quantity}))).toEqual([{unit:"lovelace",quantity:row.amount}]);
  const receipt=await readTreasuryReceipt(provider,{draft,mapping:{network:"preprod",slotTimeZero:zero,source:"Yaci test fixture",capacity:{network:"preprod",maxFounders:3,evidenceReference:"Synthetic fixture"}},seed:funds.find(u=>BigInt(u.output.amount[0].quantity)>10000000n)!.input,openingHash:open.txHash,closingHash:close.txHash,evidence},async()=>{const tip=await provider.get("blocks/latest");expect(Number(tip.slot)).toBeGreaterThan(0);});
  expect(receipt.totalPaid).toBe(simulate(draft).distributable);
  expect(receipt.stateUnit).toBe(transactions.pact.unit);
  expect(receipt.accreditationHash).toBe(accredit.txHash);
  expect(receipt.closingHash).toBe(close.txHash);
  expect(receipt.reserve).toBe(draft.reserve);
  expect(BigInt(receipt.fee)).toBe(close.fee);
  if(count===2)console.log("Yaci negative acceptance: off-rule payouts and missing witness rejected; uncertain concurrent close submitted once; hash checked before recovery; consumed competing input blocked.");
  await expect(transactions.build("close",{from:end,until:end+120000},accredited,evidence)).rejects.toThrow("consumed or changed");
  await expect(transactions.build("close",{from:start,until:end},accredited,evidence)).rejects.toThrow("outside");
  console.log(JSON.stringify({network:"yaci",founders:count,opening:open.txHash,accreditation:accredit.txHash,closing:close.txHash,reserve:draft.reserve,fee:close.fee.toString(),stateDatum:closed.output.plutusData}));
 },180000);
});
