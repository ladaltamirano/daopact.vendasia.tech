// Opt-in local test adapter. Keys are generated in memory and never leave this process.
import { MeshWallet, core } from "../off-chain/node_modules/@meshsdk/core/dist/index.js";
import { fixture } from "../off-chain/dist/treasury.js";
import { localChain } from "./yaci.mjs";

let setup;
const actors = {};
const labels = {a:"Yaci Founder A", b:"Yaci Founder B", c:"Yaci Accreditor", t:"Yaci Treasurer", o:"Yaci Observer"};
const wait = ms => new Promise(r=>setTimeout(r,ms));
async function init() {
  const chain = await localChain();
  for (const id of Object.keys(labels)) {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const w = new MeshWallet({networkId:0,key:{type:"mnemonic",words},fetcher:chain.provider,submitter:chain.provider});
    await w.init();
    const address=await w.getChangeAddress();
    actors[id]={w,address,keyHash:core.deserializeBech32Address(address).pubKeyHash};
  }
  const t=actors.t.address;
  await chain.provider.addressTopup(t,"10");
  await chain.provider.addressTopup(t,"10000");
  let seed;
  for(let i=0;i<40;i++){
    const funds=await chain.provider.fetchAddressUTxOs(t);
    seed=funds.find(u=>u.output.amount.some(a=>a.unit==="lovelace"&&BigInt(a.quantity)>10000000n))?.input;
    if(seed&&funds.length>=2)break;
    await wait(1000);
  }
  if(!seed)throw new Error("Faucet outputs did not become available.");
  return seed;
}
const js=`const fixtureRpc=async (id,command,args=[])=>{
  const r=await fetch('/__fixture',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,command,args})});
  const data=await r.json();if(!r.ok)throw new Error(data.error);return data;
};
const testBridge=Object.fromEntries(Object.entries(${JSON.stringify(labels)}).map(([id,name])=>[id,{
  name, enable:async()=>({
    getNetworkId:async()=>0,getChangeAddress:()=>fixtureRpc(id,'address'),
    signData:(a,p)=>fixtureRpc(id,'data',[a,p]),signTx:(c)=>fixtureRpc(id,'tx',[c])
  })
}]));
window.cardano??={};Object.assign(window.cardano,testBridge);
// Keep the provider fixed and invalidate an enabled API when its account changes.
let switchableAccount='a', switchableVersion=0;
window.cardano.yaciSwitchable={
  name:'Yaci Switchable Wallet',
  enable:async()=>{
    const id=switchableAccount, version=switchableVersion;
    const account=()=>{
      if(version!==switchableVersion)throw Object.assign(new Error('Account changed'),{code:-4,info:'Account changed'});
      return id;
    };
    return {
      getNetworkId:async()=>0,
      getChangeAddress:()=>fixtureRpc(account(),'address'),
      signData:(address,payload)=>fixtureRpc(account(),'data',[address,payload]),
      signTx:(body)=>fixtureRpc(account(),'tx',[body])
    };
  }
};
const switchAccount=document.createElement('button');
switchAccount.textContent='Switch disposable wallet account (A)';
switchAccount.onclick=()=>{
  switchableAccount=switchableAccount==='a'?'o':'a'; switchableVersion++;
  switchAccount.textContent='Switch disposable wallet account ('+(switchableAccount==='a'?'A':'Observer')+')';
};
document.querySelector('main').prepend(switchAccount);

const panel=document.createElement('section'),button=document.createElement('button'),state=document.createElement('p');
button.textContent='Generate local fixture draft';state.id='fixture-state';panel.append(button,state);document.querySelector('main').prepend(panel);
button.onclick=async()=>{button.disabled=true;state.textContent='Funding disposable Yaci wallets…';try{
  const f=await fixtureRpc('t','setup');
  document.getElementById('draft').value=JSON.stringify(f.draft,null,2);
  document.getElementById('draft').dispatchEvent(new Event('input'));
  document.getElementById('seed-hash').value=f.seed.txHash;
  document.getElementById('seed-index').value=f.seed.outputIndex;
  document.getElementById('evidence').value=f.evidence;
  document.getElementById('simulate').click();
  state.textContent='Fixture ready. Opens until '+f.draft.validFrom+'; accreditation ends '+f.draft.validUntil;
}catch(e){state.textContent=e.message;}finally{button.disabled=false;}};
`;
export async function fixtureRoute(req,res,reply,headers,host) {
  if(req.method==="GET" && req.url==="/__fixture.js"){
    res.writeHead(200,{...headers,"Content-Type":"text/javascript"});res.end(js);return true;
  }
  if(req.method!=="POST" || req.url!=="/__fixture")return false;
  try {
    if (req.headers.origin!=="http://"+host) throw new Error("Fixture origin mismatch.");
    let text="";for await(const c of req){text+=c;if(text.length>100000)throw new Error("Fixture request too large.");}
    const {id,command,args}=JSON.parse(text);
    if (!Object.hasOwn(labels,id)) throw new Error("Unknown disposable fixture wallet.");
    setup??=init();const seed=await setup;
    const {w,address}=actors[id];
    if(command==="setup"){
      const d=fixture(2),start=Math.floor(Date.now()/1000)*1000+100000,end=start+60000;
      d.period="Browser Yaci demo";
      d.validFrom=new Date(start).toISOString();d.validUntil=new Date(end).toISOString();
      d.accreditor=actors.c.keyHash;
      d.founders=[actors.a,actors.b].map(({address,keyHash})=>({address,keyHash}));
      d.contributions={[actors.a.keyHash]:"3",[actors.b.keyHash]:"1"};
      reply(200,{draft:d,seed,evidence:"e".repeat(64)});return true;
    }
    if(command==="address")reply(200,address);
    else if(command==="data"&&args[0]===address)reply(200,await w.signData(args[1],address));
    else if(command==="tx"){await localChain();reply(200,await w.signTxWitnesses(args[0]));}
    else throw new Error("Unknown fixture operation.");
  }catch(e){reply(400,{error:e.message});}
  return true;
}
