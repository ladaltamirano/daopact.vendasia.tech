/** Public capacity metadata. Its evidence must be reviewed before publishing a measured policy. */
export interface TreasuryCapacityReport { network:"preprod"; maxFounders:number; evidenceReference:string }
export type CapacityPolicy = {status:"pending";report:null} | {status:"measured";report:TreasuryCapacityReport};
export function assertFounderCapacity(report:unknown, count:number):TreasuryCapacityReport {
 const r=report as TreasuryCapacityReport;
 if(!r||r.network!=="preprod"||!Number.isSafeInteger(r.maxFounders)||r.maxFounders<1||typeof r.evidenceReference!=="string"||!r.evidenceReference.trim())throw new Error("Preprod capacity measurement is required before activation.");
 if(!Number.isSafeInteger(count)||count<1||count>r.maxFounders)throw new Error(`Founder count exceeds the measured limit of ${r.maxFounders}.`);
 return {network:"preprod",maxFounders:r.maxFounders,evidenceReference:r.evidenceReference};
}
export function capacityPolicy(value:unknown):CapacityPolicy {
 const p=value as CapacityPolicy;
 if(p?.status==="pending"&&p.report===null)return {status:"pending",report:null};
 if(p?.status==="measured")return {status:"measured",report:assertFounderCapacity(p.report,1)};
 throw new Error("Invalid capacity policy. Use a pending policy until measurement is reviewed.");
}
