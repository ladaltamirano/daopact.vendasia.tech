import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverFile = fileURLToPath(new URL("./server.mjs", import.meta.url));
const syntheticKey = "synthetic-i4-header-check-987";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const providerFixture = `
import assert from "node:assert/strict";
globalThis.fetch = async (url, init) => {
 const key = process.env.BLOCKFROST_PROJECT_ID;
 assert.equal(String(url), "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/genesis");
 assert.equal(new Headers(init.headers).get("project_id"), key);
 assert.equal(init.redirect, "error");
 assert.ok(init.signal);
 switch (process.env.DAOPACT_TEST_CASE) {
  case "verified": return Response.json({network_magic:1});
  case "wrong-network": return Response.json({network_magic:2});
  case "unauthorized": return new Response(key,{status:401});
  case "unavailable": throw new Error("Secret provider diagnostic: "+key);
  default: throw new Error("Unexpected fetch");
 }
};
`;

async function freePort() {
 const server = createServer().listen(0, "127.0.0.1");
 await once(server, "listening");
 const {port} = server.address();
 await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 return port;
}

test("Preprod HTTP status and browser responses keep provider keys private", {timeout:40000}, async () => {
 const dir = await mkdtemp(join(tmpdir(),"daopact-preprod-http-"));
 try {
  const fixture = join(dir,"provider.mjs");
  const capacityFile = join(dir,"pending-capacity.json");
  await writeFile(capacityFile,JSON.stringify({status:"pending",report:null}));
  await writeFile(fixture,providerFixture);
  for (const expected of ["verified","not-configured","wrong-network","unauthorized","unavailable","local"]) {
   const port = await freePort(), base = "http://127.0.0.1:"+port;
   const child=spawn(process.execPath,["--import",fixture,serverFile],{
    cwd:dir,
    env:{...process.env,PORT:String(port),XDG_STATE_HOME:dir,
      DAOPACT_IDENTITY_DB:join(dir,"not-used.sqlite"),DAOPACT_MAIL_MODE:"disabled",
      CARDANO_NETWORK:expected==="local"?"devnet":"preprod",
      INDEXER_URL:"http://127.0.0.1:1",BLOCKFROST_PROVIDER:"demeter",
      DEMETER_API_KEY:"",BLOCKFROST_PROJECT_ID:expected==="not-configured"?"":syntheticKey,
      DAOPACT_PREPROD_SUBMIT:"1",CAPACITY_REPORT_PATH:capacityFile,DAOPACT_TEST_CASE:expected},
    stdio:["ignore","pipe","pipe"],
   });
   const exited=once(child,"exit");
   let log="";
   for (const stream of [child.stdout,child.stderr]) stream.setEncoding("utf8").on("data",chunk=>log+=chunk);
   try {
    let response;
    for(let i=0;i<75&&!response&&child.exitCode===null;i++){
     try {response=await fetch(base+"/api/network",{signal:AbortSignal.timeout(750)});}
     catch {await delay(40);}
    }
    assert.equal(response?.status,200,expected);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const payload=await response.text();
    assert.ok(!payload.includes(syntheticKey));
    const data=JSON.parse(payload);
    assert.equal(data.network,expected==="local"?"local":"preprod");
    assert.equal(data.status,expected);
    if(expected==="verified") assert.equal(data.genesisMagic,1);
    else assert.equal(data.genesisMagic,undefined);
    if(expected==="verified") {
     for(const route of ["/","/app.js","/wallet.js","/wallet-connector.mjs","/lifecycle-ui.js","/role-dashboard.js","/my-pacts.js","/treasury.js","/capacity.js"]) {
      const published=await fetch(base+route);
      assert.equal(published.status,200,route);
      assert.ok(!published.url.includes(syntheticKey),route);
      assert.ok(!(await published.text()).includes(syntheticKey),route);
     }
     for(const path of ["/.env.local","/.env","/.env.example","/preprod.js","/preprod.js.map","/treasury.js.map","/capacity.js.map"])
      assert.equal((await fetch(base+path)).status,404,path);
     for (const action of ["prepare", "submit"]) {
      const blocked = await fetch(base+"/api/progress/"+action,{
        method:"POST",headers:{"Content-Type":"application/json",Origin:base},body:"{}",
      });
      assert.equal(blocked.status,400);
      assert.match((await blocked.json()).error,/Preprod treasury transactions are disabled/);
     }
     const dist=new URL("../off-chain/dist/",import.meta.url);
     for(const name of await readdir(dist)) if(name.endsWith(".js")||name.endsWith(".map"))
      assert.ok(!(await readFile(new URL(name,dist),"utf8")).includes(syntheticKey),name);
    }
   } finally {
    if(child.exitCode===null&&child.signalCode===null)child.kill();
    await exited;
    assert.ok(!log.includes(syntheticKey),"server log disclosed the synthetic provider key");
   }
  }
 } finally {
  await rm(dir,{recursive:true,force:true});
 }
});
