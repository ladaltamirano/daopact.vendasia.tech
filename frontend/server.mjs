import { resolve } from "node:path";
import { capacityPolicy, assertFounderCapacity } from "../off-chain/dist/capacity.js";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "../off-chain/node_modules/dotenv/lib/main.js";
import { verifyPreprod } from "../off-chain/dist/preprod.js";
const useTestWallets=process.argv.includes("--local-test-wallets");
if(!useTestWallets)loadEnv({path:fileURLToPath(new URL("../.env.local",import.meta.url)),override:false});
loadEnv({path:fileURLToPath(new URL("../.env",import.meta.url)),override:false});
import { createServer } from "node:http";
import { createLifecycle } from "./lifecycle.mjs";
import { readFile } from "node:fs/promises";
import { Onboarding } from "../off-chain/dist/onboarding.js";
import { importDraft, fingerprint, canonicalDraft } from "../off-chain/dist/treasury.js";
const routes = new Map([["/",[new URL("./index.html",import.meta.url),"text/html"]],["/app.js",[new URL("./app.js",import.meta.url),"text/javascript"]],["/lifecycle-ui.js",[new URL("./lifecycle-ui.js",import.meta.url),"text/javascript"]],["/wallet.js",[new URL("./wallet.js",import.meta.url),"text/javascript"]], ["/role-dashboard.js",[new URL("./role-dashboard.js",import.meta.url),"text/javascript"]],["/capacity.js",[new URL("../off-chain/dist/capacity.js",import.meta.url),"text/javascript"]],["/treasury.js",[new URL("../off-chain/dist/treasury.js",import.meta.url),"text/javascript"]]]);
const capacityFile=process.env.CAPACITY_REPORT_PATH ? resolve(fileURLToPath(new URL("../",import.meta.url)),process.env.CAPACITY_REPORT_PATH) : new URL("../config/treasury-capacity.json",import.meta.url);
const policy=capacityPolicy(JSON.parse(await readFile(capacityFile,"utf8")));
const port=Number(process.env.PORT ?? 3000),host=`127.0.0.1:${port}`;
const identities=new Onboarding(`http://${host}`),approvals=new Map();
const lifecycle=createLifecycle({port,approvals});
const fixture=useTestWallets ? await import("./disposable-fixture.mjs") : null;
const headers={"Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'","X-Content-Type-Options":"nosniff","Cache-Control":"no-store"};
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
   if(req.url==="/api/verify"){reply(200,await identities.verify(body.nonce,body.signed));return;}
   if(req.url==="/api/disconnect"){identities.disconnect(token);reply(200,{disconnected:true});return;}
   if(req.url==="/api/preprod"){
    if(useTestWallets)throw new Error("Preprod is disabled in the disposable browser fixture.");
    const session=identities.session(token);reply(200,await verifyPreprod(session.keyHash,body.utxos,body.collateral,{network:process.env.CARDANO_NETWORK,apiKey:process.env.DEMETER_API_KEY,indexerUrl:process.env.INDEXER_URL}));return;
   }
   if(req.url==="/api/receipt"){reply(200,await lifecycle.receipt(body,{localOnly:useTestWallets}));return;}
   if(req.url?.startsWith("/api/progress/")){
    const command=req.url.slice("/api/progress/".length);
    reply(200,await lifecycle.handle(command,body,identities.session(token)));return;
   }
   if(req.url==="/api/review"){
    const session=identities.session(token),draft=importDraft(JSON.stringify(body.draft)),hash=await fingerprint(draft);
    if(policy.status==="measured")assertFounderCapacity(policy.report,draft.founders.length);
    const founder=draft.founders.find(f=>f.keyHash===session.keyHash&&f.address===session.address);
    if(!founder||session.role!=="founder")throw new Error("Only a verified founder listed in this draft may review it.");
    if(body.revoke)approvals.delete(hash);
    if(body.approve){
      if(approvals.size>=100&&!approvals.has(hash))throw new Error("Local review storage is full. Restart this planning server to clear it.");
      const set=approvals.get(hash)??new Set();set.add(session.keyHash);approvals.set(hash,set);
    }
    const approved=[...(approvals.get(hash)??[])];
    reply(200,{fingerprint:hash,approved,missing:draft.founders.filter(f=>!approved.includes(f.keyHash)).map(f=>f.keyHash),canonical:canonicalDraft(draft),notice:"Session review only. No on-chain signature or activation."});return;
   }
   reply(404,{error:"Not found"});
  }catch(e){
   let message=e.message??"Request failed.";
   if (process.env.DEMETER_API_KEY) message=message.replaceAll(process.env.DEMETER_API_KEY,"[redacted]");
   reply(400,{error:message});
  }return;
 }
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
