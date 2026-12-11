import { applyParamsToScript, core, getUtxoMinLovelace, mConStr0, mConStr1, mConStr2, mOutputReference, mPubKeyAddress, resolvePlutusScriptAddress, resolveScriptHash, serializeData, stringToHex } from "@meshsdk/core";
import type { Data, TxOutput, UTxO } from "@meshsdk/core";
import { bundledBlueprint } from "./blueprint.generated.js";
import { canonicalDraft, validateDraft } from "./treasury.js";
import type { Draft } from "./treasury.js";

export interface TreasurySlotMapping {
  network: "preprod";
  /** POSIX milliseconds = slotTimeZero + slot * 1000 for this post-Shelley era. */
  slotTimeZero: bigint;
  source: string;
}
export interface TreasurySeed { txHash: string; outputIndex: number }
function sorted(draft: Draft): Draft { return JSON.parse(canonicalDraft(draft)); }
function addressData(address:string, key:string) {
  const parsed=core.deserializeAddress(address);
  if(parsed.getNetworkId()!==0 || parsed.asPointer() || (!parsed.asBase()&&!parsed.asEnterprise())) throw new Error("A testnet base or enterprise payment address is required.");
  const parts=core.deserializeBech32Address(address);
  if(parts.pubKeyHash!==key) throw new Error("Beneficiary address does not match its founder payment key.");
  return mPubKeyAddress(key,parts.stakeCredentialHash || parts.stakeScriptCredentialHash || undefined,Boolean(parts.stakeScriptCredentialHash));
}
export function treasuryTerms(draft:Draft, mapping:TreasurySlotMapping):Data {
  validateDraft(draft);const d=sorted(draft);
  if(mapping.network!=="preprod" || !mapping.source.trim())throw new Error("An explicit preprod slot mapping and source are required.");
  if(BigInt(d.reserve)<BigInt(d.minimumOutput))throw new Error("The retained reserve must cover its declared minimum output.");
  const start=BigInt(Date.parse(d.validFrom))-mapping.slotTimeZero,end=BigInt(Date.parse(d.validUntil))-mapping.slotTimeZero;
  if(start<0n || start%1000n!==0n || end%1000n!==0n)throw new Error("Validity timestamps must align to the supplied one-second slot mapping.");
  const period=stringToHex(d.period);if(period.length===0||period.length>128)throw new Error("Period must occupy one to 64 UTF-8 bytes.");
  return mConStr0([1n,period,d.founders.map(f=>mConStr0([f.keyHash,addressData(f.address,f.keyHash)])),d.accreditor,BigInt(d.treasury),BigInt(d.reserve),BigInt(d.minimumOutput),start/1000n,end/1000n,mapping.slotTimeZero,d.criterion==="signed"?mConStr0([]):mConStr1([]),d.mode==="equal"?mConStr0([]):mConStr1([])]);
}
export function treasuryState(draft:Draft,mapping:TreasurySlotMapping,phase:"open"|"accredited"|"closed"="open",evidence=""):Data {
  const d=sorted(draft),terms=treasuryTerms(d,mapping);
  if(phase!=="open"&&!/^[0-9a-f]{64}$/.test(evidence))throw new Error("Accredited and closed states require a 32-byte evidence commitment.");
  const counts=d.founders.map(f=>mConStr0([f.keyHash,phase==="open"?0n:BigInt(d.contributions[f.keyHash])]));
  return mConStr0([terms,phase==="open"?mConStr0([]):phase==="accredited"?mConStr1([]):mConStr2([]),counts,phase==="open"?"":evidence]);
}
export function treasuryAccreditation(draft:Draft,evidence:string):Data {
  const d=sorted(draft);if(!/^[0-9a-f]{64}$/.test(evidence))throw new Error("Evidence commitment must contain 32 bytes.");
  return mConStr0([d.founders.map(f=>mConStr0([f.keyHash,BigInt(d.contributions[f.keyHash])])),evidence]);
}
export function treasuryClose():Data {return mConStr1([]);}
export function deriveTreasury(draft:Draft,seed:TreasurySeed,mapping:TreasurySlotMapping,tokenName="DAOPact") {
  if(!/^[0-9a-f]{64}$/.test(seed.txHash)||!Number.isSafeInteger(seed.outputIndex)||seed.outputIndex<0)throw new Error("A valid one-shot seed reference is required.");
  const tokenHex=stringToHex(tokenName);if(tokenHex.length===0||tokenHex.length>64)throw new Error("Token name must occupy one to 32 bytes.");
  const entries=bundledBlueprint?.validators;
  const mint=entries?.find(v=>v.title==="treasury.treasury.mint"),spend=entries?.find(v=>v.title==="treasury.treasury.spend");
  if(!mint||!spend)throw new Error("Build the treasury CIP-57 blueprint before deriving a pact.");
  if(mint.compiledCode!==spend.compiledCode)throw new Error("Treasury mint and spend must share one multi-purpose script.");
  const terms=treasuryTerms(draft,mapping);
  const script=applyParamsToScript(mint.compiledCode,[mOutputReference(seed.txHash,seed.outputIndex),tokenHex,terms]);
  const policyId=resolveScriptHash(script,"V3"),address=resolvePlutusScriptAddress({code:script,version:"V3"},0);
  return {script,policyId,address,unit:policyId+tokenHex,initialDatum:serializeData(treasuryState(draft,mapping),"Mesh"),terms};
}

export interface TreasuryCapacityReport { network:"preprod"; maxFounders:number; evidenceReference:string }
/** Pre-signing guard for I3 builders. No default capacity or protocol parameters are invented. */
export function assertTreasuryPreflight(input:{outputs:TxOutput[];externalFeeInputs:UTxO[];estimatedFee:bigint;coinsPerUtxoByte:number;stateUnit:string;founderCount:number;capacity?:TreasuryCapacityReport;reserveLockAcknowledged:boolean}) {
  if(!input.reserveLockAcknowledged)throw new Error("Acknowledge that the closed reserve and state token remain locked; recovery is outside this MVP.");
  const cap=input.capacity;
  if(!cap||cap.network!=="preprod"||!Number.isSafeInteger(cap.maxFounders)||cap.maxFounders<1||!cap.evidenceReference.trim())throw new Error("Preprod capacity measurement is required before activation.");
  if(!Number.isSafeInteger(input.founderCount)||input.founderCount<1||input.founderCount>cap.maxFounders)throw new Error("Founder count exceeds the measured preprod capacity.");
  if(!Number.isSafeInteger(input.coinsPerUtxoByte)||input.coinsPerUtxoByte<=0)throw new Error("Current coins-per-UTxO-byte protocol parameters are required.");
  if(!/^[0-9a-f]{58,120}$/.test(input.stateUnit))throw new Error("State asset unit is required.");
  if(input.estimatedFee<0n)throw new Error("Fee estimate cannot be negative.");
  const refs=new Set<string>();let feeFunds=0n;
  for(const u of input.externalFeeInputs){
    const ref=`${u.input.txHash}#${u.input.outputIndex}`;
    if(refs.has(ref))throw new Error("Duplicate external fee input.");refs.add(ref);
    if(u.output.amount.some(a=>a.unit===input.stateUnit))throw new Error("Treasury state cannot fund transaction fees.");
    feeFunds+=BigInt(u.output.amount.find(a=>a.unit==="lovelace")?.quantity??"0");
  }
  if(feeFunds<input.estimatedFee)throw new Error("External fee inputs do not cover estimated fees.");
  return input.outputs.map(o=>{
    if(o.amount.some(a=>!/^\d+$/.test(a.quantity)||BigInt(a.quantity)<=0n))throw new Error("Outputs cannot contain zero or negative assets.");
    const actual=BigInt(o.amount.find(a=>a.unit==="lovelace")?.quantity??"0"),minimum=getUtxoMinLovelace(o,input.coinsPerUtxoByte);
    if(actual<minimum)throw new Error("Output is below its serialized minimum UTxO value.");return minimum;
  });
}

/** Only this boundary asks a wallet for a transaction witness. I3 supplies the constructed body. */
export async function signTreasuryTransaction(input:{
  unsignedTx:string;
  wallet:{signTx:(cbor:string,partialSign?:boolean)=>Promise<string>};
  resolveFeeInput:(ref:TreasurySeed)=>Promise<UTxO | undefined>;
  feeInputRefs:TreasurySeed[];
  stateUnit:string;
  founderCount:number;
  coinsPerUtxoByte:number;
  capacity?:TreasuryCapacityReport;
  reserveLockAcknowledged:boolean;
}) {
  const body=core.deserializeTx(input.unsignedTx).body();
  const actualRefs=new Set(body.inputs().values().map(i=>`${i.transactionId()}#${i.index()}`));
  const externalFeeInputs:UTxO[]=[];
  for(const ref of input.feeInputRefs){
    if(!actualRefs.has(`${ref.txHash}#${ref.outputIndex}`))throw new Error("Fee reference is not an input of the transaction being signed.");
    const resolved=await input.resolveFeeInput(ref);
    if(!resolved||resolved.input.txHash!==ref.txHash||resolved.input.outputIndex!==ref.outputIndex)throw new Error("Resolve current external fee inputs from the configured provider before signing.");
    externalFeeInputs.push(resolved);
  }
  const outputs=core.getTransactionOutputs(input.unsignedTx).map(o=>o.output);
  const stateOutputs=outputs.filter(o=>o.amount.some(a=>a.unit===input.stateUnit));
  if(stateOutputs.length!==1||stateOutputs[0].amount.find(a=>a.unit===input.stateUnit)?.quantity!=="1")throw new Error("The transaction must retain one state token in exactly one output.");
  if(core.deserializeBech32Address(stateOutputs[0].address).scriptHash!==input.stateUnit.slice(0,56))throw new Error("State token must stay at its treasury script address.");
  assertTreasuryPreflight({...input,outputs,externalFeeInputs,estimatedFee:body.fee()});
  return input.wallet.signTx(input.unsignedTx,true);
}
