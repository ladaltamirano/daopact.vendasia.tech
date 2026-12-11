import { expect, it } from "vitest";
import { MeshWallet, core } from "@meshsdk/core";
import { verifyPreprod } from "./preprod.js";
it("fails closed without explicit preprod and private provider configuration",async()=>{
 await expect(verifyPreprod("",[],[],{})).rejects.toThrow("CARDANO_NETWORK");
 await expect(verifyPreprod("",[],[],{network:"preprod"})).rejects.toThrow("DEMETER");
 await expect(verifyPreprod("",[],[],{network:"preprod",apiKey:"private",indexerUrl:"http://local"})).rejects.toThrow("clear local");
});
it("checks genesis and owned current outputs against an injected provider, without trusting wallet balance",async()=>{
 const brewed=MeshWallet.brew(),w=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(brewed)?brewed:String(brewed).split(" ")}});await w.init();
 const address=await w.getChangeAddress(),keyHash=core.deserializeBech32Address(address).pubKeyHash,hash="a".repeat(64);
 const make=(i:number,coins:bigint)=>core.TransactionUnspentOutput.fromCore([{txId:hash,index:i},{address,value:{coins}}] as any).toCbor();
 const utxo=make(0,10000000n),collateral=make(1,5000000n);
 const outputs=[0,1].map(i=>({output_index:i,address,amount:[{unit:"lovelace",quantity:i===0?"10000000":"5000000"}]}));
 let magic=1,unspent=true;
 const fetcher=async(url:any)=>new Response(JSON.stringify(String(url).endsWith('/genesis')?{network_magic:magic}:String(url).includes('/addresses/')?(unspent?[{tx_hash:hash,output_index:0},{tx_hash:hash,output_index:1}]:[]):{outputs}),{status:200});
 const config={network:"preprod",apiKey:"test-fixture"};
 const result=await verifyPreprod(keyHash,[utxo],[collateral],config,fetcher as typeof fetch);
 expect(result.feeFunds).toBe("10000000");expect(result.pureAdaCollateral).toBe("5000000");
 magic=2;await expect(verifyPreprod(keyHash,[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("genesis");magic=1;
 unspent=false;await expect(verifyPreprod(keyHash,[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("currently unspent");unspent=true;
 await expect(verifyPreprod("b".repeat(56),[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("payment key");
 await expect(verifyPreprod(keyHash,[utxo,utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("Duplicate");
});
