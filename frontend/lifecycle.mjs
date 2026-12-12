import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, open, readFile, rename, unlink, stat } from "node:fs/promises";
import { TxBuilder } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";
import { canonicalDraft, fingerprint, importDraft, simulate } from "../off-chain/dist/treasury.js";
import { TreasuryTransactions, exportTreasuryTransaction, importTreasuryWitnesses } from "../off-chain/dist/treasury-transactions.js";
import { decodeReceiptManifest, encodeReceiptManifest, publicReceiptLink, readPublicReceipt } from "../off-chain/dist/public-receipt.js";
import { isHash, localChain, receiptChain } from "./yaci.mjs";

const actions = ["open", "accredit", "close"];
const mayCancel=(session,current)=>session.role!=="accreditor" || current?.action==="accredit";
const patchable = new Set(["ready", "pending", "provider-failed"]);
const approvalKey = record => record.workspacePactId ? record.workspacePactId+":"+record.draftHash : record.draftHash;
const safeId = v => typeof v === "string" && /^[a-f0-9]{48}$/.test(v);
const randomId = () => randomBytes(24).toString("hex");
const key = (u) => u.txHash+":"+u.outputIndex;
const inSeconds = (ms) => Math.floor(ms/1000)*1000;
const sameNetwork = (a,b) => a.id===b.id && a.magic===b.magic && a.systemStart===b.systemStart;

function mapping(record) {
  if (record.network.id==="preprod") {
    if(!record.preprodMapping) throw new Error("Preprod slot mapping is missing from this progress.");
    return {network:"preprod",slotTimeZero:BigInt(record.preprodMapping.slotTimeZero),
      source:"Verified Cardano Preprod slot clock",capacity:record.preprodMapping.capacity};
  }
  return {network:"preprod", slotTimeZero:BigInt(record.network.systemStart)*1000n,
    source:"Verified disposable Yaci network",
    capacity:{network:"preprod", maxFounders:record.draft.founders.length,
      evidenceReference:"Local pact fixture; no measured Preprod limit"}};
}
function participant(record, session) {
  return (session.role==="treasurer" && session.keyHash===record.payer.keyHash && session.address===record.payer.address) ||
    (session.role==="accreditor" && session.keyHash===record.draft.accreditor) ||
    (session.role==="founder" && record.draft.founders.some(f=>f.keyHash===session.keyHash&&f.address===session.address));
}
function nextAction(record) {
  return record.closingHash ? null : record.accreditationHash ? "close" : record.openingHash ? "accredit" : "open";
}
function assertReviews(record, approvals) {
  if (!record.draft.founders.every(f=>approvals.get(approvalKey(record))?.has(f.keyHash)))
    throw new Error("All listed founders must review this draft before a new transaction body is built.");
}
function attemptWindow(action, draft, chain, previousFrom) {
  const start=Date.parse(draft.validFrom), end=Date.parse(draft.validUntil), now=inSeconds(Date.now());
  // A rebuilt body uses a new validity bound. The old witness cannot authorize it.
  const from = Math.max(now-1000, previousFrom===undefined ? 0 : previousFrom+1000,
    action==="accredit" ? start : action==="close" ? end : 0);
  const until = Math.min(now+(chain.network.id==="preprod"?900000:120000), action==="open" ? start : action==="accredit" ? end : Infinity);
  if (action==="accredit" && now<start || action==="close" && now<end)
    throw new Error(action==="accredit" ? "Wait until the pact period starts." : "Wait until the pact period ends.");
  if (from>=until || from>now+1000 || until<=chain.tip.time*1000)
    throw new Error("No usable transaction validity window. Allow time for the next block or review a new period.");
  return {from,until};
}

export function createLifecycle({port, approvals, networkScope,
  directory=join(process.env.XDG_STATE_HOME || join(homedir(),".local","state"),"daopact",String(port),networkScope??""),
  getChain=localChain}={}) {
  // A single loopback server owns a port and the private directory for that port.
  // Serialize reads, writes and chain submission across all browser sessions.
  let queue=Promise.resolve();
  function serialize(run) {
    const task=queue.then(run,run); queue=task.catch(()=>{}); return task;
  }

  async function hasRecord(id) {
    if(!safeId(id))return false;
    try {return (await stat(join(directory,id+".json"))).isFile();}
    catch(error){if(error.code==="ENOENT")return false;throw error;}
  }
  async function load(id) {
    if (!safeId(id)) throw new Error("Enter the progress ID shared by the treasurer.");
    try {
      const record=JSON.parse(await readFile(join(directory,id+".json"),"utf8"));
      if (record.version!==1 || record.id!==id) throw new Error("Unsupported progress record.");
      return record;
    } catch (e) {
      if (e.code==="ENOENT") throw new Error("Progress not found on this local server.");
      throw e;
    }
  }
  async function save(record) {
    await mkdir(directory,{recursive:true,mode:0o700});
    const temp=join(directory,record.id+"."+randomId()+".tmp");
    try {
      const file=await open(temp,"wx",0o600);
      try{await file.writeFile(JSON.stringify(record)+"\n");await file.sync();}finally{await file.close();}
      await rename(temp,join(directory,record.id+".json"));
      const folder=await open(directory,"r");
      try{await folder.sync();}finally{await folder.close();}
    } finally { await unlink(temp).catch(()=>{}); }
  }
  async function inspect(record,chain,tx) {
    if (!record.current || !patchable.has(record.current.status)) return;
    const current=record.current;
    let outcome;
    try { outcome=await chain.lookup(current.hash); }
    catch {
      if (current.attempted) { current.status="provider-failed"; await save(record); }
      throw new Error("The provider could not check the transaction hash. Do not rebuild or resend until lookup works.");
    }
    if (outcome==="confirmed") {
      current.status="confirmed";
      record[{open:"openingHash",accredit:"accreditationHash",close:"closingHash"}[current.action]]=current.hash;
      await save(record); return;
    }
    const now=Date.now();
    if (now>=current.until) return invalidate(record,"expired");
    // Check each regular, collateral and reference input against the live index.
    const refs=[...tx.inputs,...(tx.collateral?.inputs??[]),...tx.referenceInputs];
    const groups=new Map();
    for (const input of refs) {
      const address=input.address;
      if (!address) throw new Error("Cannot resolve a transaction input.");
      if (!groups.has(address)) groups.set(address,new Set());
      groups.get(address).add(key(input));
    }
    for (const [address, required] of groups) {
      const live=new Set((await chain.provider.fetchAddressUTxOs(address)).map(v=>key(v.input)));
      if ([...required].some(ref=>!live.has(ref))) {
        // Indexing may finish between our first hash lookup and the UTxO query.
        if (await chain.lookup(current.hash)==="confirmed") return inspect(record,chain,tx);
        if (chain.network.id==="preprod" && current.attempted) {
          current.status="provider-failed";
          await save(record);
          throw new Error("An input is no longer indexed as unspent. Check the original hash; do not rebuild or send again yet.");
        }
        return invalidate(record,"stale");
      }
    }
  }
  async function invalidate(record,status) {
    record.current.status=status;
    delete record.current.built;
    approvals.delete(approvalKey(record));
    await save(record);
  }
  function payload(record, tx, session) {
    const current=record.current;
    const active = current && patchable.has(current.status);
    const guards=current?.action==="accredit" ? [record.draft.accreditor] : record.draft.founders.map(f=>f.keyHash);
    const allMissing=tx?.missing.map(k=>k.keyHash)??[];
    const missing=active ? guards.filter(k=>allMissing.includes(k)) : [];
    const restored={id:record.id,draft:record.draft,seed:record.seed,evidence:record.evidence,payer:record.payer.address,
      draftHash:record.draftHash,openingHash:record.openingHash,accreditationHash:record.accreditationHash,
      closingHash:record.closingHash,nextAction:nextAction(record),status:current?.status??"not-built",
      action:current?.action,hash:current?.hash,until:current?.until,attempted:current?.attempted??false,
      reviewed:record.draft.founders.filter(f=>approvals.get(approvalKey(record))?.has(f.keyHash)).length,
      guardRole:current?.action==="accredit"?"accreditor":"founders",required:guards.length,
      verified:active ? guards.length-missing.length : current?.status==="confirmed"? guards.length:0,
      missing: active ? missing : [],otherMissing:active ? allMissing.filter(k=>!guards.includes(k)) : [],
      canPrepare:session.role==="treasurer" && (!current || ["confirmed","cancelled","expired","stale"].includes(current.status)) && !!nextAction(record),
      canSign:!!active && current.status==="ready" && allMissing.includes(session.keyHash),
      canSubmit:!!active && session.role==="treasurer" && allMissing.length===0 && !current.attempted,
      canRetry:!!active && session.role==="treasurer" && allMissing.length===0 && current.attempted && Date.now()-current.attemptedAt>=15000,
      canInvalidate:current?.status==="ready" && !current.attempted && mayCancel(session,current),
      tx:active && current.status==="ready" ? tx?.tx : undefined,
      fee:tx?.fee.toString(),
      collateral:tx?.collateral?.inputs?.map(input=>({ref:key(input),address:input.address})),
      partial:active && current.status==="ready" ? JSON.stringify({version:1,progressId:record.id,...JSON.parse(exportTreasuryTransaction(tx))}) : undefined};
    if (record.closingHash) {
      const manifest=encodeReceiptManifest({draft:record.draft,mapping:mapping(record),seed:record.seed,
        openingHash:record.openingHash,closingHash:record.closingHash,evidence:record.evidence},record.network);
      restored.receiptLink=publicReceiptLink(record.closingHash,manifest);
    }
    return restored;
  }

  async function operate(command,body,session) {
    const record=body.id?await load(body.id):body.newProgressId&&await hasRecord(body.newProgressId)?await load(body.newProgressId):null;
    if(record&&(record.workspacePactId??null)!==(body.workspacePactId??null))
      throw new Error("Progress does not belong to the selected pact.");
    const observer=body.readOnly===true&&session.role==="observer"&&command==="status"&&Boolean(record?.workspacePactId);
    if (record&&!observer&&!participant(record,session)) throw new Error("This wallet is not an authorized participant in this pact.");
    if (!record && (command!=="prepare" || body.action!=="open" || session.role!=="treasurer"))
      throw new Error("Only the treasurer can create opening progress.");
    const chain=await getChain(), builder=new TxBuilder({network:chain.meshNetwork,provider:chain.provider});
    if (record&&!sameNetwork(record.network,chain.network))
      throw new Error("Progress belongs to a different chain instance.");
    const r=record??{
      version:1,id:body.newProgressId??randomId(),workspacePactId:body.workspacePactId??null,draft:importDraft(JSON.stringify(body.draft)),network:chain.network,
      seed:body.seed,evidence:body.evidence,payer:{address:session.address,keyHash:session.keyHash}
    };
    if (!record) {
      if(chain.network.id==="preprod")
        r.preprodMapping={slotTimeZero:String(chain.slotTimeZero),capacity:chain.capacity};
      r.draftHash=await fingerprint(r.draft);
    }
    if(chain.network.id==="preprod" && mapping(r).slotTimeZero!==BigInt(chain.slotTimeZero))
      throw new Error("Progress belongs to a different Preprod slot mapping.");
    if (!isHash(r.evidence)) throw new Error("Supply a 32-byte hex evidence commitment.");
    if (r.draft.founders.some(f=>f.address===r.payer.address || f.keyHash===r.payer.keyHash))
      throw new Error("Use a distinct funded fee-payer account for the Treasurer role.");
    let tx=r.current?.built ? await builder.restore(r.current.built) : undefined;
    if (tx && tx.txHash!==r.current.hash) throw new Error("Stored transaction hash could not be verified.");
    if (tx && patchable.has(r.current.status)) await inspect(r,chain,tx);
    const c=r.current;
    if (command==="prepare") {
      if (session.role!=="treasurer" || session.keyHash!==r.payer.keyHash) throw new Error("Only the treasurer can build.");
      if (c && patchable.has(c.status)) throw new Error("Check or cancel the existing unsigned body before building another.");
      if (body.reserveLockAcknowledged!==true) throw new Error("Acknowledge that the reserve has no recovery path in this demo.");
      const action=body.action;
      if (!actions.includes(action) || action!==nextAction(r)) throw new Error("Prepare opening, accreditation and closing in ledger order.");
      if (body.draft && canonicalDraft(importDraft(JSON.stringify(body.draft)))!==canonicalDraft(r.draft))
        throw new Error("The draft no longer matches this progress. Reopen it or start a new pact.");
      assertReviews(r,approvals);
      if (!simulate(r.draft).canBuild)
        throw new Error("Review a valid distribution before locking treasury funds; a payout is below the minimum.");
      const wallet={getChangeAddress:async()=>r.payer.address,
        getUtxos:()=>chain.provider.fetchAddressUTxOs(r.payer.address),
        getNetworkId:async()=>0};
      const treasury=new TreasuryTransactions({provider:chain.provider, network:chain.meshNetwork,wallet,
        draft:r.draft,mapping:mapping(r),seed:r.seed,reserveLockAcknowledged:true});
      if (action==="open") {
        const seed=(await chain.provider.fetchAddressUTxOs(r.payer.address)).find(u=>key(u.input)===key(r.seed));
        if (!seed) throw new Error("Choose an unspent one-shot seed owned by the treasurer on the selected network.");
      }
      const window=attemptWindow(action,r.draft,chain,c?.action===action ? c.from : undefined);
      const previous=action==="accredit" ? r.openingHash : action==="close" ? r.accreditationHash : null;
      const state=previous ? (await chain.provider.fetchUTxOs(previous)).find(u=>
        u.output.address===treasury.pact.address && u.output.amount.some(a=>a.unit===treasury.pact.unit && a.quantity==="1")) : undefined;
      tx=await treasury.build(action,window,state,r.evidence);
      if (c?.hash===tx.txHash) throw new Error("Rebuild would repeat the old body. Wait one slot and retry.");
      r.current={action,hash:tx.txHash,from:window.from,until:window.until,status:"ready",attempted:false,built:tx.toJSON()};
      await save(r);
    } else if (command==="cancel") {
      if(!mayCancel(session,c))throw new Error("The accreditor may only cancel accreditation progress.");
      if (!c || c.hash!==body.hash || c.status!=="ready" || c.attempted)
        throw new Error("Cannot cancel a body already submitted or replaced. Check the hash.");
      await invalidate(r,"cancelled");
    } else if (command==="witness" || command==="import") {
      if (!tx || c.hash!==body.hash || c.status!=="ready") throw new Error("The current body is not awaiting witnesses.");
      assertReviews(r,approvals);
      if (command==="witness") {
        if (!tx.missing.some(v=>v.keyHash===session.keyHash)) throw new Error("This wallet has no missing signature for this body.");
        const witness=body.witness;
        if(typeof witness!=="string" || witness.length>32000 || !/^[a-f0-9]+$/i.test(witness)) throw new Error("Invalid CIP-30 witness.");
        await tx.addWitnesses(witness);
        if (tx.missing.some(v=>v.keyHash===session.keyHash)) throw new Error("The wallet did not witness its required key on this body.");
      } else {
        if(typeof body.partial!=="string" || body.partial.length>200000) throw new Error("Invalid partial transaction.");
        const imported=JSON.parse(body.partial);
        if(imported.progressId!==r.id) throw new Error("The partial transaction belongs to different progress.");
        await importTreasuryWitnesses(tx,body.partial);
      }
      c.built=tx.toJSON(); await save(r);
    } else if (command==="submit") {
      if (session.role!=="treasurer") throw new Error("Only the treasurer can submit.");
      if (!c || c.hash!==body.hash) throw new Error("Transaction body has changed. Refresh progress.");
      if (patchable.has(c.status)) {
        if (!tx?.signedTx) throw new Error("Required transaction signatures are missing.");
        if (c.attempted && (body.retry!==true || Date.now()-c.attemptedAt<15000)) return payload(r,tx,session);
        if (!c.attempted) assertReviews(r,approvals);
        // Persist uncertainty before sending; after reload every retry begins with hash lookup.
        c.attempted=true;c.attemptedAt=Date.now();c.status="pending";await save(r);
        try { await tx.submit({signal:AbortSignal.timeout(12000)}); } catch { c.status="provider-failed"; }
        c.built=tx.toJSON();await save(r);
      }
    } else if (command!=="status") throw new Error("Unknown progress action.");
    if(observer){
      const {tx:unsigned,partial,seed,collateral,...publicState}=payload(r,r.current?.built ? tx : undefined,session);
      return {...publicState,canPrepare:false,canSign:false,canSubmit:false,canRetry:false,canInvalidate:false};
    }
    return payload(r,r.current?.built ? tx : undefined,session);
  }

  return {
    hasRecord,
    handle:(command,body,session)=>serialize(()=>operate(command,body,session)),
    authorizeInvitation:(id,session)=>serialize(async()=>{
      const record=await load(id);
      if(!participant(record,session))throw new Error("This wallet is not an authorized participant in this pact.");
      return {id:record.id,draftHash:record.draftHash};
    }),
    async receipt(body,{localOnly=false}={}) {
      const {request,network}=decodeReceiptManifest(body.manifest,body.hash);
      if(localOnly && network.id!=="local")throw new Error("The disposable browser fixture only verifies local Yaci receipts.");
      const chain=await receiptChain(network);
      if (chain.slotTimeZero!==undefined && chain.slotTimeZero!==request.mapping.slotTimeZero)
        throw new Error("Receipt slot clock does not match the verified chain.");
      return readPublicReceipt(chain.provider,body.hash,body.manifest,async()=>chain.observed);
    }
  };
}
