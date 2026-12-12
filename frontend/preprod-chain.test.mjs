import { test } from "node:test";
import assert from "node:assert/strict";
import { preprodChain, preprodSubmissionReady } from "./preprod-chain.mjs";

test("Preprod requires both explicit activation and reviewed capacity without a fixture override", () => {
  assert.equal(preprodSubmissionReady({status:"pending",report:null},"1",undefined),false);
  assert.equal(preprodSubmissionReady({status:"measured"},"0",undefined),false);
  assert.equal(preprodSubmissionReady({status:"measured"},"1","fixture.json"),false);
  assert.equal(preprodSubmissionReady({status:"measured"},"1",undefined),true);
});

test("Preprod checks genesis and protocol context before constructing a sending provider", async () => {
  let networkMagic=2, madeRequests=0, clockShift=0;
  const request=async (url,options)=>{
    madeRequests++;
    assert.equal(options.method,"GET");
    assert.equal(options.headers.project_id,"synthetic");
    if(url.pathname.endsWith("/genesis"))return Response.json({network_magic:networkMagic});
    if(url.pathname.endsWith("/blocks/latest")){
      const time=Math.floor(Date.now()/1000);
      return Response.json({time,slot:time-1655683200+clockShift,epoch:331,hash:"1".repeat(64)});
    }
    if(url.pathname.endsWith("/epochs/latest/parameters"))return Response.json({
      epoch:331,min_fee_a:44,min_fee_b:155381,max_block_size:90112,max_tx_size:16384,
      max_block_header_size:1100,key_deposit:"2000000",pool_deposit:"500000000",
      price_mem:0.0577,price_step:0.0000721,max_val_size:"5000",collateral_percent:150,
      max_collateral_inputs:3,coins_per_utxo_size:"4310",min_pool_cost:"170000000",
      max_tx_ex_mem:"17500000",max_tx_ex_steps:"10000000000",max_block_ex_mem:"62000000",
      max_block_ex_steps:"20000000000",cost_models_raw:{PlutusV1:[1],PlutusV2:[2],PlutusV3:[3]},
    });
    throw new Error("Unexpected request");
  };
  const options={config:{network:"preprod",apiKey:"synthetic"},
    capacity:{network:"preprod",maxFounders:3,evidenceReference:"Synthetic only"},request};
  await assert.rejects(preprodChain({...options,allowSubmit:false}),/disabled/);
  assert.equal(madeRequests,0);
  await assert.rejects(preprodChain({...options,allowSubmit:true}),/different network/);
  assert.equal(madeRequests,1);
  networkMagic=1;clockShift=1;
  await assert.rejects(preprodChain({...options,allowSubmit:true}),/slot clock/);
  clockShift=0;
  const chain=await preprodChain({...options,allowSubmit:true});
  assert.equal(chain.slotTimeZero,1655683200000);
  assert.equal(chain.capacity.maxFounders,3);
  assert.equal((await chain.provider.fetchProtocolParameters()).maxTxSize,16384);
  assert.equal(typeof chain.provider.submitTx,"function");
});
