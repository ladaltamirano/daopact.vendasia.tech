import { TxBuilder, guard, mint, output, spend, validity, serializeData, core } from "@meshsdk/core";
import type { BuiltTx, NetworkInput, TxWallet, UTxO, TxPart, IFetcher, ISubmitter } from "@meshsdk/core";
import type { Draft } from "./treasury.js";
import { canonicalDraft, simulate } from "./treasury.js";
import { deriveTreasury, treasuryState, treasuryAccreditation, treasuryClose } from "./treasury-protocol.js";
import type { TreasurySeed, TreasurySlotMapping } from "./treasury-protocol.js";

export interface TreasuryTransactionContext {
  provider: IFetcher & ISubmitter;
  network: NetworkInput;
  wallet: TxWallet;
  draft: Draft;
  mapping: TreasurySlotMapping;
  seed: TreasurySeed;
  reserveLockAcknowledged: boolean;
}
export type TreasuryAction = "open" | "accredit" | "close";

/** Build one immutable body; participants sign that body independently. */
export class TreasuryTransactions {
  private readonly builder: TxBuilder;
  private readonly context: TreasuryTransactionContext;
  readonly pact: ReturnType<typeof deriveTreasury>;
  constructor(context: TreasuryTransactionContext) {
    if (!context.reserveLockAcknowledged) throw new Error("Acknowledge that the closed reserve remains locked.");
    this.context = {...context, draft: JSON.parse(canonicalDraft(context.draft)), seed:{...context.seed}, mapping: {...context.mapping}};
    this.pact = deriveTreasury(this.context.draft, context.seed, this.context.mapping);
    this.builder = new TxBuilder({provider: context.provider, network: context.network});
  }

  async build(action: TreasuryAction, window: {from: number; until: number}, state?: UTxO, evidence = ""): Promise<BuiltTx> {
    if (!["open","accredit","close"].includes(action)) throw new Error("Unknown treasury action.");
    const {draft, mapping, seed, wallet} = this.context;
    const start = Date.parse(draft.validFrom), end = Date.parse(draft.validUntil);
    if (!Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.until) || window.from >= window.until)
      throw new Error("Supply a finite transaction validity window.");
    if (action === "open" ? window.until > start : action === "accredit" ? window.from < start || window.until > end : window.from < end)
      throw new Error("Transaction validity is outside the action's period.");
    const change = await wallet.getChangeAddress();
    if (draft.founders.some(f => f.address === change)) throw new Error("Use a separate fee change address so founder payouts remain exact.");
    const parts: TxPart[] = [validity({from: window.from, until: window.until})];
    const script = {code: this.pact.script, version: "V3" as const};
    if (action === "open") {
      const candidates = await this.context.provider.fetchUTxOs(seed.txHash);
      const resolved = candidates.find(u => u.input.outputIndex === seed.outputIndex);
      if (!resolved) throw new Error("The one-shot seed is no longer available.");
      const unspent = await this.context.provider.fetchAddressUTxOs(resolved.output.address);
      if (!unspent.some(u => u.input.txHash === seed.txHash && u.input.outputIndex === seed.outputIndex))
        throw new Error("The one-shot seed was consumed; choose a new seed and request new reviews.");
      parts.push(spend.pubKey({utxo: resolved}), mint.plutus({script, redeemer: {data: {alternative:0, fields:[]}}, assets: {[this.pact.unit.slice(56)]:1n}}));
    } else {
      if (!state || state.output.address !== this.pact.address || state.output.amount.length !== 2 ||
          state.output.amount.find(a => a.unit === this.pact.unit)?.quantity !== "1" ||
          state.output.amount.find(a => a.unit === "lovelace")?.quantity !== draft.treasury)
        throw new Error("Resolve the current treasury state before building.");
      const expected = serializeData(treasuryState(draft, mapping, action === "accredit" ? "open" : "accredited", evidence), "Mesh");
      if (state.output.plutusData !== expected) throw new Error("State datum differs from the reviewed pact and accreditation.");
      const current = await this.context.provider.fetchAddressUTxOs(this.pact.address);
      if (!current.some(u => u.input.txHash === state.input.txHash && u.input.outputIndex === state.input.outputIndex && u.output.plutusData === state.output.plutusData && u.output.address === state.output.address))
        throw new Error("Treasury input was consumed or changed; rebuild and request new signatures.");
      parts.push(spend.plutus({utxo: state, script, redeemer: {data: action === "accredit" ? treasuryAccreditation(draft,evidence) : treasuryClose()}}));
    }
    const signers = action === "accredit" ? [draft.accreditor] : draft.founders.map(f => f.keyHash);
    parts.push(...signers.map(keyHash => guard.pubKey({keyHash})));
    const phase = action === "open" ? "open" : action === "accredit" ? "accredited" : "closed";
    parts.push(output({address: this.pact.address, value: {lovelace: BigInt(action === "close" ? draft.reserve : draft.treasury), [this.pact.unit]:1n}, datum: {type:"inline", data: treasuryState(draft,mapping,phase,evidence)}, label:"treasury"}));
    if (action === "close") {
      const result = simulate(draft);
      if (!result.canBuild) throw new Error("A founder payout is below the agreed minimum output.");
      for (const row of result.payouts) if (row.createsOutput)
        parts.push(output({address:row.address,value:{lovelace:BigInt(row.amount)},label:row.keyHash}));
    }
    return this.builder.build(parts, {payer:wallet});
  }
}

/** Portable partial transactions contain no private keys. */
export function exportTreasuryTransaction(built: BuiltTx): string {
  return JSON.stringify({version:1, txHash:built.txHash, tx:built.partialTx});
}
export async function importTreasuryWitnesses(built: BuiltTx, text: string): Promise<void> {
  if (text.length > 200000) throw new Error("Partial transaction is too large.");
  const incoming = JSON.parse(text);
  if (incoming.version !== 1 || incoming.txHash !== built.txHash || typeof incoming.tx !== "string") throw new Error("Partial transaction belongs to a different body.");
  const actualHash = core.deserializeTx(incoming.tx).body().hash();
  if (actualHash !== built.txHash) throw new Error("Partial transaction body hash mismatch.");
  await built.addWitnesses(incoming.tx);
}

export type TreasuryDeliveryStatus = "ready" | "cancelled" | "pending" | "confirmed" | "expired" | "stale" | "provider-failed";
export interface TreasuryDeliveryChain {
  /** Return absent only for an authoritative not-found, never for transport errors. */
  lookup(hash: string): Promise<"confirmed" | "absent">;
  currentTime(): Promise<number>;
  unspent(refs: TreasurySeed[]): Promise<boolean>;
}
/** Retrying sends the same bytes only, after checking their hash on chain. */
export class TreasuryDelivery {
  status: TreasuryDeliveryStatus = "ready";
  private attempted = false;
  private inFlight?: Promise<TreasuryDeliveryStatus>;
  constructor(readonly transaction: BuiltTx, private readonly chain: TreasuryDeliveryChain) {}
  cancel(): void {
    if (this.attempted || this.inFlight) throw new Error("Submission may already be pending. Check its hash on chain.");
    this.status = "cancelled";
  }
  submit(): Promise<TreasuryDeliveryStatus> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.advance().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }
  private async advance(): Promise<TreasuryDeliveryStatus> {
    if (["cancelled","confirmed","expired","stale"].includes(this.status)) return this.status;
    if (this.transaction.missing.length) throw new Error("Required transaction signatures are missing.");
    try {
      if (await this.chain.lookup(this.transaction.txHash) === "confirmed") return this.status = "confirmed";
      const until = this.transaction.validity?.until;
      if (until === undefined) throw new Error("A finite expiry is required before submission.");
      if (await this.chain.currentTime() >= until) return this.status = "expired";
      const refs = this.transaction.inputs.map(u => ({txHash:u.txHash,outputIndex:u.outputIndex}));
      if (!await this.chain.unspent(refs)) return this.status = "stale";
      this.attempted = true;
      await this.transaction.submit();
      return this.status = "pending";
    } catch {
      // An uncertain delivery is never success; a retry always looks up its hash first.
      return this.status = "provider-failed";
    }
  }
}
