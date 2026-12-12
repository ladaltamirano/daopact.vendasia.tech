import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { MeshWallet, core } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";
import { fixture } from "../off-chain/dist/treasury.js";

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const serverFile=fileURLToPath(new URL("./server.mjs",import.meta.url));
async function disposableWallet(){
  const words=MeshWallet.brew(),w=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(words)?words:String(words).split(" ")}});
  await w.init();
  const address=await w.getChangeAddress();
  return {w,address,keyHash:core.deserializeBech32Address(address).pubKeyHash};
}
async function freePort(){
  const s=createServer().listen(0,"127.0.0.1");
  await once(s,"listening");const port=s.address().port;
  await new Promise((resolve,reject)=>s.close(error=>error?reject(error):resolve()));
  return port;
}
function deferredStop(p){
  if(p.exitCode!==null||p.signalCode!==null)return Promise.resolve();
  p.kill();return once(p,"exit");
}
async function start(dir,port,{mock=true,legacy=false,dbFile="app.sqlite"}={}){
  const base="http://127.0.0.1:"+port;
  let log="";
  const p=spawn(process.execPath,[serverFile,...(mock?["--local-test-wallets"]:[])],{
    cwd:dir,
    env:{...process.env,PORT:String(port),XDG_STATE_HOME:dir,DAOPACT_IDENTITY_DB:join(dir,dbFile),
      DAOPACT_INVITATIONS_DB:join(dir,legacy?"legacy.sqlite":"absent-legacy.sqlite"),
      DAOPACT_MAIL_MODE:"disabled",DAOPACT_INVITATION_BASE_URL:""},stdio:["ignore","pipe","pipe"]});
  for(const stream of [p.stdout,p.stderr])stream.setEncoding("utf8").on("data",chunk=>log+=chunk);
  for(let i=0;i<100;i++){
    if(p.exitCode!==null)break;
    try{if((await fetch(base+"/api/capacity",{signal:AbortSignal.timeout(500)})).ok)break;}catch{}
    await pause(40);
  }
  try{assert.equal((await fetch(base+"/api/capacity",{signal:AbortSignal.timeout(1000)})).status,200);}
  catch(error){await deferredStop(p);throw new Error("Test server did not start: "+log,{cause:error});}
  return {
    stop:()=>deferredStop(p),
    async post(path,body={},token,origin=base){
      const response=await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,
        ...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
      const json=await response.json();
      return {ok:response.ok,status:response.status,json};
    }
  };
}
async function sign(app,wallet,role) {
  const c=await app.post("/api/challenge",{address:wallet.address,role});
  assert.equal(c.ok,true,c.json.error);
  const proof=await wallet.w.signData(c.json.payload,wallet.address);
  const v=await app.post("/api/verify",{nonce:c.json.nonce,signed:proof});
  assert.equal(v.ok,true,v.json.error);
  assert.equal((await app.post("/api/verify",{nonce:c.json.nonce,signed:proof})).ok,false);
  return v.json;
}
const tokenFrom=(url)=>new URLSearchParams(new URL(url).hash.slice(1)).get("invite");
const details=(pactId,role="founder",name="invitee")=>({pactId,role,email:name+"@example.test",inviterName:"Synthetic founder",
  inviterEmail:"sender@example.test",task:"Review the proposed assignment."});

test("I3a HTTP: private drafts, mock delivery, wallet binding, lifecycle and restart", {timeout:90000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),"daopact-i3a-http-")),port=await freePort();
  let app;
  try {
    app=await start(dir,port);
    const [owner,founder,observer,accreditor,treasurer]=await Promise.all(Array.from({length:5},disposableWallet));
    const o=await sign(app,owner,"founder"),f=await sign(app,founder,"founder"),s=await sign(app,observer,"observer");
    const a=await sign(app,accreditor,"accreditor"),t=await sign(app,treasurer,"treasurer");
    const draft=fixture(2);
    draft.period="Synthetic private pact";
    draft.founders=[owner,founder].map(({address,keyHash})=>({address,keyHash}));draft.accreditor=accreditor.keyHash;
    draft.contributions={[owner.keyHash]:"3",[founder.keyHash]:"1"};
    const created=await app.post("/api/pacts/create",{draft},o.token);
    assert.equal(created.ok,true,created.json.error);
    const {pact}=created.json;
    const owned2=await app.post("/api/pacts/create",{draft:{...draft,period:"Second private pact"}},o.token);
    assert.equal(owned2.ok,true,owned2.json.error);
    assert.equal((await app.post("/api/pacts/list",{},o.token)).json.pacts.length,2);
    assert.deepEqual((await app.post("/api/pacts/list",{},s.token)).json.pacts,[]);
    assert.equal((await app.post("/api/pacts/get",{id:pact.id},s.token)).ok,false);
    assert.equal((await app.post("/api/pacts/update",{id:pact.id,draft},f.token)).ok,false);
    assert.equal((await app.post("/api/pacts/get",{id:pact.id},o.token,"http://example.test")).status,403);
    assert.equal((await app.post("/api/progress/status",{pactId:pact.id},o.token)).json.status,"not-built");

    const create=(role,name,extra={})=>app.post("/api/invitations/create",{...details(pact.id,role,name),...extra},o.token);
    const sent=await create("founder","one",{targetKeyHash:founder.keyHash});
    assert.equal(sent.ok,true,sent.json.error);
    assert.equal(sent.json.invitation.deliveryStatus,"mock-accepted");
    const invite=tokenFrom(sent.json.testInvitationUrl), id=sent.json.invitation.id;
    assert.match(invite,/^[0-9a-f]{64}$/);
    assert.equal((await create("founder","one",{targetKeyHash:founder.keyHash})).ok,false);
    assert.equal((await app.post("/api/invitations/revoke",{pactId:owned2.json.pact.id,id},o.token)).ok,false);
    assert.equal((await app.post("/api/invitations/list",{pactId:pact.id},s.token)).ok,false);
    assert.equal((await app.post("/api/invitations/accept",{invitationToken:invite},s.token)).ok,false);
    assert.equal((await app.post("/api/invitations/accept",{invitationToken:invite,pactId:owned2.json.pact.id},f.token)).ok,false);
    assert.equal((await app.post("/api/invitations/accept",{invitationToken:invite,role:"observer"},f.token)).ok,false);
    assert.equal((await app.post("/api/invitations/accept",{invitationToken:invite,recipientEmail:"wrong@example.test"},f.token)).ok,false);
    assert.deepEqual((await app.post("/api/invitations/inbox",{email:"one@example.test"},s.token)).json.invitations,[]);
    const anonymous=await app.post("/api/invitations/claim",{invitationToken:invite});
    assert.equal(anonymous.json.invitation.proposedRole,"founder");
    assert.equal(JSON.stringify(anonymous.json).includes(invite),false);
    assert.equal((await app.post("/api/invitations/claim",{claimId:id},s.token)).ok,false);
    assert.equal((await app.post("/api/invitations/claim",{invitationToken:invite},f.token)).ok,true);
    assert.equal((await app.post("/api/invitations/inbox",{},f.token)).json.invitations.length,1);
    assert.equal((await app.post("/api/pacts/get",{id:pact.id},f.token)).ok,false);
    assert.equal((await app.post("/api/review",{draft,pactId:pact.id,approve:true},f.token)).ok,false);

    const race=await Promise.all(Array.from({length:4},()=>app.post("/api/invitations/accept",{claimId:id},f.token)));
    assert.equal(race.filter(x=>x.ok).length,1,race.map(x=>x.json.error).join("; "));
    assert.deepEqual(race.find(x=>x.ok).json.pact.roles,["founder"]);
    const duplicateMembership=await create("founder","different-mailbox");
    assert.equal(duplicateMembership.ok,true,duplicateMembership.json.error);
    const duplicateResult=await app.post("/api/invitations/accept",{invitationToken:tokenFrom(duplicateMembership.json.testInvitationUrl)},f.token);
    assert.equal(duplicateResult.ok,false);
    assert.match(duplicateResult.json.error,/already holds the proposed role/);
    assert.equal((await app.post("/api/review",{draft,pactId:pact.id,approve:true},f.token)).ok,true);
    assert.equal((await app.post("/api/invitations/claim",{invitationToken:invite})).ok,false);
    assert.equal((await app.post("/api/invitations/list",{pactId:pact.id},f.token)).json.invitations.length,0);

    for(const [role,name,session,target] of [["observer","reader",s,undefined],["accreditor","attestor",a,accreditor.keyHash],
      ["treasurer","payer",t,treasurer.keyHash]]){
      const mail=await create(role,name,{targetKeyHash:target});
      assert.equal(mail.ok,true,mail.json.error);
      const result=await app.post("/api/invitations/accept",{invitationToken:tokenFrom(mail.json.testInvitationUrl)},session.token);
      assert.equal(result.ok,true,result.json.error);
      assert.deepEqual(result.json.pact.roles,[role]);
      assert.equal((await app.post("/api/review",{draft,pactId:pact.id,approve:true},session.token)).ok,false);
    }
    assert.equal((await app.post("/api/progress/prepare",{pactId:pact.id,action:"open",draft},s.token)).ok,false);
    assert.equal((await app.post("/api/progress/status",{pactId:pact.id},s.token)).json.status,"not-built");
    assert.equal((await app.post("/api/invitations/create",details(pact.id,"treasurer","another"),f.token)).ok,false);

    for(const [name,state] of [["decline","declined"],["revoke","revoked"],["expire","expired"]]){
      const pending=await create("observer",name);
      assert.equal(pending.ok,true,pending.json.error);
      const tok=tokenFrom(pending.json.testInvitationUrl), record=pending.json.invitation;
      if(name==="decline")assert.equal((await app.post("/api/invitations/decline",{invitationToken:tok})).ok,true);
      if(name==="revoke")assert.equal((await app.post("/api/invitations/revoke",{id:record.id,pactId:pact.id},o.token)).ok,true);
      if(name==="expire"){
        const db=new DatabaseSync(join(dir,"app.sqlite"));
        db.prepare("UPDATE invitations SET expires_at=? WHERE id=?").run(Date.now()-1,record.id);db.close();
      }
      const replay=await app.post("/api/invitations/accept",{invitationToken:tok},s.token);
      assert.equal(replay.ok,false);assert.match(replay.json.error,new RegExp(state));
    }
    const db=new DatabaseSync(join(dir,"app.sqlite"),{readOnly:true});
    assert.notEqual(db.prepare("SELECT token_hash AS stored FROM invitations WHERE id=?").get(id).stored,invite);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pact_memberships WHERE pact_id=? AND role='founder'").get(pact.id).n,1);
    db.close();
    assert.equal((await app.post("/api/disconnect",{},f.token)).ok,true);
    assert.equal((await app.post("/api/pacts/list",{},f.token)).ok,false);
    await app.stop();
    const offline=new DatabaseSync(join(dir,"app.sqlite"));
    offline.prepare("VACUUM INTO ?").run(join(dir,"restored.sqlite"));
    offline.close();
    app=await start(dir,port,{dbFile:"restored.sqlite"});
    assert.equal((await app.post("/api/pacts/list",{},o.token)).ok,false);
    const returned=await sign(app,founder,"founder"),ownerReturned=await sign(app,owner,"founder");
    assert.equal(returned.identityId,f.identityId);
    assert.equal((await app.post("/api/pacts/list",{},returned.token)).json.pacts[0].id,pact.id);
    assert.equal((await app.post("/api/pacts/list",{},ownerReturned.token)).json.pacts.length,2);
    const empty=await sign(app,observer,"founder");
    assert.equal((await app.post("/api/review",{draft,pactId:pact.id,approve:true},empty.token)).ok,false);
    const last=await app.post("/api/invitations/list",{pactId:pact.id},ownerReturned.token);
    assert.ok(last.json.invitations.some(row=>row.id===id&&row.status==="accepted"));
  } finally {if(app)await app.stop();rmSync(dir,{recursive:true,force:true});}
});

test("I3a HTTP: disabled mail creates no invitation; separate legacy storage is not replaced", {timeout:40000},async()=>{
  const dir=mkdtempSync(join(tmpdir(),"daopact-i3a-disabled-")),port=await freePort();
  let app;
  try{
    const wallet=await disposableWallet();
    app=await start(dir,port,{mock:false});
    const o=await sign(app,wallet,"founder"),created=await app.post("/api/pacts/create",{draft:fixture(2)},o.token);
    assert.equal(created.ok,true,created.json.error);
    const pactId=created.json.pact.id;
    const attempt=await app.post("/api/invitations/create",details(pactId,"observer","off"),o.token);
    assert.equal(attempt.ok,false);assert.match(attempt.json.error,/not configured/);
    assert.deepEqual((await app.post("/api/invitations/list",{pactId},o.token)).json.invitations,[]);
    await app.stop();
    const legacy=new DatabaseSync(join(dir,"legacy.sqlite"));
    legacy.exec("CREATE TABLE preserved (sentinel TEXT); INSERT INTO preserved VALUES ('untouched')");
    legacy.close();
    app=await start(dir,port,{mock:true,legacy:true});
    const f=await sign(app,wallet,"founder");
    assert.equal((await app.post("/api/pacts/get",{id:pactId},f.token)).ok,true);
    const blocked=await app.post("/api/invitations/create",details(pactId,"observer","off"),f.token);
    assert.match(blocked.json.error,/requires migration/);
    const read=new DatabaseSync(join(dir,"legacy.sqlite"),{readOnly:true});
    assert.equal(read.prepare("SELECT sentinel FROM preserved").get().sentinel,"untouched");read.close();
  }finally{if(app)await app.stop();rmSync(dir,{recursive:true,force:true});}
});
