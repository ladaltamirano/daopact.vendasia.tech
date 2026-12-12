import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { MeshWallet, core, getUtxoMinLovelace } from "@meshsdk/core";
import { createPreprodReader, preprodConfig } from "../dist/preprod.js";
import { readPreprodLedger } from "../dist/preprod-ledger.js";
import { fixture } from "../dist/treasury.js";
import { TreasuryTransactions } from "../dist/treasury-transactions.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const address = wallet => wallet.getChangeAddress();
const ref = input => input.txHash + "#" + input.outputIndex;
const lovelace = output => BigInt(output.amount.find(a=>a.unit==="lovelace")?.quantity ?? "0");
const newWallet = async () => {
  const generated = MeshWallet.brew();
  const wallet = new MeshWallet({networkId:0,key:{type:"mnemonic",
    words:Array.isArray(generated)?generated:String(generated).split(" ")}});
  await wallet.init();
  return wallet;
};

// This endpoint evaluates Plutus; it does not broadcast. Never send witnesses.
async function evaluateOnProvider(config, unsigned, inputs) {
  const base=config.provider==="blockfrost"
    ? "https://cardano-preprod.blockfrost.io/api/v0/"
    : "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/";
  const additionalUtxoSet=inputs.map(u=>{
    const value={};
    for(const {unit,quantity} of u.output.amount){
      const n=Number(quantity);
      if(!Number.isSafeInteger(n) || n<0) throw new Error("Synthetic additional output is out of range.");
      if(unit==="lovelace") value.coins=n;
      else (value.assets??={})[unit.slice(0,56)+"."+unit.slice(56)]=n;
    }
    return [{txId:u.input.txHash,index:u.input.outputIndex},{address:u.output.address,value,
      ...(u.output.plutusData?{datum:u.output.plutusData}:{}),
      ...(u.output.dataHash&&!u.output.plutusData?{datumHash:u.output.dataHash}:{})}];
  });
  try {
    const response=await fetch(new URL("utils/txs/evaluate/utxos",base),{
      method:"POST",headers:{project_id:config.apiKey,"content-type":"application/json"},
      body:JSON.stringify({cbor:unsigned,additionalUtxoSet}),redirect:"error",signal:AbortSignal.timeout(10_000),
    });
    if(response.status===429){
      const raw=response.headers.get("retry-after");
      const seconds=raw&&/^\d+$/.test(raw)?Number(raw):null;
      return {status:"rate-limited",retryAfterSeconds:seconds};
    }
    if(!response.ok) return {status:"http-error",http:response.status};
    const body=await response.json();
    const raw=body?.result?.EvaluationResult;
    if(!raw||!Object.keys(raw).length) {
      const categories=Object.keys(body?.result??body??{}).filter(k=>/^[a-zA-Z][a-zA-Z0-9_]{0,70}$/.test(k));
      const failures=Object.keys(body?.result?.EvaluationFailure??{}).filter(k=>/^[a-zA-Z][a-zA-Z0-9_]{0,70}$/.test(k));
      return {status:"evaluation-unavailable",categories,failures};
    }
    const budgets=Object.entries(raw).map(([redeemer,v])=>({redeemer,memory:v.memory,steps:v.steps}));
    if(budgets.some(b=>!/^(spend|mint):[0-9]+$/.test(b.redeemer)||
      !Number.isSafeInteger(b.memory)||!Number.isSafeInteger(b.steps)||b.memory<0||b.steps<0))
      return {status:"invalid-evaluation-result"};
    return {status:"evaluated",budgets};
  } catch { return {status:"transport-unavailable"}; }
}

async function measure(count, profile, ledger, config, schedule) {
  // Random ephemeral signers are generated solely to measure exact serialized witness bytes.
  // The synthetic outRefs do not exist on chain, and there is deliberately no submitter.
  const [payer,accreditor,...founders] = await Promise.all(Array.from({length:count+2},newWallet));
  const payerAddress = await address(payer);
  const draft = fixture(count);
  draft.founders = await Promise.all(founders.map(async wallet => {
    const a = await address(wallet);
    return {keyHash:core.deserializeBech32Address(a).pubKeyHash,address:a};
  }));
  draft.accreditor = core.deserializeBech32Address(await address(accreditor)).pubKeyHash;
  draft.contributions = Object.fromEntries(draft.founders.map((founder,i) =>
    [founder.keyHash,String(count===2?(i===0?3:1):count-i)]));
  const now=ledger.tip.time*1000, start=now+60_000, end=start+60_000;
  draft.period=profile==="maximum-counts"?"x".repeat(64):"Preprod capacity rehearsal";
  if(profile==="maximum-counts")
    draft.contributions=Object.fromEntries(draft.founders.map((founder,i) =>
      [founder.keyHash,String(10n**60n-1n-BigInt(i))]));
  if(profile==="zero-counts")
    draft.contributions=Object.fromEntries(draft.founders.map(founder=>[founder.keyHash,"0"]));
  if(profile==="zero-distribution") draft.reserve=draft.treasury;
  if(profile==="odd-equal"){
    draft.treasury="1000000001";draft.mode="equal";draft.criterion="signed";
  }
  draft.validFrom=new Date(start).toISOString();
  draft.validUntil=new Date(end).toISOString();
  const funding=[3_000_000_000n,40_000_000n,30_000_000n].map((coin,i)=>({
    input:{txHash:hash("daopact-capacity-fixture-"+count+"-"+i),outputIndex:0},
    output:{address:payerAddress,amount:[{unit:"lovelace",quantity:String(coin)}]},
  }));
  const live=new Map(funding.map(u=>[ref(u.input),u]));
  const provider={
    network:"preprod",
    fetchAddressUTxOs:async a=>[...live.values()].filter(u=>u.output.address===a),
    fetchUTxOs:async (id,index)=>[...live.values()].filter(u=>u.input.txHash===id&&(index===undefined||u.input.outputIndex===index)),
    fetchProtocolParameters:async()=>ledger.params,
    fetchCostModels:async()=>ledger.costModels,
  };
  const wallet={getChangeAddress:async()=>payerAddress,getNetworkId:async()=>0,
    getUtxos:()=>provider.fetchAddressUTxOs(payerAddress)};
  const mapping={network:"preprod",slotTimeZero:BigInt(ledger.slotTimeZero),source:"Verified Preprod tip",
    capacity:{network:"preprod",maxFounders:3,evidenceReference:"Synthetic evaluation candidate only"}};
  const txs=new TreasuryTransactions({provider,network:"preprod",wallet,draft,mapping,
    seed:funding[0].input,reserveLockAcknowledged:true});
  const commitment=hash("synthetic-evidence");
  const rows=[];
  let state;
  for(const [action,from,until] of [["open",now,start],["accredit",start,end],["close",end,end+120_000]]) {
    const tx=await txs.build(action,{from,until},state,commitment);
    const expectedKeys=tx.missing.length;
    await tx.sign({signers:action==="accredit"?[payer,accreditor]:[payer,...founders]});
    if (!tx.signedTx || tx.missing.length) throw new Error("Disposable fixture did not produce all witnesses.");
    const outputs=core.getTransactionOutputs(tx.tx);
    const collateral=tx.collateral;
    const mem=BigInt(tx.exUnits.mem), steps=BigInt(tx.exUnits.steps);
    const signedBytes=tx.signedTx.length/2;
    if(signedBytes>ledger.params.maxTxSize || mem>BigInt(ledger.params.maxTxExMem) ||
        steps>BigInt(ledger.params.maxTxExSteps))
      throw new Error("The measured candidate exceeded a ledger limit.");
    const syntheticDispatch=await verifySubmissionTransport(tx,config);
    let providerEvaluation;
    if(schedule.enabled && !schedule.rateLimited) {
      const inputs=[...tx.inputs,...(collateral?.inputs??[]),...tx.referenceInputs].map(input=>{
        const resolved=live.get(ref(input));
        if(!resolved) throw new Error("Unable to resolve synthetic evaluation inputs.");
        return resolved;
      });
      providerEvaluation=await evaluateOnProvider(config,tx.tx,inputs);
      schedule.rateLimited=providerEvaluation.status==="rate-limited";
    }
    rows.push({action,appliedPolicy:txs.pact.policyId,spendAddress:txs.pact.address,
      syntheticDispatch,providerEvaluation,
      inputMode:"synthetic-inline",unsignedBytes:tx.tx.length/2,signedBytes,expectedKeys,fee:String(tx.fee),
      execution:{memory:String(mem),steps:String(steps)},
      collateral:{inputs:collateral?.inputs?.length??0,total:String(core.deserializeTx(tx.tx).body().totalCollateral()??0n)},
      outputs:outputs.map(({output:o})=>({kind:o.address===txs.pact.address?"state":o.address===payerAddress?"change":"payout",
        lovelace:String(lovelace(o)),minLovelace:String(getUtxoMinLovelace(o,ledger.params.coinsPerUtxoSize))})),
    });
    for(const input of tx.inputs)live.delete(ref(input));
    for(const u of outputs)live.set(ref(u.input),u);
    state=outputs.find(u=>u.output.address===txs.pact.address);
    if(!state)throw new Error("The synthetic state output was not preserved.");
  }
  return {founders:count,profile,appliedFounderParameter:3,rows};
}

async function verifySubmissionTransport(tx, config) {
  const calls=[];
  const request=async (url, init)=>{
    const endpoint=new URL(url).pathname;
    if (init.headers.project_id!=="synthetic-transport-key" || init.redirect!=="error")
      throw new Error("Unexpected credentials or redirect policy.");
    if(endpoint.endsWith("/genesis") && init.method==="GET"){
      calls.push("genesis");return Response.json({network_magic:1});
    }
    if(endpoint.endsWith("/tx/submit") && init.method==="POST" &&
      Buffer.from(init.body).toString("hex")===tx.signedTx){
      calls.push("submit");return new Response(tx.txHash);
    }
    throw new Error("Unexpected test transport operation.");
  };
  const synthetic={network:config.network,provider:config.provider,apiKey:"synthetic-transport-key"};
  const closed=createPreprodReader(synthetic,request);
  if(closed.submitTx) throw new Error("Read-only reader exposed a submit method.");
  const open=createPreprodReader(synthetic,request,{allowSubmit:true});
  let acceptedUnsigned=false;
  try { await open.submitTx(tx.tx);acceptedUnsigned=true; } catch {}
  if(acceptedUnsigned||calls.length!==0)throw new Error("Unsigned transaction reached the provider.");
  if(await open.submitTx(tx.signedTx)!==tx.txHash||calls.join(",")!=="genesis,submit")
    throw new Error("Signed request did not preserve the body and its hash.");
  return "verified in injected transport only";
}

try {
  const configPath=fileURLToPath(new URL("../../.env.local",import.meta.url));
  loadEnv({path:configPath,override:false});
  const config=preprodConfig(process.env);
  const schedule={enabled:process.argv.includes("--provider-evaluate"),rateLimited:false};
  const ledger=await readPreprodLedger(config);
  const blueprint=await readFile(new URL("../../blueprint/plutus.json",import.meta.url));
  const cases=[];
  for(const [n,profile] of [[1,"default"],[2,"default"],[3,"default"],[3,"maximum-counts"],
      [3,"zero-counts"],[3,"zero-distribution"],[3,"odd-equal"]])
    cases.push(await measure(n,profile,ledger,config,schedule));
  console.log(JSON.stringify({network:ledger.network,tip:ledger.tip,slotTimeZero:ledger.slotTimeZero,
    observedAt:new Date().toISOString(),epoch:ledger.params.epoch,limits:{bytes:ledger.params.maxTxSize,memory:ledger.params.maxTxExMem,steps:ledger.params.maxTxExSteps},
    costModelsSha256:hash(JSON.stringify(ledger.costModels)),blueprintSha256:hash(blueprint),
    evaluation:"Mesh local Plutus evaluator with observed Preprod protocol parameters; synthetic inputs and disposable signers; no broadcast or inclusion",
    status:"measurement-only",cases},null,2));
} catch (error) {
  if (error instanceof Error) console.error("Capacity rehearsal failed:",error.message);
  else console.error("Capacity rehearsal failed.");
  process.exitCode=1;
}
