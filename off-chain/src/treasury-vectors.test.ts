import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fixture, simulate } from "./treasury.js";
const vectors = JSON.parse(readFileSync(new URL("../test-vectors/treasury.json", import.meta.url),"utf8"));
for (const v of vectors) it(`shared TypeScript/Aiken vector: ${v.name}`,()=>{
 const d={...fixture(), treasury:v.total,reserve:"0",minimumOutput:"1",founders:v.keys.map((keyHash:string)=>({keyHash,address:`fixture-${keyHash}`})),contributions:Object.fromEntries(v.keys.map((k:string,i:number)=>[k,v.counts[i]])),mode:v.mode};
 expect(simulate(d).payouts.map(p=>p.amount)).toEqual(v.expected);
});
