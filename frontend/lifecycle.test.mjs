import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeshWallet, TxBuilder, core, customNetwork } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";
import { fixture, fingerprint } from "../off-chain/dist/treasury.js";
import { createLifecycle } from "./lifecycle.mjs";

async function diagnosticCase(t,{expired=false,consumed=false,preprod=false}={}) {
  const directory=await mkdtemp(join(tmpdir(),"daopact-progress-test-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  async function wallet(){
    const b=MeshWallet.brew();
    const w=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(b)?b:String(b).split(" ")}});
    await w.init();
    const address=await w.getChangeAddress();
    return {w,address,keyHash:core.deserializeBech32Address(address).pubKeyHash};
  }
  const [founder,payer]=await Promise.all([wallet(),wallet()]);
  const key=f=>({address:f.address,keyHash:f.keyHash});
  const draft=fixture(1);
  draft.founders=[key(founder)];draft.contributions={[founder.keyHash]:"0"};
  const draftHash=await fingerprint(draft), ids=new Map([[draftHash,new Set([founder.keyHash])]]);
  const ref={txHash:"c".repeat(64),outputIndex:0};
  const utxo={input:ref,output:{address:payer.address,amount:[{unit:"lovelace",quantity:"10000000"}]}};
  const clock=Math.floor(Date.now()/1000)-30;
  const network=preprod?{id:"preprod",magic:1}:{id:"local",magic:42,systemStart:clock};
  const meshNetwork=preprod?"preprod":customNetwork({name:"devnet",magic:42,systemStart:clock*1000,slotLengthMs:1000,epochLength:600});
  const body=core.TransactionBody.fromCore({inputs:[{txId:ref.txHash,index:0}],
    outputs:[{address:payer.address,value:{coins:9800000n}}],fee:200000n,
    requiredExtraSignatures:[founder.keyHash]});
  const tx=await new TxBuilder({network:meshNetwork}).fromCbor(
    new core.Transaction(body,new core.TransactionWitnessSet()).toCbor(),{knownUtxos:[utxo]});
  await tx.sign({signers:[founder.w,payer.w]});assert.equal(tx.missing.length,0);
  const history=[];
  let onChain=false, statusError=false;
  const chain={
    network,meshNetwork,tip:{time:clock+20},slotTimeZero:1655683200000,
    async lookup(hash){assert.equal(hash,tx.txHash);history.push("lookup");
      if(statusError)throw new Error("indexer down");
      return onChain ? "confirmed" : "absent";},
    provider:{
      fetchAddressUTxOs:async()=>consumed?[]:[utxo],
      fetchUTxOs:async()=>[utxo],
      async submitTx(bytes){assert.equal(core.deserializeTx(bytes).body().hash(),tx.txHash);history.push("send");throw new Error("lost response");}
    }
  };
  const id="a".repeat(48),record={version:1,id,draft,draftHash,network,payer:key(payer),
    seed:ref,evidence:"e".repeat(64),
    ...(preprod?{preprodMapping:{slotTimeZero:"1655683200000",capacity:{network:"preprod",maxFounders:1,evidenceReference:"Synthetic test policy"}}}:{}),
    current:{status:"ready",hash:tx.txHash,action:"open",from:Date.now()-3600,
      until:Date.now()+(expired?-1000:60000),attempted:false,built:tx.toJSON()}};
  const path=join(directory,id+".json");
  await writeFile(path,JSON.stringify(record),{mode:0o600});
  const create=()=>createLifecycle({port:9999,approvals:ids,directory,getChain:async()=>chain});
  const treasurer={...key(payer),role:"treasurer"};
  return {tx,id,path,history,ids,draft,draftHash,create,treasurer,setSeen:()=>onChain=true,setError:()=>statusError=true,setConsumed:()=>consumed=true};
}

test("reopens signed progress after rebuilding the service and looks up hash before any retry",async t=>{
  const x=await diagnosticCase(t),body={id:x.id,hash:x.tx.txHash};
  const first=await x.create().handle("submit",body,x.treasurer);
  assert.equal(first.status,"provider-failed");assert.deepEqual(x.history,["lookup","send"]);
  const saved=JSON.parse(await readFile(x.path,"utf8"));
  assert.equal(saved.current.attempted,true);assert.equal(saved.current.hash,x.tx.txHash);
  const reopened=x.create();
  const duplicate=await reopened.handle("submit",body,x.treasurer);
  assert.equal(duplicate.status,"provider-failed");
  assert.deepEqual(x.history,["lookup","send","lookup"]);
  x.setSeen();
  const recovered=await reopened.handle("submit",{...body,retry:true},x.treasurer);
  assert.equal(recovered.status,"confirmed");
  assert.equal(recovered.openingHash,x.tx.txHash);
  assert.deepEqual(x.history,["lookup","send","lookup","lookup"]);
});

for (const [label,opts] of [["expired",{expired:true}],["stale",{consumed:true}]]) {
  test(label+" body drops persisted witnesses and reviews without submitting",async t=>{
    const x=await diagnosticCase(t,opts);
    const result=await x.create().handle("status",{id:x.id},x.treasurer);
    assert.equal(result.status,label);assert.equal(result.reviewed,0);assert.equal(result.partial,undefined);
    assert.equal(x.ids.has(x.draftHash),false);
    const saved=JSON.parse(await readFile(x.path,"utf8"));
    assert.equal(saved.current.built,undefined);assert.equal(saved.current.hash,x.tx.txHash);
    assert.deepEqual(x.history,label==="expired"?["lookup"]:["lookup","lookup"]);
  });
}

test("transport failure is not an authoritative absence and cannot trigger a send",async t=>{
  const x=await diagnosticCase(t);x.setError();
  await assert.rejects(x.create().handle("submit",{id:x.id,hash:x.tx.txHash},x.treasurer),/could not check the transaction hash/);
  assert.deepEqual(x.history,["lookup"]);
});


test("refuses to lock an opening that already fails the requested payout minimum",async t=>{
  const x=await diagnosticCase(t);
  const invalid={...x.draft,minimumOutput:"900000000"};
  const hash=await fingerprint(invalid);
  x.ids.set(hash,new Set(invalid.founders.map(f=>f.keyHash)));
  await assert.rejects(x.create().handle("prepare",{
    action:"open",draft:invalid,reserveLockAcknowledged:true,
    seed:{txHash:"c".repeat(64),outputIndex:0},evidence:"e".repeat(64)
  },x.treasurer),/payout is below the minimum/);
  assert.deepEqual(x.history,[]);
});

test("Preprod stops retrying when inputs disappear until the same hash is confirmed", async t=>{
  const x=await diagnosticCase(t,{preprod:true}),body={id:x.id,hash:x.tx.txHash};
  assert.equal((await x.create().handle("submit",body,x.treasurer)).status,"provider-failed");
  x.setConsumed();
  await assert.rejects(x.create().handle("submit",{...body,retry:true},x.treasurer),/Check the original hash/);
  assert.deepEqual(x.history,["lookup","send","lookup","lookup"]);
  const saved=JSON.parse(await readFile(x.path,"utf8"));
  assert.equal(saved.current.hash,x.tx.txHash);
  assert.ok(saved.current.built);
  x.setSeen();
  assert.equal((await x.create().handle("status",body,x.treasurer)).status,"confirmed");
  assert.equal(x.history.filter(step=>step==="send").length,1);
});
