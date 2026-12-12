import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InvitationRepository } from "./invitation-repository.mjs";
import { spawn } from "node:child_process";

test("invitations persist and terminal states cannot be replayed", () => {
  const dir=mkdtempSync(join(tmpdir(),"daopact-inv-")),path=join(dir,"inv.sqlite");
  let repo=new InvitationRepository(path);
  const base={pactId:"pact",recipientEmail:"person@example.test",role:"founder",task:"review",inviterKeyHash:"a",inviterName:"Alice",inviterEmail:"alice@example.test",createdAt:100,expiresAt:200};
  try {
    repo.create({...base,id:"first",tokenHash:"a".repeat(64)});
    assert.equal(repo.getByTokenHash("a".repeat(64)).id,"first");
    assert.equal(repo.getByTokenHash("a".repeat(64)).token_hash,undefined);
    assert.throws(()=>repo.create({...base,id:"duplicate",tokenHash:"a".repeat(64)}));
    repo.transition("first","accepted",150,"founder-key");
    assert.throws(()=>repo.transition("first","accepted",151,"other-key"),/accepted/);
    repo.create({...base,id:"second",tokenHash:"b".repeat(64)});
    assert.throws(()=>repo.transition("second","accepted",200,"founder-key"),/expired/);
    repo.create({...base,id:"third",tokenHash:"c".repeat(64)});
    assert.throws(()=>repo.transition("third","accepted",150,"founder-key"));
    assert.equal(repo.getById("third").status,"pending");
    repo.close();repo=new InvitationRepository(path);
    assert.equal(repo.getById("first").acceptedKeyHash,"founder-key");
    assert.equal(repo.getById("second").status,"expired");
  } finally {repo.close();rmSync(dir,{recursive:true,force:true});}
});

test("concurrent processes cannot accept one invitation twice", async () => {
  const dir=mkdtempSync(join(tmpdir(),"daopact-race-")),path=join(dir,"inv.sqlite");
  const repo=new InvitationRepository(path);
  try {
    repo.create({id:"race",tokenHash:"d".repeat(64),pactId:"pact",recipientEmail:"person@example.test",role:"founder",task:"review",inviterKeyHash:"a",inviterName:"Alice",inviterEmail:"alice@example.test",createdAt:100,expiresAt:Date.now()+60000});
    const code=`import {InvitationRepository} from ${JSON.stringify(new URL('./invitation-repository.mjs',import.meta.url).href)}; const repo=new InvitationRepository(process.argv[1]);try{repo.transition('race','accepted',Date.now(),process.argv[2]);process.exitCode=0}catch{process.exitCode=1}finally{repo.close()}`;
    const run=key=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,["--input-type=module","-e",code,path,key],{stdio:"ignore"});p.on("error",reject);p.on("exit",resolve);});
    const outcomes=await Promise.all([run("wallet-a"),run("wallet-b")]);
    assert.deepEqual(outcomes.sort(),[0,1]);
    assert.ok(["wallet-a","wallet-b"].includes(repo.getById("race").acceptedKeyHash));
  } finally {repo.close();rmSync(dir,{recursive:true,force:true});}
});

test("durable actor and recipient rate limits survive restart and permit expiry",()=>{
 const dir=mkdtempSync(join(tmpdir(),"daopact-limit-")),path=join(dir,"inv.sqlite");
 let repo=new InvitationRepository(path);
 const now=3600001;
 const invite=(n,recipient,actor="a",at=now)=>({id:"attempt-"+n,tokenHash:n.toString(16).padStart(64,"0"),
   pactId:"pact-"+n,recipientEmail:recipient,role:"observer",task:"Review",inviterKeyHash:actor,inviterName:"Alice",
   inviterEmail:"sender@example.test",createdAt:at,expiresAt:at+7200000});
 try{
  for(let n=1;n<=3;n++)repo.createForDelivery(invite(n,"recipient@example.test"));
  repo.close();repo=new InvitationRepository(path);
  assert.throws(()=>repo.createForDelivery(invite(4,"RECIPIENT@example.test","b")),/rate limit/);
  for(let n=4;n<=10;n++)repo.createForDelivery(invite(n,"person-"+n+"@example.test"));
  assert.throws(()=>repo.createForDelivery(invite(11,"other@example.test")),/rate limit/);
  const later=repo.createForDelivery(invite(12,"recipient@example.test","a",now+3600001));
  assert.equal(later.deliveryStatus,"sending");
  repo.refreshStates(now+3661001);
  assert.equal(repo.getById(later.id).deliveryStatus,"unknown");
 }finally{repo.close();rmSync(dir,{recursive:true,force:true});}
});
