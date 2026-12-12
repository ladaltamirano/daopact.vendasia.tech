import { capacityPolicy, assertFounderCapacity } from "/capacity.js";
import { fixture, importDraft, simulate, fingerprint, canonicalDraft } from "/treasury.js";
const $=id=>document.getElementById(id);
let revision=0,policy={status:"pending",report:null};
const checkCapacity=count=>{if(policy.status==="measured")assertFounderCapacity(policy.report,count);};
function planningDraft(){const d=importDraft($("draft").value);checkCapacity(d.founders.length);return d;}
const ada=s=>{const n=BigInt(s),negative=n<0n,a=negative?-n:n;return `${negative?"-":""}${a/1000000n}.${(a%1000000n).toString().padStart(6,"0")}`;};
function load(n){try{checkCapacity(n);}catch(e){$("error").textContent=e.message;return;}$("draft").value=JSON.stringify(fixture(n),null,2);$("results").hidden=true;$("error").textContent="";}
$("load").onclick=()=>load(Number($("fixture").value));
$("create").onclick=()=>$("draft").focus();
$("join").onclick=()=>{$("draft").focus();$("error").textContent="Paste the shared draft into the editor, then compare policies.";};
$("consult").onclick=()=>$("simulate").click();
$("draft").oninput=()=>{revision++;$("results").hidden=true;$("error").textContent="Draft changed. Recalculate to review the new fingerprint.";};
$("simulate").onclick=async()=>{
 const current=++revision;$("results").hidden=true;
 try{
  const d=planningDraft(),equal=simulate(d,"equal"),mixed=simulate(d,"mixed"),hash=await fingerprint(d);
  if(current!==revision)return;form();
  $("context").textContent=`${d.founders.length} founders · ${d.period} · Valid ${d.validFrom} to ${d.validUntil} · Accreditor ${d.accreditor} · Sales criterion: ${d.criterion}`;
  $("formula").textContent=`Treasury ${ada(d.treasury)} tADA − reserve ${ada(d.reserve)} = ${ada(equal.distributable)} distributable. Estimated fees ${ada(d.estimatedFee)} tADA are funded separately. Mixed: floor(D/2) shared equally, remainder weighted by contributions. All-zero contributions use equal sharing on the whole amount.`;
  $("payouts").replaceChildren();
  equal.payouts.forEach((p,i)=>{const tr=document.createElement("tr");for(const text of [p.address,ada(p.amount),ada(mixed.payouts[i].amount),ada(BigInt(mixed.payouts[i].amount)-BigInt(p.amount))]){const td=document.createElement("td");td.textContent=text;tr.append(td);}$("payouts").append(tr);});
  $("notes").textContent=`${equal.roundingRule} Zero payouts create no output. Minimum output supplied for this simulation: ${ada(d.minimumOutput)} tADA; the actual minimum depends on transaction output size. ${equal.canBuild&&mixed.canBuild?"Neither policy has positive payouts below this supplied minimum.":"A policy is blocked: a positive payout is below the supplied minimum output."}`;
  $("hash").textContent=hash;$("results").hidden=false;$("error").textContent="";
 }catch(e){$("error").textContent=e.message;}
};
$("export").onclick=async()=>{try{await navigator.clipboard.writeText(canonicalDraft(planningDraft()));$("error").textContent="Canonical draft copied. Reviewers must compare the fingerprint.";}catch(e){$("error").textContent=`Could not copy draft: ${e.message}. Use Download draft instead.`;}};
$("download").onclick=()=>{try{const text=canonicalDraft(planningDraft()),url=URL.createObjectURL(new Blob([text],{type:"application/json"})),a=document.createElement("a");a.href=url;a.download="pact-draft.json";a.click();URL.revokeObjectURL(url);}catch(e){$("error").textContent=e.message;}};
load(2);

// Structured editing keeps the exportable JSON as the single draft representation.
function form(){
 const root=$("draft-form");root.replaceChildren();
 let d;try{d=JSON.parse($("draft").value);}catch{return;}
 function commit(){ $("draft").value=JSON.stringify(d,null,2);$("draft").dispatchEvent(new Event("input")); }
 function field(parent,label,value,change){const wrap=document.createElement("label"),input=document.createElement("input");wrap.textContent=label;input.value=value??"";input.onchange=()=>{change(input.value);commit();};wrap.append(input);parent.append(wrap);return input;}
 for(const [key,label]of Object.entries({period:"Period",validFrom:"Valid from (ISO date)",validUntil:"Valid until (ISO date)",accreditor:"Accreditor payment key hash",treasury:"Treasury (lovelace)",reserve:"Reserve (lovelace)",estimatedFee:"Estimated fees, separately funded (lovelace)",minimumOutput:"Minimum output estimate (lovelace)"}))field(root,label,d[key],v=>d[key]=v);
 for(const [key,label,options]of [["mode","Policy",["equal","mixed"]],["criterion","Which sales count?",["signed","paid"]]]){const wrap=document.createElement("label"),select=document.createElement("select");wrap.textContent=label;for(const v of options){const o=document.createElement("option");o.value=v;o.textContent=v==="mixed"?"Base plus contributions":v;select.append(o);}select.value=d[key];select.onchange=()=>{d[key]=select.value;commit();};wrap.append(select);root.append(wrap);}
 if(!Array.isArray(d.founders))return;
 d.founders.forEach((f,i)=>{const group=document.createElement("fieldset"),legend=document.createElement("legend");legend.textContent=`Founder ${i+1}`;group.append(legend);
 field(group,"Payment key hash",f.keyHash,v=>{const count=d.contributions[f.keyHash]??"0";delete d.contributions[f.keyHash];f.keyHash=v;d.contributions[v]=count;});
 field(group,"Beneficiary address",f.address,v=>f.address=v);
 field(group,"Qualifying sales",d.contributions?.[f.keyHash]??"0",v=>d.contributions[f.keyHash]=v);
 const remove=document.createElement("button");remove.textContent="Remove founder";remove.onclick=()=>{d.founders.splice(i,1);delete d.contributions[f.keyHash];commit();form();};group.append(remove);root.append(group);
 });
 const add=document.createElement("button");add.textContent="Add founder";add.disabled=policy.status==="measured"&&d.founders.length>=policy.report.maxFounders;add.onclick=()=>{try{checkCapacity(d.founders.length+1);}catch(e){$("error").textContent=e.message;return;}d.founders.push({keyHash:"",address:""});d.contributions[""]="0";commit();form();};root.append(add);
}
// Refresh imported fields after Compare, so blur cannot move the clicked button.
$("load").addEventListener("click",form);
window.addEventListener("verified-founder",e=>{const d=JSON.parse($("draft").value);if(d.founders.some(f=>f.keyHash===e.detail.keyHash))return;try{checkCapacity(d.founders.length+1);}catch(err){$("error").textContent=err.message;return;}d.founders.push({keyHash:e.detail.keyHash,address:e.detail.address});d.contributions[e.detail.keyHash]="0";$("draft").value=JSON.stringify(d,null,2);$("draft").dispatchEvent(new Event("input"));form();});
form();

fetch("/api/network").then(response => {
 if (!response.ok) throw new Error("Network status request failed.");
 return response.json();
}).then(status => {
 $("network-status").textContent = status.message;
}).catch(() => {
 $("network-status").textContent = "Chain provider status could not be checked. Reload and try again.";
});

try {
 const response=await fetch('/api/capacity');if(!response.ok)throw new Error("Capacity policy unavailable.");
 policy=capacityPolicy(await response.json());
 $("capacity-status").textContent=policy.status==="measured"?`Measured founder limit: ${policy.report.maxFounders}. Evidence: ${policy.report.evidenceReference}`:"Capacity is not measured. Preprod activation remains blocked; local Yaci fixtures do not set a supported founder limit.";
 form();
} catch(e){$("capacity-status").textContent=`${e.message} Preprod activation remains blocked.`;}
