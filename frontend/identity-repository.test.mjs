import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IdentityRepository } from "./identity-repository.mjs";
import { InvitationRepository } from "./invitation-repository.mjs";

test("verified identities persist across restarts and remain distinct",()=>{
  const dir=mkdtempSync(join(tmpdir(),"daopact-identity-")),path=join(dir,"identity.sqlite");
  let repo=new IdentityRepository(path);
  try {
    const first=repo.resolveVerifiedIdentity("cardano-testnet","a".repeat(56));
    const second=repo.resolveVerifiedIdentity("cardano-testnet","b".repeat(56));
    assert.notEqual(first.id,second.id);
    const pact=repo.createDraft(first.id,{period:"Example"});
    assert.equal(pact.isOwner,true);
    assert.deepEqual(pact.roles,[]);
    assert.equal(repo.getPact(pact.id,second.id),null);
    assert.equal(repo.listPacts(second.id).length,0);
    assert.throws(()=>repo.updateDraft(pact.id,second.id,{period:"Unauthorized"}));
    repo.updateDraft(pact.id,first.id,{period:"Updated"});
    assert.throws(()=>repo.resolveVerifiedIdentity("cardano-testnet","not-a-key"));
    repo.close();repo=new IdentityRepository(path);
    assert.equal(repo.resolveVerifiedIdentity("cardano-testnet","a".repeat(56)).id,first.id);
    assert.equal(repo.listPacts(first.id)[0].draft.period,"Updated");
  } finally {repo.close();rmSync(dir,{recursive:true,force:true});}
});

test("accepted invitation and membership commit together",()=>{
 const dir=mkdtempSync(join(tmpdir(),"daopact-membership-")),path=join(dir,"shared.sqlite");
 const repo=new IdentityRepository(path),invites=new InvitationRepository(path);
 try{
  const owner=repo.resolveVerifiedIdentity("cardano-testnet","a".repeat(56));
  const founder=repo.resolveVerifiedIdentity("cardano-testnet","b".repeat(56));
  const stranger=repo.resolveVerifiedIdentity("cardano-testnet","c".repeat(56));
  const pact=repo.createDraft(owner.id,{founders:[{keyHash:founder.keyHash}],accreditor:"d".repeat(56)});
  const hash="f".repeat(64);
  invites.create({id:"inv",tokenHash:hash,pactId:pact.id,recipientEmail:"person@example.test",role:"founder",task:"review",inviterKeyHash:owner.keyHash,inviterName:"Owner",inviterEmail:"owner@example.test",createdAt:100,expiresAt:200});
  assert.throws(()=>repo.acceptInvitation(hash,stranger.id,150),/not authorized/);
  assert.equal(invites.getById("inv").status,"pending");
  assert.deepEqual(repo.acceptInvitation(hash,founder.id,150).roles,["founder"]);
  assert.equal(invites.getById("inv").status,"accepted");
  assert.throws(()=>repo.acceptInvitation(hash,founder.id,151),/unavailable/);
 }finally{invites.close();repo.close();rmSync(dir,{recursive:true,force:true});}
});
