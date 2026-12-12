import { readFileSync } from "node:fs";
import { expect,it } from "vitest";
import { assertFounderCapacity,capacityPolicy } from "./capacity.js";
const report={network:"preprod" as const,maxFounders:2,evidenceReference:"test fixture, not real measurements"};
it("accepts exactly the report limit and rejects N+1 without inventing a default",()=>{
 expect(assertFounderCapacity(report,2).maxFounders).toBe(2);
 expect(()=>assertFounderCapacity(report,3)).toThrow("limit of 2");
 expect(()=>assertFounderCapacity(undefined,1)).toThrow("measurement");
});
it("rejects absent, malformed or inconsistent capacity metadata",()=>{
 expect(capacityPolicy({status:"pending",report:null}).report).toBeNull();
 expect(capacityPolicy({status:"measured",report})).toEqual({status:"measured",report});
 for(const r of [{...report,maxFounders:0},{...report,maxFounders:1.5},{...report,network:"preview"},{...report,evidenceReference:""}])expect(()=>assertFounderCapacity(r,1)).toThrow();
 expect(()=>capacityPolicy({status:"pending",report})).toThrow("Invalid capacity");
 expect(()=>capacityPolicy({status:"measured",report:null})).toThrow();
});

it("accepts three and rejects four under the measured release policy", () => {
 const release=JSON.parse(readFileSync(new URL("../../config/treasury-capacity.json",import.meta.url),"utf8"));
 expect(release.status).toBe("measured");
 expect(assertFounderCapacity(release.report,3).maxFounders).toBe(3);
 expect(()=>assertFounderCapacity(release.report,4)).toThrow("limit of 3");
});
