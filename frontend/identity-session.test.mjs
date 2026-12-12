import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MeshWallet } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";
import { Onboarding } from "../off-chain/dist/onboarding.js";
import { IdentityRepository } from "./identity-repository.mjs";

test("signed sessions resolve the same persisted identity after restart",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"daopact-session-")),path=join(dir,"identities.sqlite");
 let store=new IdentityRepository(path);
 try{
  const words=MeshWallet.brew(),wallet=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(words)?words:String(words).split(" ")}});
  await wallet.init();const address=await wallet.getChangeAddress();
  let auth=new Onboarding("http://localhost:3000"),challenge=auth.challenge(address,"founder");
  const first=await auth.verify(challenge.nonce,await wallet.signData(challenge.payload,address));
  const id=store.resolveVerifiedIdentity("cardano-testnet",first.keyHash).id;
  auth.disconnect(first.token);assert.throws(()=>auth.session(first.token),/expired/);
  store.close();store=new IdentityRepository(path);auth=new Onboarding("http://localhost:3000");
  challenge=auth.challenge(address,"founder");const second=await auth.verify(challenge.nonce,await wallet.signData(challenge.payload,address));
  assert.equal(store.resolveVerifiedIdentity("cardano-testnet",second.keyHash).id,id);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("expired wallet sessions and cancelled or mismatched proofs cannot resolve a session",async()=>{
 const words=MeshWallet.brew(),wallet=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(words)?words:String(words).split(" ")}});
 await wallet.init();const address=await wallet.getChangeAddress();
 let now=10000;const auth=new Onboarding("http://localhost:3000",()=>now);
 const unused=auth.challenge(address,"observer");
 now=unused.expires;
 await assert.rejects(auth.verify(unused.nonce,await wallet.signData(unused.payload,address)),/Challenge expired/);
 const observed=auth.challenge(address,"observer");
 const wrong=await wallet.signData("aabb",address);
 await assert.rejects(auth.verify(observed.nonce,wrong),/does not prove/);
 await assert.rejects(auth.verify(observed.nonce,await wallet.signData(observed.payload,address)),/already used/);
 const latest=auth.challenge(address,"observer");
 const session=await auth.verify(latest.nonce,await wallet.signData(latest.payload,address));
 assert.equal(auth.session(session.token).role,"observer");
 now=session.expires;
 assert.throws(()=>auth.session(session.token),/Session expired/);
});
