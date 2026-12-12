const $=id=>document.getElementById(id);
let token="",generation=0,reviewedDraft=null,walletApi=null,connectedSession=null;
const json=async(path,body)=>{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw new Error(v.error);return v;};
export function walletContext(){return {session:connectedSession,api:walletApi,json};}
function disconnected(){walletApi=null;connectedSession=null;window.currentFounder=null;window.dispatchEvent(new Event("daopact-wallet"));}
const status=text=>$("wallet-status").textContent=text;
function wallets(){
 $("wallet").replaceChildren();
 for(const [id,w]of Object.entries(window.cardano??{}))if(typeof w?.enable==="function"&&typeof w.name==="string"){
  const o=document.createElement("option");o.value=id;o.textContent=w.name;$("wallet").append(o);
 }
 if(!$("wallet").options.length)status("No CIP-30 wallet found. Install a wallet extension in a separate browser profile; never enter a seed phrase here.");
}
$("refresh-wallets").onclick=wallets;
$("cancel-wallet").onclick=async()=>{generation++;if(token)await json('/api/disconnect',{}).catch(()=>{});token="";disconnected();$("connect-wallet").disabled=false;$("identity").textContent="";status("Disconnected. Your draft is unchanged.");};
$("connect-wallet").onclick=async()=>{
 const attempt=++generation;$("connect-wallet").disabled=true;
 if(token)await json('/api/disconnect',{}).catch(()=>{});token="";disconnected();$("identity").textContent="";
 try{
  const extension=window.cardano?.[$("wallet").value];if(!extension)throw new Error("Select an installed wallet and retry.");
  const api=await extension.enable();if(attempt!==generation)return;
  if(await api.getNetworkId()!==0)throw new Error("Select a testnet wallet. Preprod requires separate provider and UTxO verification.");
  const address=await api.getChangeAddress();
  const challenge=await json('/api/challenge',{address,role:$("role").value});if(attempt!==generation)return;
  status("Confirm the session proof in your wallet. This does not sign a transaction.");
  const signed=await api.signData(address,challenge.payload);if(attempt!==generation)return;
  const session=await json('/api/verify',{nonce:challenge.nonce,signed});
  if(attempt!==generation){await fetch('/api/disconnect',{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${session.token}`},body:"{}"}).catch(()=>{});return;}
  token=session.token;walletApi=api;window.currentRole=session.role;window.dispatchEvent(new CustomEvent("daopact-wallet",{detail:{role:session.role}}));connectedSession=session;
  window.currentFounder=session.role==="founder"?{keyHash:session.keyHash,address:session.address}:null;
  window.dispatchEvent(new Event("daopact-wallet"));
  status(`Verified ${session.role}: ${session.address.slice(0,18)}…${session.address.slice(-8)}. Testnet; preprod NOT verified. Fees, collateral and UTxO ownership NOT verified. Session expires ${new Date(session.expires).toLocaleTimeString()}.`);
  $("identity").textContent=`Payment key hash: ${session.keyHash} | Address: ${session.address}`;
 }catch(e){status(`Connection cancelled or failed: ${e.message??"Wallet declined the request"}. Retry; your draft is unchanged.`);}finally{$("connect-wallet").disabled=false;}
};
$("review-draft").onclick=async()=>{try{if(!token)throw new Error("Connect and prove wallet control first.");const draft=JSON.parse($("draft").value),result=await json('/api/review',{draft,approve:true});reviewedDraft=draft;$("review-status").textContent=`${result.approved.length}/${draft.founders.length} founders reviewed ${result.fingerprint}. Missing: ${result.missing.join(', ')||'none'}. ${result.notice}`;}catch(e){$("review-status").textContent=e.message;}};
const revoke=()=>{if(token&&reviewedDraft){const draft=reviewedDraft;reviewedDraft=null;json('/api/review',{draft,revoke:true}).catch(()=>{});}};
$("draft").addEventListener('input',()=>{revoke();$("review-status").textContent="Draft edited. Previous version approvals do not apply; review the new fingerprint.";});
$("load").addEventListener('click',()=>{revoke();$("review-status").textContent="New fixture loaded. Compare its fingerprint before review.";});
wallets();

const addSelf=document.createElement("button");addSelf.textContent="Add connected founder to draft";addSelf.onclick=()=>{if(!token||!window.currentFounder){status("Connect with a founder role first.");return;}window.dispatchEvent(new CustomEvent("verified-founder",{detail:window.currentFounder}));};$("identity").after(addSelf);

const verifyNetwork=document.createElement("button");verifyNetwork.textContent="Verify preprod funds";verifyNetwork.onclick=async()=>{try{if(!token||!walletApi)throw new Error("Connect and prove wallet control first.");status("Checking the server's preprod provider and wallet outputs…");const result=await json('/api/preprod',{utxos:await walletApi.getUtxos()??[],collateral:typeof walletApi.getCollateral==="function"?await walletApi.getCollateral()??[]:[]});status(`Provider verified preprod (genesis magic ${result.genesisMagic}); ${result.verifiedUtxos} owned UTxOs. Fee funds ${result.feeFunds} lovelace; pure-ADA collateral ${result.pureAdaCollateral} lovelace. ${result.notice}`);}catch(e){status(`Preprod verification failed: ${e.message}. Network and funds remain unverified.`);}};$("identity").after(verifyNetwork);
