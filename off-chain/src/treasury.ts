/** Planning model only. Amounts are lovelace; this module never submits transactions. */
export interface Founder { keyHash: string; address: string }
export interface Draft {
  version: 1;
  period: string;
  validFrom: string;
  validUntil: string;
  accreditor: string;
  founders: Founder[];
  treasury: string;
  reserve: string;
  estimatedFee: string;
  minimumOutput: string;
  contributions: Record<string, string>;
  mode: "equal" | "mixed";
  criterion: "signed" | "paid";
}
export const roundingRule = "Largest fractional remainder; ties use ascending payment key hash bytes.";
const integer = (s: unknown, label: string): bigint => {
  if (typeof s !== "string" || !/^(0|[1-9][0-9]*)$/.test(s) || s.length > 60)
    throw new Error(`${label} must be a non-negative integer string.`);
  return BigInt(s);
};
export function validateDraft(d: Draft): void {
  if (!d || d.version !== 1) throw new Error("Unsupported draft version.");
  if (!Array.isArray(d.founders) || !d.founders.length) throw new Error("Add at least one founder.");
  if (d.founders.length > 1000) throw new Error("Draft exceeds the local processing limit; this is not an on-chain capacity guarantee.");
  if (!d.period?.trim() || !/^[0-9a-f]{56}$/.test(d.accreditor)) throw new Error("Set a period and accreditor payment key hash.");
  if (!Number.isFinite(Date.parse(d.validFrom)) || !Number.isFinite(Date.parse(d.validUntil)) || Date.parse(d.validFrom) >= Date.parse(d.validUntil))
    throw new Error("Validity must have a start before its end.");
  if (!["equal", "mixed"].includes(d.mode) || !["signed", "paid"].includes(d.criterion)) throw new Error("Invalid distribution policy.");
  const keys = new Set<string>(), addresses = new Set<string>();
  for (const f of d.founders) {
    if (!/^[0-9a-f]{56}$/.test(f.keyHash) || typeof f.address !== "string" || !f.address.trim()) throw new Error("Each founder needs a payment key hash and address.");
    if (keys.has(f.keyHash) || addresses.has(f.address)) throw new Error("Founder keys and addresses must be unique.");
    keys.add(f.keyHash); addresses.add(f.address);
  }
  if (!d.contributions || Object.keys(d.contributions).length !== keys.size || Object.keys(d.contributions).some(k => !keys.has(k)))
    throw new Error("Contributions must contain exactly one entry per founder.");
  for (const k of keys) integer(d.contributions[k], "Contribution");
  for (const k of ["treasury", "reserve", "estimatedFee", "minimumOutput"] as const) integer(d[k], k);
  if (integer(d.minimumOutput, "Minimum output") === 0n) throw new Error("Minimum output must be positive.");
  if (BigInt(d.reserve) > BigInt(d.treasury)) throw new Error("Reserve exceeds treasury.");
}
function allocate(total: bigint, founders: Founder[], weights: bigint[]): bigint[] {
  const sum = weights.reduce((a,b) => a+b, 0n);
  const rows = weights.map((w,i) => ({ i, amount: total*w/sum, remainder: total*w%sum, key: founders[i].keyHash }));
  const remainder = total - rows.reduce((a,r) => a+r.amount, 0n);
  const ranked = [...rows].sort((a,b) => a.remainder === b.remainder ? (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) : a.remainder > b.remainder ? -1 : 1);
  for (let i=0; i<Number(remainder); i++) ranked[i].amount++;
  return rows.map(r => r.amount);
}
export function simulate(d: Draft, mode = d.mode) {
  validateDraft(d);
  if (mode !== "equal" && mode !== "mixed") throw new Error("Invalid distribution mode.");
  const total = BigInt(d.treasury)-BigInt(d.reserve);
  const equal = d.founders.map(() => 1n);
  const weights = d.founders.map(f => BigInt(d.contributions[f.keyHash]));
  const noContributions = weights.every(w => w === 0n);
  const baseTotal = mode === "equal" || noContributions ? total : total/2n;
  const base = allocate(baseTotal, d.founders, equal);
  const variable = mode === "equal" || noContributions ? d.founders.map(() => 0n) : allocate(total-baseTotal, d.founders, weights);
  const payouts = d.founders.map((f,i) => {
    const amount = base[i]+variable[i];
    return {...f, base: base[i].toString(), variable: variable[i].toString(), amount: amount.toString(), createsOutput: amount>0n, belowMinimum: amount>0n && amount<BigInt(d.minimumOutput)};
  });
  return { distributable: total.toString(), reserve: d.reserve, estimatedFee: d.estimatedFee, feesPaidSeparately: true,
    noContributions, payouts, canBuild: !payouts.some(p => p.belowMinimum), roundingRule };
}
/** Canonical order ignores UI ordering and local aliases; unknown import fields are discarded. */
export function canonicalDraft(d: Draft): string {
  validateDraft(d);
  return JSON.stringify({ version: 1, period:d.period, validFrom: new Date(d.validFrom).toISOString(), validUntil: new Date(d.validUntil).toISOString(),
    accreditor:d.accreditor, founders:[...d.founders].sort((a,b)=>a.keyHash<b.keyHash?-1:1).map(f=>({keyHash:f.keyHash,address:f.address})),
    treasury:d.treasury,reserve:d.reserve,estimatedFee:d.estimatedFee,minimumOutput:d.minimumOutput,mode:d.mode,criterion:d.criterion,
    contributions:Object.fromEntries(Object.entries(d.contributions).sort(([a],[b])=>a<b?-1:1)) });
}
export async function fingerprint(d: Draft): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalDraft(d)));
  return Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,"0")).join("");
}
export function importDraft(text: string): Draft { return JSON.parse(canonicalDraft(JSON.parse(text))); }
export interface DraftReview { draft: Draft; fingerprint: string; approvals: string[] }
export async function revise(previous: DraftReview, next: Draft): Promise<DraftReview> {
  const hash = await fingerprint(next);
  return {draft: importDraft(canonicalDraft(next)), fingerprint:hash, approvals:hash===previous.fingerprint?[...previous.approvals]:[]};
}
export function fixture(count=2): Draft {
  if (!Number.isInteger(count) || count<1 || count>3) throw new Error("Choose a one-, two-, or three-founder fixture.");
  const founders = Array.from({length:count},(_,i)=>({keyHash:(i+1).toString(16).padStart(56,"0"), address:`fixture-founder-${i+1}`}));
  return { version:1, period:"Demo period", validFrom:"2026-12-11T00:00:00Z",validUntil:"2026-12-12T00:00:00Z",accreditor:"a".repeat(56),founders,
    treasury:"1000000000",reserve:count===3?"100000000":"200000000",estimatedFee:"500000",minimumOutput:"1000000",
    contributions:Object.fromEntries(founders.map((f,i)=>[f.keyHash, count===3?String(3-i):String(i===0?3:1)])),mode:"mixed",criterion:"paid" };
}
