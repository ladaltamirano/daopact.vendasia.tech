import { createPreprodReader } from "../off-chain/dist/preprod.js";
import { readPreprodLedger } from "../off-chain/dist/preprod-ledger.js";
import { assertFounderCapacity } from "../off-chain/dist/capacity.js";

/** The write opt-in never substitutes for an actual, reviewed capacity policy. */
export function preprodSubmissionReady(policy, optIn, capacityOverride) {
  return optIn === "1" && !capacityOverride && policy.status === "measured";
}

export async function preprodChain({config,capacity,allowSubmit,request=fetch}) {
  if (!allowSubmit) throw new Error("Preprod treasury transactions are disabled.");
  const report=assertFounderCapacity(capacity,1);
  const ledger=await readPreprodLedger(config,request);
  if (Math.abs(Date.now()-ledger.tip.time*1000)>180_000)
    throw new Error("Preprod provider tip is stale. Wait for the indexer before taking a chain action.");
  const reader=createPreprodReader(config,request,{allowSubmit:true});
  const provider={
    ...reader,network:"preprod",
    fetchProtocolParameters:async()=>ledger.params,
    fetchCostModels:async()=>ledger.costModels,
  };
  return {provider,network:ledger.network,meshNetwork:"preprod",tip:ledger.tip,
    slotTimeZero:ledger.slotTimeZero,capacity:report,lookup:reader.lookup};
}
