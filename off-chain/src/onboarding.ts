import { randomBytes } from "node:crypto";
import { checkSignature, core } from "@meshsdk/core";
const { deserializeAddress, deserializeBech32Address, getPublicKeyFromCoseKey, Ed25519PublicKey } = core;
import type { DataSignature } from "@meshsdk/core";
export class Onboarding {
  private challenges = new Map<string, {payload:string;address:string;keyHash:string;role:string;expires:number}>();
  private sessions = new Map<string, {address:string;keyHash:string;role:string;expires:number}>();
  constructor(private domain:string, private now=()=>Date.now()) {}
  challenge(rawAddress:string, role:string) {
    for(const [k,v] of this.challenges) if(v.expires<=this.now())this.challenges.delete(k);
    if(this.challenges.size>=100)throw new Error("Too many pending challenges. Retry after five minutes.");
    if(!["founder","accreditor","treasurer","observer"].includes(role))throw new Error("Choose a founder, accreditor, treasurer, or observer role.");
    const parsed=deserializeAddress(rawAddress),address=parsed.toBech32();
    if(parsed.getNetworkId()!==0)throw new Error("Choose a testnet wallet. Preprod must also be verified separately.");
    const {pubKeyHash:keyHash}=deserializeBech32Address(address);
    if(!keyHash)throw new Error("A wallet payment key address is required.");
    const nonce=randomBytes(32).toString("hex"),expires=this.now()+300000;
    const payload=Buffer.from(JSON.stringify({action:"DAOPact session proof only; not a transaction or approval",domain:this.domain,nonce,address,role,expires})).toString("hex");
    this.challenges.set(nonce,{payload,address,keyHash,role,expires});
    return {nonce,payload,address,expires};
  }
  async verify(nonce:string,signed:DataSignature) {
    const c=this.challenges.get(nonce);this.challenges.delete(nonce);
    if(!c||c.expires<=this.now())throw new Error("Challenge expired or already used. Request a new challenge.");
    const publicKey=getPublicKeyFromCoseKey(signed.key);
    if(Ed25519PublicKey.fromBytes(publicKey).hash().hex()!==c.keyHash || !await checkSignature(c.payload,signed,c.address))
      throw new Error("The signature does not prove control of this payment address.");
    for(const [k,v] of this.sessions)if(v.expires<=this.now())this.sessions.delete(k);
    if(this.sessions.size>=100)throw new Error("Too many active sessions. Retry later.");
    const token=randomBytes(32).toString("hex"),session={address:c.address,keyHash:c.keyHash,role:c.role,expires:this.now()+1800000};
    this.sessions.set(token,session);return {token,...session};
  }
  session(token:string){const s=this.sessions.get(token);if(!s||s.expires<=this.now())throw new Error("Session expired. Connect again.");return s;}
  disconnect(token:string){this.sessions.delete(token);}
}
