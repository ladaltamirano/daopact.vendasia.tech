import {it,expect} from "vitest";
import {core,MeshWallet,TxBuilder} from "@meshsdk/core";
import {exportTreasuryTransaction,importTreasuryWitnesses} from "./treasury-transactions.js";
it("verifies signatures over the same body and counts repeated witnesses once",async()=>{
 const wallets=await Promise.all([1,2].map(async()=>{const brewed=MeshWallet.brew();const w=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(brewed)?brewed:String(brewed).split(" ")}});await w.init();return w;}));
 const addresses=await Promise.all(wallets.map(w=>w.getChangeAddress()));
 const keys=addresses.map(a=>core.deserializeBech32Address(a).pubKeyHash);
 const ref={txHash:"f".repeat(64),outputIndex:0};
 const utxo={input:ref,output:{address:addresses[0],amount:[{unit:"lovelace",quantity:"10000000"}]}};
 const make=(fee:bigint)=>new core.Transaction(core.TransactionBody.fromCore({inputs:[{txId:ref.txHash,index:0}],outputs:[{address:addresses[0],value:{coins:10000000n-fee}}],fee,requiredExtraSignatures:keys} as any),new core.TransactionWitnessSet()).toCbor();
 const builder=new TxBuilder({network:"preprod"});
 const tx=await builder.fromCbor(make(200000n),{knownUtxos:[utxo]});
 const hash=tx.txHash;expect(tx.missing).toHaveLength(2);
 await tx.sign({signers:wallets[0]});expect(tx.missing).toHaveLength(1);
 const shared=exportTreasuryTransaction(tx);await importTreasuryWitnesses(tx,shared);expect(tx.missing).toHaveLength(1);
 const second=await builder.fromCbor(make(200000n),{knownUtxos:[utxo]});await second.sign({signers:wallets[1]});
 await importTreasuryWitnesses(tx,exportTreasuryTransaction(second));expect(tx.missing).toHaveLength(0);expect(tx.txHash).toBe(hash);
 const wrong=JSON.stringify({version:1,txHash:hash,tx:make(300000n)});
 await expect(importTreasuryWitnesses(tx,wrong)).rejects.toThrow("hash mismatch");
 expect(tx.txHash).toBe(hash);
});

import {TreasuryDelivery} from "./treasury-transactions.js";
import type {BuiltTx} from "@meshsdk/core";
it("checks the hash before retrying an uncertain submission and coalesces concurrent calls",async()=>{
 let sends=0,seen=false,reads=0;
 const tx={missing:[],txHash:"a".repeat(64),validity:{until:2000},inputs:[],submit:async()=>{sends++;throw new Error("timeout");}} as unknown as BuiltTx;
 const delivery=new TreasuryDelivery(tx,{lookup:async()=>{reads++;return seen?"confirmed":"absent";},currentTime:async()=>1000,unspent:async()=>true});
 const first=delivery.submit(),second=delivery.submit();expect(first).toBe(second);
 expect(await first).toBe("provider-failed");expect(sends).toBe(1);
 seen=true;expect(await delivery.submit()).toBe("confirmed");expect(sends).toBe(1);expect(reads).toBe(2);
});
it("blocks expired, consumed and cancelled transactions without resubmitting",async()=>{
 let sends=0;
 const tx={missing:[],txHash:"a".repeat(64),validity:{until:2000},inputs:[],submit:async()=>{sends++;}} as unknown as BuiltTx;
 const chain={lookup:async()=>"absent" as const,currentTime:async()=>2000,unspent:async()=>true};
 expect(await new TreasuryDelivery(tx,chain).submit()).toBe("expired");
 expect(await new TreasuryDelivery(tx,{...chain,currentTime:async()=>1000,unspent:async()=>false}).submit()).toBe("stale");
 const cancelled=new TreasuryDelivery(tx,chain);cancelled.cancel();expect(await cancelled.submit()).toBe("cancelled");expect(sends).toBe(0);
 const broken=new TreasuryDelivery(tx,{...chain,lookup:async()=>{throw new Error("provider unavailable");}});
 expect(await broken.submit()).toBe("provider-failed");expect(sends).toBe(0);
});
