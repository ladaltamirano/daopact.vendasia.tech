import { describe, expect, it } from "vitest";
import { canonicalDraft, fingerprint, fixture, importDraft, revise, simulate } from "./treasury.js";
const amounts = (d: ReturnType<typeof fixture>, mode: "equal"|"mixed"="mixed") => simulate(d,mode).payouts.map(p=>p.amount);
describe("Founder Treasury planning model",()=>{
  it("reproduces 400/400, 500/300 and 3:3 without floating point",()=>{
    const d=fixture(); expect(amounts(d,"equal")).toEqual(["400000000","400000000"]);
    expect(amounts(d)).toEqual(["500000000","300000000"]);
    d.contributions[d.founders[1].keyHash]="3";
    expect(amounts(d)).toEqual(["400000000","400000000"]);
  });
  it("distributes 375/300/225 for three founders",()=>expect(amounts(fixture(3))).toEqual(["375000000","300000000","225000000"]));
  it("falls back to equal distribution for all-zero contributions",()=>{
    const d=fixture(); for(const f of d.founders)d.contributions[f.keyHash]="0";
    expect(amounts(d)).toEqual(["400000000","400000000"]);
  });
  it("conserves lovelace for odd totals and hash-based remainder ties regardless of list order",()=>{
    const d=fixture(3); d.treasury="100000007";d.reserve="0";d.minimumOutput="1";
    for(const f of d.founders)d.contributions[f.keyHash]="1";
    for(const mode of ["equal","mixed"] as const){
      const a=simulate(d,mode).payouts;
      expect(a.reduce((s,p)=>s+BigInt(p.amount),0n)).toBe(100000007n);
      const b=simulate({...d,founders:[...d.founders].reverse()},mode).payouts;
      expect(Object.fromEntries(a.map(p=>[p.keyHash,p.amount]))).toEqual(Object.fromEntries(b.map(p=>[p.keyHash,p.amount])));
    }
  });
  it("handles N=1 and amounts beyond Number precision",()=>{
    const d=fixture(1); d.treasury="900719925474099300000"; d.reserve="0";
    expect(amounts(d)).toEqual([d.treasury]);
  });
  it("rejects insufficient reserve and malformed or incomplete counts",()=>{
    const d=fixture(); expect(()=>simulate({...d,reserve:"1000000001"})).toThrow("Reserve");
    expect(()=>simulate({...d,treasury:"1.5"})).toThrow("integer");
    expect(()=>simulate({...d,contributions:{}})).toThrow("exactly one");
    expect(()=>simulate({...d,founders:[]})).toThrow("at least one");
    expect(()=>simulate({...d,founders:[d.founders[0],d.founders[0]]})).toThrow("unique");
    expect(()=>simulate({...d,founders:d.founders.map(f=>({...f,address:"duplicate"}))})).toThrow("unique");
  });
  it("omits zero-value outputs and blocks positive payouts below the supplied minimum",()=>{
    const d=fixture(3); d.treasury="1";d.reserve="0";d.minimumOutput="2";
    const r=simulate(d,"equal"); expect(r.canBuild).toBe(false);
    expect(r.payouts.filter(p=>p.createsOutput)).toHaveLength(1);
    expect(r.payouts.filter(p=>p.belowMinimum)).toHaveLength(1);
  });
  it("normalizes imports and fingerprints, excludes aliases and injected approvals",async()=>{
    const d=fixture(); const text=JSON.stringify({...d,alias:"Private name",approvals:["forged"]});
    expect(canonicalDraft(importDraft(text))).not.toContain("Private name");
    expect(await fingerprint({...d,founders:[...d.founders].reverse()})).toBe(await fingerprint(d));
    expect(canonicalDraft(importDraft(text))).not.toContain("forged");
  });
  it.each([1,2,3])("invalidates approvals on edits for N=%s",async n=>{
    const d=fixture(n); const previous={draft:d,fingerprint:await fingerprint(d),approvals:d.founders.map(f=>f.keyHash)};
    expect((await revise(previous,d)).approvals).toHaveLength(n);
    for(const next of [{...d,period:"Revised period"},{...d,criterion:"signed" as const},{...d,reserve:"0"}])
      expect((await revise(previous,next)).approvals).toEqual([]);
  });
});
