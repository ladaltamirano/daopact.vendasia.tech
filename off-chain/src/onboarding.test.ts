import { describe, expect, it } from "vitest";
import { MeshWallet } from "@meshsdk/core";
import { Onboarding } from "./onboarding.js";
async function wallet(networkId=0){const brewed=MeshWallet.brew();const words=Array.isArray(brewed)?brewed:String(brewed).split(" ");const w=new MeshWallet({networkId,key:{type:"mnemonic",words}});await w.init();return w;}
describe("Wallet proof of control",()=>{
 it("verifies a payment-key signature, binds domain and role, and rejects nonce replay",async()=>{
  const w=await wallet(),address=await w.getChangeAddress(),auth=new Onboarding("http://127.0.0.1:3000");
  const c=auth.challenge(address,"founder");
  expect(Buffer.from(c.payload,"hex").toString()).toContain("http://127.0.0.1:3000");
  const signature=await w.signData(c.payload,address),s=await auth.verify(c.nonce,signature);
  expect(s.address).toBe(address);expect(s.role).toBe("founder");expect(auth.session(s.token).keyHash).toHaveLength(56);
  await expect(auth.verify(c.nonce,signature)).rejects.toThrow("already used");
  auth.disconnect(s.token);expect(()=>auth.session(s.token)).toThrow("Session expired");
 });
 it("rejects another key and altered payload",async()=>{
  const w=await wallet(),other=await wallet(),address=await w.getChangeAddress(),auth=new Onboarding("http://127.0.0.1:3000");
  const c=auth.challenge(address,"founder");
  await expect(auth.verify(c.nonce,await other.signData(c.payload,await other.getChangeAddress()))).rejects.toThrow("does not prove");
  const next=auth.challenge(address,"accreditor");
  await expect(auth.verify(next.nonce,await w.signData(Buffer.from("wrong challenge").toString("hex"),address))).rejects.toThrow("does not prove");
 });
 it("rejects expired challenges, sessions, wrong roles and mainnet",async()=>{
  let now=1000000;const auth=new Onboarding("http://127.0.0.1:3000",()=>now),w=await wallet(),address=await w.getChangeAddress();
  const c=auth.challenge(address,"founder"),sig=await w.signData(c.payload,address);now+=300001;
  await expect(auth.verify(c.nonce,sig)).rejects.toThrow("expired");
  const next=auth.challenge(address,"founder"),s=await auth.verify(next.nonce,await w.signData(next.payload,address));now+=1800001;
  expect(()=>auth.session(s.token)).toThrow("expired");
  expect(()=>auth.challenge(address,"judge")).toThrow("role");
  const mainnet=await wallet(1);const mainAddress=await mainnet.getChangeAddress();expect(()=>auth.challenge(mainAddress,"founder")).toThrow("testnet");
 });
});
