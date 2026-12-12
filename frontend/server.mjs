import { resolve } from "node:path";
import { capacityPolicy, assertFounderCapacity } from "../off-chain/dist/capacity.js";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "../off-chain/node_modules/dotenv/lib/main.js";
import { preprodConfig, preprodStatus, verifyPreprod } from "../off-chain/dist/preprod.js";
const useTestWallets=process.argv.includes("--local-test-wallets");
if(!useTestWallets)loadEnv({path:fileURLToPath(new URL("../.env.local",import.meta.url)),override:false});
loadEnv({path:fileURLToPath(new URL("../.env",import.meta.url)),override:false});
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { createLifecycle } from "./lifecycle.mjs";
import { preprodChain, preprodSubmissionReady } from "./preprod-chain.mjs";
import { InvitationRepository } from "./invitation-repository.mjs";
import { IdentityRepository, permittedRole } from "./identity-repository.mjs";
import { createInvitationMailer } from "./invitation-mail.mjs";
import { createInvitationService } from "./invitation-service.mjs";
import { readFile } from "node:fs/promises";
import { Onboarding } from "../off-chain/dist/onboarding.js";
import { importDraft, fingerprint, canonicalDraft } from "../off-chain/dist/treasury.js";
const routes = new Map([["/",[new URL("./index.html",import.meta.url),"text/html"]],["/app.js",[new URL("./app.js",import.meta.url),"text/javascript"]],["/lifecycle-ui.js",[new URL("./lifecycle-ui.js",import.meta.url),"text/javascript"]],["/wallet.js",[new URL("./wallet.js",import.meta.url),"text/javascript"]],["/wallet-connector.mjs",[new URL("./wallet-connector.mjs",import.meta.url),"text/javascript"]], ["/my-pacts.js",[new URL("./my-pacts.js",import.meta.url),"text/javascript"]], ["/role-dashboard.js",[new URL("./role-dashboard.js",import.meta.url),"text/javascript"]],["/capacity.js",[new URL("../off-chain/dist/capacity.js",import.meta.url),"text/javascript"]],["/treasury.js",[new URL("../off-chain/dist/treasury.js",import.meta.url),"text/javascript"]]]);
const capacityFile=process.env.CAPACITY_REPORT_PATH ? resolve(fileURLToPath(new URL("../",import.meta.url)),process.env.CAPACITY_REPORT_PATH) : new URL("../config/treasury-capacity.json",import.meta.url);
const policy=capacityPolicy(JSON.parse(await readFile(capacityFile,"utf8")));
const port=Number(process.env.PORT ?? 3000),host=`127.0.0.1:${port}`;
const identities=new Onboarding(`http://${host}`),approvals=new Map();
const chainConfig = preprodConfig(process.env);
const preprodMode = !useTestWallets && chainConfig.network === "preprod";
const preprodWrite = preprodMode && preprodSubmissionReady(
 policy,process.env.DAOPACT_PREPROD_SUBMIT,process.env.CAPACITY_REPORT_PATH);
const lifecycle=createLifecycle({port,approvals,
 networkScope:preprodMode?"preprod":undefined,
 getChain:preprodMode ? () => preprodChain({config:chainConfig,capacity:policy.report,allowSubmit:preprodWrite}) : undefined,
});
let networkCheck, networkCheckTime = 0;
function activeNetwork() {
 if (!preprodMode) return {network:"local", status:"local",
  message:"Local mode. Planning needs no chain; transaction actions require a verified local Yaci devnet."};
 const now = Date.now();
 if (!networkCheck || now - networkCheckTime >= 15_000) {
  networkCheck = preprodStatus(chainConfig).then(result => preprodWrite && result.status==="verified"
   ? {...result,submissionEnabled:true,
      message:"Cardano Preprod provider verified (genesis magic 1). Treasury transactions require pact reviews and wallet signatures."}
   : {...result,submissionEnabled:false});
  networkCheckTime = now;
 }
 return networkCheck;
}
let invitations;
let identitiesStore;
const identityStore=()=>identitiesStore??=new IdentityRepository();
const invitationStore=()=>{
 if(invitations)return invitations;
 const path=identityStore().path,legacy=resolve(process.env.DAOPACT_INVITATIONS_DB??"./.state/invitations.sqlite");
 if(legacy!==path&&existsSync(legacy))throw new Error("Existing invitation storage requires migration before invitations can be enabled.");
 return invitations=new InvitationRepository(path);
};
const signedIdentity=token=>{
 const session=identities.session(token), identity=identityStore().resolveVerifiedIdentity("cardano-testnet",session.keyHash);
 return {...identity,session};
};
const mailer=createInvitationMailer(useTestWallets?{mockSend:async()=>{}}:{});
const invitationAction=createInvitationService({getIdentity:signedIdentity,identityStore,invitationStore,mailer,host,
 baseUrl:process.env.DAOPACT_INVITATION_BASE_URL});
function openedPact(id,identity){
 const pact=identityStore().getPact(id,identity.id);
 if(!pact)throw new Error("Pact not found or unavailable.");
 return pact;
}
const progressQueues=new Map();
async function inPactOrder(id,run){
 const next=(progressQueues.get(id)??Promise.resolve()).catch(()=>{}).then(run);
 progressQueues.set(id,next);
 try{return await next;}finally{if(progressQueues.get(id)===next)progressQueues.delete(id);}
}
function mayUsePact(pact,session){
 const ownerCanUseRole=pact.isOwner&&session.role!=="observer";
 return (ownerCanUseRole||pact.roles.includes(session.role))&&
  permittedRole(pact.draft,session.role,session.keyHash,pact.treasurerKeyHash??(pact.isOwner?session.keyHash:null));
}
async function progressAction(command,body,token){
 const identity=signedIdentity(token),{session}=identity;
 const storedPactId=typeof body.id==="string"?identityStore().pactIdForProgress(body.id):null;
 const pactId=body.pactId??storedPactId;
 if(!pactId)return lifecycle.handle(command,{...body,workspacePactId:null,newProgressId:null},session);
 if(storedPactId&&storedPactId!==pactId)
  throw new Error("Progress does not belong to the selected pact.");
 return inPactOrder(pactId,async()=>{
 let pact=openedPact(pactId,identity);
 if(body.id&&pact.progressId!==body.id)throw new Error("Progress does not belong to the selected pact.");
 const readOnly=command==="status"&&session.role==="observer"&&pact.roles.includes("observer");
 if(!readOnly&&!mayUsePact(pact,session))throw new Error("This verified wallet role is not authorized for the selected pact.");
 const hasProgress=pact.progressId&&await lifecycle.hasRecord(pact.progressId);
 if(!hasProgress&&command==="status")return {id:null,status:"not-built",nextAction:"open",workspacePactId:pactId};
 if(!hasProgress&&!(command==="prepare"&&body.action==="open"&&session.role==="treasurer"))
  throw new Error("This pact does not have opening progress.");
 if(body.draft&&canonicalDraft(importDraft(JSON.stringify(body.draft)))!==canonicalDraft(pact.draft))
  throw new Error("Save and review the current pact draft before preparing progress.");
 const priorTreasurer=pact.treasurerKeyHash;
 let reserved=false;
 if(!pact.progressId){
  pact=identityStore().reserveProgress(pact,identity.id,session.keyHash);
  reserved=true;
 }
 if(!hasProgress&&pact.treasurerKeyHash!==session.keyHash)
  throw new Error("Only the authorized treasurer can start progress.");
 try {
  return await lifecycle.handle(command,{...body,id:hasProgress?pact.progressId:undefined,
   draft:pact.draft,workspacePactId:pactId,newProgressId:hasProgress?null:pact.progressId,readOnly},session);
 } catch(error) {
  if(reserved&&!await lifecycle.hasRecord(pact.progressId))
   identityStore().releaseProgress(pact.id,pact.progressId,priorTreasurer);
  throw error;
 }
 });
}
const fixture=useTestWallets ? await import("./disposable-fixture.mjs") : null;
const headers={"Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'","X-Content-Type-Options":"nosniff","Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
const server=createServer(async(req,res)=>{
 const reply=(code,data)=>{res.writeHead(code,{...headers,"Content-Type":"application/json"});res.end(JSON.stringify(data));};
 if(req.headers.host!==host&&req.headers.host!==`localhost:${port}`){reply(403,{error:"Use the local application address."});return;}
 if(fixture && await fixture.fixtureRoute(req,res,reply,headers,host))return;
 if(req.method==="POST"){
  if(req.headers.origin!==`http://${req.headers.host}`){reply(403,{error:"Request origin must match this application."});return;}
  try{
   if(req.headers['content-type']!=="application/json")throw new Error("JSON requests are required.");
   let text="";for await(const chunk of req){text+=chunk;if(Buffer.byteLength(text)>245000)throw new Error("Request too large.");}
   const body=JSON.parse(text),token=(req.headers.authorization??"").replace(/^Bearer /,"");
   if(req.url==="/api/challenge"){reply(200,identities.challenge(body.address,body.role));return;}
   if(req.url==="/api/verify"){
    const session=await identities.verify(body.nonce,body.signed);
    try {const identity=identityStore().resolveVerifiedIdentity("cardano-testnet",session.keyHash);reply(200,{...session,identityId:identity.id});}
    catch(error){identities.disconnect(session.token);throw error;}
    return;
   }
   if(req.url==="/api/disconnect"){identities.disconnect(token);reply(200,{disconnected:true});return;}
   if(req.url==="/api/preprod"){
    if(useTestWallets)throw new Error("Preprod is disabled in the disposable browser fixture.");
    const session=identities.session(token);reply(200,await verifyPreprod(session.keyHash,body.utxos,body.collateral,chainConfig));return;
   }
   if(req.url==="/api/receipt"){reply(200,await lifecycle.receipt(body,{localOnly:useTestWallets}));return;}
   if(req.url==="/api/pacts/create"){
    const session=identities.session(token),store=identityStore(),identity=store.resolveVerifiedIdentity("cardano-testnet",session.keyHash),draft=importDraft(JSON.stringify(body.draft));
    reply(200,{pact:store.createDraft(identity.id,draft)});return;
   }
   if(req.url==="/api/pacts/list"){
    const session=identities.session(token),store=identityStore(),identity=store.resolveVerifiedIdentity("cardano-testnet",session.keyHash);
    reply(200,{pacts:store.listPacts(identity.id)});return;
   }
   if(req.url==="/api/pacts/update"){
    const session=identities.session(token),store=identityStore(),identity=store.resolveVerifiedIdentity("cardano-testnet",session.keyHash),draft=importDraft(JSON.stringify(body.draft));
    const pact=store.updateDraft(body.id,identity.id,draft);
    for(const key of approvals.keys())if(key.startsWith(pact.id+":"))approvals.delete(key);
    reply(200,{pact});return;
   }
   if(req.url==="/api/pacts/get"){
    const session=identities.session(token),store=identityStore(),identity=store.resolveVerifiedIdentity("cardano-testnet",session.keyHash),pact=store.getPact(body.id,identity.id);
    if(!pact)throw new Error("Pact not found or unavailable.");
    reply(200,{pact});return;
   }
   if(req.url?.startsWith("/api/invitations/")){
    const action=req.url.slice("/api/invitations/".length);
    reply(200,await invitationAction(action,body,token));return;
   }
   if(req.url?.startsWith("/api/progress/")){
    if (preprodMode && !preprodWrite)
     throw new Error("Preprod treasury transactions are disabled. A reviewed capacity policy and explicit activation are required.");
    const command=req.url.slice("/api/progress/".length);
    reply(200,await progressAction(command,body,token));return;
   }
   if(req.url==="/api/review"){
    const session=identities.session(token),draft=importDraft(JSON.stringify(body.draft)),hash=await fingerprint(draft);
    if(policy.status==="measured")assertFounderCapacity(policy.report,draft.founders.length);
    const founder=draft.founders.find(f=>f.keyHash===session.keyHash&&f.address===session.address);
    if(!founder||session.role!=="founder")throw new Error("Only a verified founder listed in this draft may review it.");
    const identity=body.pactId?signedIdentity(token):null;
    const pact=identity?openedPact(body.pactId,identity):null;
    if(pact&&(!mayUsePact(pact,session)||(!body.revoke&&canonicalDraft(draft)!==canonicalDraft(pact.draft))))
      throw new Error("Save the draft and open it as an authorized founder before review.");
    const approvalKey=pact?pact.id+":"+hash:hash;
    if(body.revoke)approvals.delete(approvalKey);
    if(body.approve){
      if(approvals.size>=100&&!approvals.has(approvalKey))throw new Error("Local review storage is full. Restart this planning server to clear it.");
      const set=approvals.get(approvalKey)??new Set();set.add(session.keyHash);approvals.set(approvalKey,set);
    }
    const approved=[...(approvals.get(approvalKey)??[])];
    reply(200,{fingerprint:hash,approved,missing:draft.founders.filter(f=>!approved.includes(f.keyHash)).map(f=>f.keyHash),canonical:canonicalDraft(draft),notice:"Session review only. No on-chain signature or activation."});return;
   }
   reply(404,{error:"Not found"});
  }catch(e){
   let message=String(e.code?.startsWith("ERR_SQLITE")?"Request storage is unavailable or the action conflicts with existing data.":e.message??"Request failed.");
   for (const key of [chainConfig.apiKey, process.env.DEMETER_API_KEY, process.env.BLOCKFROST_PROJECT_ID]) {
    if (key) message=message.replaceAll(key,"[redacted]");
   }
   reply(400,{error:message});
  }return;
 }
 if(req.method==="GET"&&req.url==="/api/network"){reply(200,await activeNetwork());return;}
 if(req.method==="GET"&&req.url==="/api/capacity"){reply(200,policy);return;}
 const path=req.url?.split("?",1)[0];
 const route=routes.get(path);
 if(req.method!=="GET"||!route){res.writeHead(404);res.end("Not found");return;}
 try{
  const file=await readFile(route[0]);
  const content=fixture && path==="/" ? file.toString("utf8").replace(
    '<script type="module" src="/app.js">','<script defer src="/__fixture.js"></script><script type="module" src="/app.js">'
  ) : file;
  res.writeHead(200,{...headers,"Content-Type":`${route[1]}; charset=utf-8`});res.end(content);}
 catch{res.writeHead(503);res.end("Build the off-chain library before starting the simulator.");}
});
server.listen(port,"127.0.0.1",()=>console.log(`DAOPact Founder Treasury: http://${host}`));
