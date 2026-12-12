import { expect, it, vi } from "vitest";
import { MeshWallet, core } from "@meshsdk/core";
import { createPreprodReader, preprodConfig, preprodStatus, verifyPreprod } from "./preprod.js";
it("fails closed without explicit preprod and private provider configuration",async()=>{
 await expect(verifyPreprod("",[],[],{})).rejects.toThrow("CARDANO_NETWORK");
 await expect(verifyPreprod("",[],[],{network:"preprod"})).rejects.toThrow("BLOCKFROST_PROJECT_ID");
 await expect(verifyPreprod("",[],[],{network:"preprod",provider:"unrecognized",apiKey:"private"})).rejects.toThrow("BLOCKFROST_PROVIDER");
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
 magic=2;await expect(verifyPreprod(keyHash,[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("different network");magic=1;
 unspent=false;await expect(verifyPreprod(keyHash,[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("currently unspent");unspent=true;
 await expect(verifyPreprod("b".repeat(56),[utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("payment key");
 await expect(verifyPreprod(keyHash,[utxo,utxo],[],config,fetcher as typeof fetch)).rejects.toThrow("Duplicate");
});

it("sends the key only in an auth header to the selected provider", async () => {
 const key = "synthetic-header-only";
 const read = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
   expect(String(input)).toBe("https://cardano-preprod.blockfrost.io/api/v0/genesis");
   expect(String(input)).not.toContain(key);
   expect(new Headers(init?.headers).get("project_id")).toBe(key);
   expect(init?.redirect).toBe("error");
   return Response.json({network_magic:1});
 });
 const cfg = preprodConfig({CARDANO_NETWORK:"preprod", BLOCKFROST_PROVIDER:"blockfrost",
   BLOCKFROST_PROJECT_ID:key, DEMETER_API_KEY:"legacy", INDEXER_URL:"http://127.0.0.1:8080"});
 const reader = createPreprodReader(cfg,read);
 await expect(reader.verifyNetwork()).resolves.toEqual({id:"preprod",magic:1});
 await expect(reader.get("https://outside.example/genesis")).rejects.toThrow("Unsupported");
 expect(read).toHaveBeenCalledTimes(1);
 expect(preprodConfig({BLOCKFROST_PROVIDER:"blockfrost",DEMETER_API_KEY:"legacy"}).apiKey).toBeUndefined();
 expect(preprodConfig({DEMETER_API_KEY:"legacy"}).apiKey).toBe("legacy");
});

it("normalizes provider errors without returning a response body or exception text", async () => {
 const key = "synthetic-secret-not-for-errors";
 const cfg = {network:"preprod",apiKey:key};
 const attempts = [
   ["unauthorized", async () => new Response(key,{status:401})],
   ["unavailable", async () => {throw new Error(key);}],
   ["unavailable", async () => new Response(key,{status:200})],
   ["wrong-network", async () => Response.json({network_magic:2})],
 ] as const;
 for (const [status,request] of attempts) {
   const result = await preprodStatus(cfg,request);
   expect(result.status).toBe(status);
   expect(JSON.stringify(result)).not.toContain(key);
 }
});

it("reads receipt fields and originating outputs without exposing a submit operation", async () => {
 const hash = "1".repeat(64), block = "2".repeat(64);
 const read = vi.fn(async (url: string | URL | Request) => Response.json(
   String(url).endsWith("/utxos")
     ? {outputs:[{output_index:0,address:"fixture",amount:[{unit:"lovelace",quantity:"2000000"}],inline_datum:"d87980"}]}
     : {hash,block,fees:"171111",valid_contract:true},
 ));
 const reader = createPreprodReader({network:"preprod",apiKey:"synthetic"},read);
 await expect(reader.fetchTxInfo(hash)).resolves.toEqual({block,fees:"171111",validContract:true});
 const [output] = await reader.fetchUTxOs(hash,0);
 expect(output.input).toEqual({txHash:hash,outputIndex:0});
 expect(output.output.plutusData).toBe("d87980");
 expect(output.output.amount).toEqual([{unit:"lovelace",quantity:"2000000"}]);
 await expect(reader.fetchUTxOs(hash,1)).resolves.toEqual([]);
 await expect(reader.get("tx/submit")).rejects.toThrow("Unsupported");
 expect(read).toHaveBeenCalledTimes(3);
});
