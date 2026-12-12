import { canonicalDraft, importDraft } from "/treasury.js";
import { discoverCip30Wallets, enableCip30Wallet, requireTestWallet, walletErrorText } from "/wallet-connector.mjs";
const $=id=>document.getElementById(id);
let token="",generation=0,selectedPactId=null,reviewedDraft=null,walletApi=null,connectedSession=null,sessionTimer=null,walletPoll=null;
const json=async(path,body)=>{const r=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${token}`},body:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw new Error(v.error);return v;};
export function walletContext(){return {session:connectedSession,api:walletApi,json};}
function disconnected(){clearTimeout(sessionTimer);clearInterval(walletPoll);reviewedDraft=null;selectedPactId=null;walletApi=null;connectedSession=null;window.currentFounder=null;window.currentRole=null;window.dispatchEvent(new Event("daopact-wallet"));}
async function invalidateSession(reason){const old=token;token="";generation++;disconnected();$("identity").textContent="";status(reason);if(old)await fetch('/api/disconnect',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${old}`},body:'{}'}).catch(()=>{});}
const status=text=>$("wallet-status").textContent=text;
window.addEventListener("daopact-pact-opened",event=>{selectedPactId=event.detail?.pact?.id??null;});
window.addEventListener("daopact-pact-switch",()=>{selectedPactId=null;reviewedDraft=null;});
function wallets(){
 const selector=$("wallet"),previous=selector.value,installed=discoverCip30Wallets(window.cardano);
 selector.replaceChildren();
 for(const {id,name}of installed){
  const o=document.createElement("option");o.value=id;o.textContent=name;selector.append(o);
 }
 if(installed.some(({id})=>id===previous))selector.value=previous;
 if(!installed.length&&!connectedSession)
  status("No CIP-30 wallet found. Open your Lace or Eternl extension, then refresh wallets. Never enter a seed phrase here.");
}
$("refresh-wallets").onclick=wallets;
$("cancel-wallet").onclick=()=>{void invalidateSession("Disconnected. Saved pacts are private until you reconnect.");$("connect-wallet").disabled=false;};
$("connect-wallet").onclick=async()=>{
 const attempt=++generation,role=$("role").value;
 $("connect-wallet").disabled=true;
 const previous=token;token="";disconnected();$("identity").textContent="";
 let step="Wallet connection";
 if(previous)void fetch('/api/disconnect',{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${previous}`},body:"{}"}).catch(()=>{});
 try{
  const id=$("wallet").value;
  status("Waiting for the wallet extension to connect. Check for a permission prompt.");
  const {api,checkNetworkMagic}=await enableCip30Wallet(window.cardano?.[id],id);
  if(attempt!==generation)return;
  step="Wallet account check";
  status("Wallet connected. Checking the selected account and network…");
  await requireTestWallet(api,checkNetworkMagic ? async()=>{
   const response=await fetch("/api/network");
   if(!response.ok)throw new Error("Could not check the app network. Retry without signing.");
   return response.json();
  } : undefined);
  if(attempt!==generation)return;
  const address=await api.getChangeAddress();if(attempt!==generation)return;
  step="Session challenge";
  const challenge=await json('/api/challenge',{address,role});if(attempt!==generation)return;
  step="Message signing";
  status("Confirm the session proof in your wallet. This does not sign a transaction.");
  const signed=await api.signData(address,challenge.payload);if(attempt!==generation)return;
  step="Session verification";
  status("Checking your signed message. No transaction was sent.");
  const session=await json('/api/verify',{nonce:challenge.nonce,signed});
  if(attempt!==generation){await fetch('/api/disconnect',{method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${session.token}`},body:"{}"}).catch(()=>{});return;}
  token=session.token;walletApi=api;connectedSession=session;
  window.currentFounder=session.role==="founder"?{keyHash:session.keyHash,address:session.address}:null;
  window.dispatchEvent(new CustomEvent("daopact-wallet",{detail:{role:session.role}}));
  sessionTimer=setTimeout(()=>void invalidateSession("Session expired. Connect again."),Math.max(0,session.expires-Date.now()));
  walletPoll=setInterval(async()=>{try{const activeAddress=await api.getChangeAddress();if(walletApi===api&&activeAddress!==address)await invalidateSession("Wallet account changed. Connect again.");}catch(error){if(walletApi===api)await invalidateSession(error?.code===-4?"Wallet account changed. Connect again.":"Wallet is unavailable. Connect again.");}},5000);
  status(`Verified ${session.role}: ${session.address.slice(0,18)}…${session.address.slice(-8)}. Testnet; preprod NOT verified. Fees, collateral and UTxO ownership NOT verified. Session expires ${new Date(session.expires).toLocaleTimeString()}.`);
  $("identity").textContent=`Payment key hash: ${session.keyHash} | Address: ${session.address}`;
 }catch(e){
  if(attempt===generation)status(`${step} cancelled or failed: ${walletErrorText(e).trim().replace(/\.$/,"")}. Retry; your draft is unchanged.`);
 }finally{if(attempt===generation)$("connect-wallet").disabled=false;}
};
$("review-draft").onclick=async()=>{try{if(!token)throw new Error("Connect and prove wallet control first.");const draft=JSON.parse($("draft").value),result=await json('/api/review',{draft,approve:true,pactId:selectedPactId??undefined});reviewedDraft={draft,pactId:selectedPactId};$("review-status").textContent=`${result.approved.length}/${draft.founders.length} founders reviewed ${result.fingerprint}. Missing: ${result.missing.join(', ')||'none'}. ${result.notice}`;}catch(e){$("review-status").textContent=e.message;}};
const revoke=()=>{if(token&&reviewedDraft){const {draft,pactId}=reviewedDraft;reviewedDraft=null;json('/api/review',{draft,pactId:pactId??undefined,revoke:true}).catch(()=>{});}};
$("draft").addEventListener("input",event=>{
 if(reviewedDraft){
  try {
   if(canonicalDraft(importDraft($("draft").value))===canonicalDraft(reviewedDraft.draft))return;
  }catch{/* An incomplete edit invalidates the previous review. */}
 }else if(event.detail?.restored)return;
 revoke();$("review-status").textContent="Draft edited. Previous version approvals do not apply; review the new fingerprint.";
});
$("load").addEventListener('click',()=>{revoke();$("review-status").textContent="New fixture loaded. Compare its fingerprint before review.";});
wallets();

const addSelf=document.createElement("button");addSelf.textContent="Add connected founder to draft";addSelf.onclick=()=>{if(!token||!window.currentFounder){status("Connect with a founder role first.");return;}window.dispatchEvent(new CustomEvent("verified-founder",{detail:window.currentFounder}));};$("identity").after(addSelf);

const verifyNetwork=document.createElement("button");verifyNetwork.textContent="Verify preprod funds";verifyNetwork.onclick=async()=>{try{if(!token||!walletApi)throw new Error("Connect and prove wallet control first.");status("Checking the server's preprod provider and wallet outputs…");const result=await json('/api/preprod',{utxos:await walletApi.getUtxos()??[],collateral:typeof walletApi.getCollateral==="function"?await walletApi.getCollateral()??[]:[]});status(`Provider verified preprod (genesis magic ${result.genesisMagic}); ${result.verifiedUtxos} owned UTxOs. Fee funds ${result.feeFunds} lovelace; pure-ADA collateral ${result.pureAdaCollateral} lovelace. ${result.notice}`);}catch(e){status(`Preprod verification failed: ${e.message}. Network and funds remain unverified.`);}};$("identity").after(verifyNetwork);
