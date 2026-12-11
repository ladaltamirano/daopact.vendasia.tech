import { walletContext } from "./wallet.js";
import { canonicalDraft, importDraft } from "/treasury.js";

const el=id=>document.getElementById(id);
const statuses={
  "not-built":"No transaction has been built.",
  ready:"Body ready. Collect the required wallet signatures.",
  pending:"Submission pending. Check the hash for inclusion before retrying.",
  confirmed:"Confirmed: the provider observed this transaction in a block. This is not finality.",
  cancelled:"Cancelled. Review again before rebuilding; old signatures were discarded.",
  expired:"Expired. Review again before rebuilding; old signatures were discarded.",
  stale:"An input was consumed. Review again before rebuilding; old signatures were discarded.",
  "provider-failed":"Submission outcome unknown. Check the hash before attempting to resend."
};
const storeKey="daopact.progress.v1";
let progress, working=false, restoring=false, generation=0;
const status=text=>el("tx-status").textContent=text;
const getDraft=()=>importDraft(el("draft").value);
const draftMatches=p=>!p || (()=>{try{return canonicalDraft(getDraft())===canonicalDraft(p.draft);}catch{return false;}})();
const actions={open:"build-open",accredit:"build-accredit",close:"build-close"};

function sync() {
  const wallet=walletContext(), p=progress, id=el("progress-id").value.trim(), consistent=draftMatches(p);
  for (const [action,button] of Object.entries(actions))
    el(button).disabled=working || wallet.session?.role!=="treasurer" ||
      (p ? !p.canPrepare || p.nextAction!==action || !consistent : Boolean(id) || action!=="open");
  const hasTx=!!p && consistent;
  el("sign-tx").disabled=working || !wallet.session || !hasTx || !p.canSign;
  el("export-tx").disabled=working || !wallet.session || !hasTx || !p.partial;
  el("import-witnesses").disabled=working || !wallet.session;
  el("submit-tx").disabled=working || !wallet.session || !hasTx || (!p.canSubmit && !p.canRetry);
  el("submit-tx").textContent=p?.attempted ? "Retry same body after hash check" : "Submit signed transaction";
  el("cancel-tx").disabled=working || !wallet.session || !hasTx || !p.canInvalidate;
  el("reopen-progress").disabled=working || !wallet.session;
  el("copy-receipt").disabled=working || !p?.receiptLink;
  el("open-receipt").hidden=!p?.receiptLink;
  if (p?.receiptLink) el("open-receipt").href=p.receiptLink;
}

function render(p) {
  progress=p;
  el("progress-id").value=p.id;
  try{localStorage.setItem(storeKey,p.id);}catch{}
  status(statuses[p.status]??p.status);
  el("tx-hash").textContent=p.hash ? `${p.action} · Body hash: ${p.hash} · Expires ${new Date(p.until).toISOString()}` : "";
  el("tx-reviews").textContent=`Session reviews: ${p.reviewed}/${p.draft.founders.length} · Draft SHA-256: ${p.draftHash}`;
  el("missing-signers").textContent=p.hash
    ? `Verified ${p.guardRole} signatures: ${p.verified}/${p.required} · Missing: ${p.missing.join(", ")||"none listed"}${p.otherMissing.length ? " · Other required fee/collateral signatures: "+p.otherMissing.join(", ") : ""}` : "";
  el("tx-cost").textContent=p.fee ? `Transaction fee: ${p.fee} lovelace. Collateral inputs: ${p.collateral?.map(c=>c.ref).join(", ")||"none"}.` : "";
  sync();
}

function putDraft(p) {
  restoring=true;
  try {
    el("draft").value=JSON.stringify(p.draft,null,2);
    el("draft").dispatchEvent(new Event("input"));
    el("simulate").click();
    el("seed-hash").value=p.seed.txHash;
    el("seed-index").value=p.seed.outputIndex;
    el("evidence").value=p.evidence;
  } finally { restoring=false; }
}

async function call(command,body={}) {
  const context=walletContext();
  if (!context.session) throw new Error("Connect and prove wallet control first.");
  return context.json("/api/progress/"+command,body);
}

async function execute(run) {
  if (working) return;
  working=true;sync();
  try {await run();}
  catch(e){status(e.message??"The action did not complete.");}
  finally{working=false;sync();}
}

el("progress-id").addEventListener("input",()=>{generation++;progress=undefined;sync();});
el("reopen-progress").onclick=()=>execute(async()=>{
  const id=el("progress-id").value.trim(), p=await call("status",{id});
  if(!draftMatches(p)){
    // Explicitly reopening progress restores exactly the draft identified by the body.
    putDraft(p);
  }
  render(p);
});

for(const [action,button] of Object.entries(actions)) el(button).onclick=()=>execute(async()=>{
  const draft=getDraft();
  const p=await call("prepare",{id:progress?.id,action,draft,
    seed:{txHash:el("seed-hash").value.trim(), outputIndex:Number(el("seed-index").value)},
    evidence:el("evidence").value.trim(),reserveLockAcknowledged:el("acknowledge-reserve").checked});
  render(p);
});

el("sign-tx").onclick=()=>execute(async()=>{
  const context=walletContext(), p=progress, attempt=generation;
  if(!p?.canSign || !p.tx || !context.api || !draftMatches(p)) throw new Error("No immutable body is awaiting this wallet.");
  if(await context.api.getNetworkId()!==0) throw new Error("Use a disposable local testnet wallet.");
  status("Review this exact transaction in your wallet. This is a transaction signature, not a session review.");
  let witness;
  try{witness=await context.api.signTx(p.tx,true);}
  catch{status("Wallet signature cancelled or declined. No witness was added.");return;}
  if(generation!==attempt || walletContext().session!==context.session || !draftMatches(p))
    throw new Error("Progress or wallet changed during signing. The signature was not imported.");
  render(await call("witness",{id:p.id,hash:p.hash,witness}));
});

el("export-tx").onclick=()=>execute(async()=>{
  if(!progress?.partial || !draftMatches(progress)) throw new Error("No current body to export.");
  el("import-tx").value=progress.partial;
  status("Partial transaction exported below. Share it privately with the pact participants.");
});
el("import-witnesses").onclick=()=>execute(async()=>{
  const partial=el("import-tx").value.trim();
  if(partial.length>200000) throw new Error("Partial transaction is too large.");
  const v=JSON.parse(partial);
  if(progress && (progress.id!==v.progressId || progress.hash!==v.txHash))
    throw new Error("This file belongs to different progress or a different transaction body.");
  const result=await call("import",{id:v.progressId,hash:v.txHash,partial});
  if(!draftMatches(result)) putDraft(result);
  render(result);
});
el("submit-tx").onclick=()=>execute(async()=>{
  if((!progress?.canSubmit && !progress?.canRetry) || !draftMatches(progress)) throw new Error("Required transaction signatures are missing.");
  render(await call("submit",{id:progress.id, hash:progress.hash,retry:progress.canRetry}));
});
el("cancel-tx").onclick=()=>execute(async()=>{
  render(await call("cancel",{id:progress.id,hash:progress.hash}));
});

async function invalidateOnEdit() {
  if(restoring) return;
  ++generation;
  const p=progress;
  sync();
  if(!p || draftMatches(p)) return;
  if(!p.canInvalidate || !walletContext().session){
    status("Draft changed. The stored transaction has not changed. Reopen its original draft to check its hash.");
    return;
  }
  try {
    const discarded=await call("cancel",{id:p.id,hash:p.hash});
    if(progress?.id===p.id) render(discarded);
    status("Draft changed. The unsubmitted body and its collected witnesses were cancelled. Review again before rebuilding.");
  } catch(e){status(e.message);}
}
el("draft").addEventListener("input",invalidateOnEdit);
el("load").addEventListener("click",invalidateOnEdit);
window.addEventListener("daopact-wallet",()=>{++generation;sync();});

el("copy-receipt").onclick=()=>execute(async()=>{
  if(!progress?.receiptLink) throw new Error("Confirm a closing transaction first.");
  const link=new URL(progress.receiptLink,location.origin).href;
  await navigator.clipboard.writeText(link);
  status("Self-contained receipt link copied; no wallet is required to verify it.");
});

const sumAda=rows=>rows.reduce((sum,r)=>sum+BigInt(r.output.amount.find(a=>a.unit==="lovelace")?.quantity??"0"),0n).toString();
const refs=rows=>rows.map(u=>u.input.txHash+":"+u.input.outputIndex+" → "+u.output.address+" ("+
  u.output.amount.map(a=>a.quantity+" "+a.unit).join(", ")+")").join("\n");
function showReceipt(r) {
  const summary=[
    `Network: ${r.network.id==="local" ? "Local Yaci" : "Cardano Preprod"} (magic ${r.network.magic})`,
    `Confirmed in block: ${r.block}`, `Closing: ${r.closingHash}`, `Accreditation: ${r.accreditationHash}`,
    `Opening: ${r.openingHash}`, `State token: ${r.stateUnit}`,
    `Rule: ${r.mode} · Sales criterion: ${r.criterion}`,`Initial treasury: ${r.initialFunds} lovelace`,
    `Paid to founders: ${r.totalPaid} lovelace`,
    `Retained reserve: ${r.reserve} lovelace (locked; no recovery path)`,`Fee: ${r.fee} lovelace`,
    `External fee funding: ${sumAda(r.externalInputs)} lovelace\n${refs(r.externalInputs)}`,
    `Fee-payer change: ${sumAda(r.feeChange)} lovelace\n${refs(r.feeChange)}`,r.notice];
  el("receipt-result").textContent=summary.join("\n");
  const payouts=el("receipt-payouts");
  payouts.replaceChildren();
  for(const founder of r.payouts){
    const row=document.createElement("tr");
    for(const value of [founder.keyHash,founder.address,founder.amount]){
      const cell=document.createElement("td");cell.textContent=value;row.append(cell);
    }
    payouts.append(row);
  }
  el("receipt-table").hidden=false;
}
async function verifyReceipt() {
  el("receipt-table").hidden=true;
  el("receipt-result").textContent="Verifying network, inclusion, treasury ancestry and exact ledger amounts…";
  el("load-receipt").disabled=true;
  try{
    const response=await fetch("/api/receipt",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({hash:el("receipt-hash").value.trim(),manifest:el("receipt-manifest").value.trim()})});
    const data=await response.json();if(!response.ok)throw new Error(data.error??"Receipt not verified.");
    showReceipt(data);
  }catch(e){el("receipt-result").textContent=e.message??"Receipt not verified.";}
  finally{el("load-receipt").disabled=false;}
}
el("load-receipt").onclick=verifyReceipt;
const hash=new URL(location.href).searchParams.get("receipt");
if(hash){
  el("receipt-hash").value=hash;
  const manifest=new URLSearchParams(location.hash.slice(1)).get("manifest");
  if(manifest){
    el("receipt-manifest").value=manifest;
    verifyReceipt();el("receipt-heading").scrollIntoView();
  }
}
try{el("progress-id").value=localStorage.getItem(storeKey)??"";}catch{}
sync();
