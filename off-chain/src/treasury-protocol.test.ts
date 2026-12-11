import { expect, it } from "vitest";
import { MeshWallet, core, deserializeDatum } from "@meshsdk/core";
import { fixture } from "./treasury.js";
import { deriveTreasury, treasuryState, treasuryAccreditation, treasuryClose, assertTreasuryPreflight, treasuryTerms, signTreasuryTransaction } from "./treasury-protocol.js";
import { hasBundledBlueprint } from "./contract.js";
const mapping={network:"preprod" as const,slotTimeZero:0n,source:"test fixture, not live network evidence",capacity:{network:"preprod" as const,maxFounders:3,evidenceReference:"synthetic test fixture"}};
async function draft(){
 const brewed=MeshWallet.brew(),w=new MeshWallet({networkId:0,key:{type:"mnemonic",words:Array.isArray(brewed)?brewed:String(brewed).split(" ")}});await w.init();
 const address=await w.getChangeAddress(),keyHash=core.deserializeBech32Address(address).pubKeyHash,d=fixture(1);
 d.founders=[{keyHash,address}];d.contributions={[keyHash]:"3"};return d;
}
it("rejects placeholder beneficiary addresses and misaligned slot timestamps",async()=>{
 expect(()=>treasuryTerms(fixture(),mapping)).toThrow();const d=await draft();
 expect(()=>treasuryTerms({...d,validFrom:"2026-12-11T00:00:00.001Z"},mapping)).toThrow("align");
 expect(()=>treasuryTerms({...d,founders:[{...d.founders[0],keyHash:"b".repeat(56)}],contributions:{["b".repeat(56)]:"1"}},mapping)).toThrow("payment key");
});
it("encodes state phases and exactly keyed contribution redeemers",async()=>{
 const d=await draft();expect(treasuryState(d,mapping)).toBeDefined();
 expect(()=>treasuryState(d,mapping,"accredited")).toThrow("commitment");
 expect(treasuryState(d,mapping,"closed","e".repeat(64))).toBeDefined();
 expect(treasuryAccreditation(d,"e".repeat(64))).toBeDefined();expect(treasuryClose()).toEqual({alternative:1,fields:[]});
});
it.skipIf(!hasBundledBlueprint())("derives one hash for state policy and spending credential, binding founder terms and seed",async()=>{
 const d=await draft(),seed={txHash:"f".repeat(64),outputIndex:0};const a=deriveTreasury(d,seed,mapping);
 expect(core.deserializeBech32Address(a.address).scriptHash).toBe(a.policyId);
 expect(deriveTreasury({...d,period:"Changed period"},seed,mapping).policyId).not.toBe(a.policyId);
 expect(deriveTreasury(d,{...seed,outputIndex:1},mapping).policyId).not.toBe(a.policyId);
 const datum=deserializeDatum(a.initialDatum);expect(datum).toBeDefined();expect(a.unit).toContain(a.policyId);
});
it("fails closed before signing without real measurement metadata, live parameters, external fees and reserve acknowledgement",async()=>{
 const d=await draft(),address=d.founders[0].address,stateUnit="a".repeat(56)+"00";
 const output={address,amount:[{unit:"lovelace",quantity:"10000000"}]};
 const base={outputs:[output],externalFeeInputs:[{input:{txHash:"f".repeat(64),outputIndex:1},output}],estimatedFee:200000n,coinsPerUtxoByte:4310,stateUnit,founderCount:1,reserveLockAcknowledged:true,capacity:{network:"preprod" as const,maxFounders:3,evidenceReference:"test fixture only"}};
 expect(assertTreasuryPreflight(base)[0]).toBeGreaterThan(0n);
 expect(()=>assertTreasuryPreflight({...base,capacity:undefined})).toThrow("measurement");
 expect(()=>assertTreasuryPreflight({...base,reserveLockAcknowledged:false})).toThrow("remain locked");
 expect(()=>assertTreasuryPreflight({...base,founderCount:4})).toThrow("limit");
 expect(()=>assertTreasuryPreflight({...base,coinsPerUtxoByte:0})).toThrow("protocol parameters");
 expect(()=>assertTreasuryPreflight({...base,externalFeeInputs:[]})).toThrow("External fee");
 expect(()=>assertTreasuryPreflight({...base,outputs:[{...output,amount:[{unit:"lovelace",quantity:"1"}]}]})).toThrow("minimum UTxO");
 expect(()=>assertTreasuryPreflight({...base,externalFeeInputs:[{...base.externalFeeInputs[0],output:{...output,amount:[...output.amount,{unit:stateUnit,quantity:"1"}]}}]})).toThrow("cannot fund");
});

it("checks the actual serialized transaction and provider fee inputs before calling a wallet",async()=>{
 const d=await draft(),address=d.founders[0].address,policy="a".repeat(56),unit=policy+"00",ref={txHash:"f".repeat(64),outputIndex:0};
 const stateAddress=core.scriptHashToBech32(policy,undefined,0);
 const build=(coins:bigint)=>new core.Transaction(core.TransactionBody.fromCore({inputs:[{txId:ref.txHash,index:ref.outputIndex}],outputs:[{address:stateAddress,value:{coins,assets:new Map([[unit,1n]])}}],fee:200000n} as any),new core.TransactionWitnessSet()).toCbor();
 let calls=0;const input={unsignedTx:build(10000000n),wallet:{signTx:async()=>{calls++;return "test-witness-not-a-real-signature";}},resolveFeeInput:async()=>({input:{txHash:ref.txHash,outputIndex:0},output:{address,amount:[{unit:"lovelace",quantity:"2000000"}]}}),feeInputRefs:[ref],stateUnit:unit,founderCount:1,coinsPerUtxoByte:4310,reserveLockAcknowledged:true,capacity:{network:"preprod" as const,maxFounders:3,evidenceReference:"test fixture, not measured capacity"}};
 await expect(signTreasuryTransaction({...input,capacity:undefined})).rejects.toThrow("measurement");expect(calls).toBe(0);
 await expect(signTreasuryTransaction({...input,unsignedTx:build(1n)})).rejects.toThrow("minimum UTxO");expect(calls).toBe(0);
 await expect(signTreasuryTransaction({...input,feeInputRefs:[{...ref,outputIndex:2}]})).rejects.toThrow("not an input");expect(calls).toBe(0);
 await expect(signTreasuryTransaction(input)).resolves.toBe("test-witness-not-a-real-signature");expect(calls).toBe(1);
});

it.skipIf(!hasBundledBlueprint())("binds the founder limit into the script hash and requires capacity metadata",async()=>{
 const d=await draft(),seed={txHash:"f".repeat(64),outputIndex:0};
 const a=deriveTreasury(d,seed,mapping),b=deriveTreasury(d,seed,{...mapping,capacity:{...mapping.capacity,maxFounders:2}});
 expect(a.founderLimit).toBe(3);expect(b.founderLimit).toBe(2);expect(a.policyId).not.toBe(b.policyId);
 expect(()=>deriveTreasury(d,seed,{...mapping,capacity:undefined})).toThrow("measurement");
});
