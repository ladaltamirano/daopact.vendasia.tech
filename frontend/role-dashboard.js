const $=id=>document.getElementById(id);
const roleNames={founder:"Founder",treasurer:"Treasurer",accreditor:"Accreditor",observer:"Accountant / observer"};
const roleTasks={
 founder:"Review the shared pact version and sign only with your own wallet when ready.",
 treasurer:"Prepare the next treasury action permitted by the pact and follow its receipt.",
 accreditor:"Review the period criterion and attest to submitted sales counts with an evidence commitment.",
 observer:"Inspect the public receipt and reconcile payouts, reserve and fees."
};
const text=(id,value)=>{const node=$(id);if(node)node.textContent=value;};
function draft(){try{return JSON.parse($("draft")?.value??"null")}catch{return null}}
function refresh(){
 const role=window.currentRole,d=draft();
 if(!role||!d){text("board-title","Connect a role to open your workspace");text("board-context","A role selection alone grants no authority.");text("board-decisions","Unknown");text("board-treasury","Fixture only");text("board-evidence","Unknown");text("board-receipt","No confirmed receipt");text("board-next","Connect a wallet and prove the role to see its next action.");}
 else {
  text("board-title",`${d.period} · ${roleNames[role]??"Unknown role"}`);
  text("board-context",`${d.founders.length} founders · ${d.mode} distribution · ${d.criterion} sales criterion · Draft fixture, not chain state`);
  const review=$("review-status")?.textContent??"";text("board-decisions",review.match(/\d+\/\d+/)?.[0]??"Reviews pending");
  text("board-treasury",`${d.treasury} lovelace · ${d.reserve} reserved · Simulation`);
  const status=$("tx-status")?.textContent??"";text("board-evidence",role==="accreditor"?"Accreditor action available when authorized":"Accreditation status not loaded");
  text("board-receipt",status.includes("Confirmed")?"Confirmed by provider":"No confirmed receipt");
  text("board-next",role==="founder"?roleTasks.founder:role==="treasurer"?roleTasks.treasurer:role==="accreditor"?roleTasks.accreditor:roleTasks.observer);
 }
 if($("invite-open"))$("invite-open").disabled=!role;
}
function syncTask(){const role=$("invite-role")?.value; if(role&&$("invite-task")&&!$("invite-task").dataset.edited)$("invite-task").value=roleTasks[role];}
window.addEventListener("daopact-wallet",e=>{window.currentRole=e.detail?.role??null;refresh()});
for(const id of ["draft","review-status","tx-status","tx-hash","missing-signers","receipt-result"]){const node=$(id);if(node)new MutationObserver(refresh).observe(node,{childList:true,subtree:true,characterData:true});}
$("invite-open")?.addEventListener("click",()=>{if(!window.currentRole){text("invite-status","Connect and prove your role before inviting a collaborator.");return;}$("invite-form").hidden=!$("invite-form").hidden;});
$("invite-role")?.addEventListener("change",()=>{if($("invite-task"))delete $("invite-task").dataset.edited;syncTask()});
$("invite-task")?.addEventListener("input",()=>{if($("invite-task"))$("invite-task").dataset.edited="true"});
$("invite-form")?.addEventListener("submit",e=>{
 e.preventDefault();
 if(!window.currentRole){text("invite-status","Connect and prove your pact role before creating an invitation.");return;}
 const email=$("invite-address").value.trim(),name=$("invite-inviter-name").value.trim(),reply=$("invite-inviter-email").value.trim(),task=$("invite-task").value.trim(),role=$("invite-role").value;
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!name||!/^\S+@\S+\.\S+$/.test(reply)||!task){text("invite-status","Enter the inviter name, a valid contact email, a valid invitee email and a task.");return;}
 text("invite-preview-inviter",`Invited by ${name} · Reply to ${reply} (provided, not verified)`);
 text("invite-preview-recipient",`To: ${email}`);
 text("invite-preview-pact",`Pact: ${draft()?.period??"Current pact"}`);
 text("invite-preview-role",`Proposed role: ${roleNames[role]}`);
 text("invite-preview-task",`Requested task: ${task}`);
 $("invite-preview").hidden=false;
 text("invite-status","Preview ready. No email was sent and no invitation record was created.");
 text("invite-acceptance-status","Preview only. No email was sent and no authority was granted.");
});
$("invite-decline")?.addEventListener("click",()=>text("invite-acceptance-status","Decline preview only. No invitation record or access was created."));
$("invite-accept")?.addEventListener("click",()=>text("invite-acceptance-status","Acceptance requires a valid one-time email link, an authenticated invitee wallet and server-side pact authorization. This preview cannot grant access."));
syncTask();refresh();
