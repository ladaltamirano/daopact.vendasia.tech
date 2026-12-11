import type { UTxO } from "@meshsdk/core";
import { core, serializeData } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";
import { decodeReceiptManifest, encodeReceiptManifest, publicReceiptLink, readPublicReceipt } from "./public-receipt.js";
import type { ReceiptNetwork, ReceiptProvider } from "./public-receipt.js";
import { deriveTreasury, treasuryState } from "./treasury-protocol.js";
import type { TreasuryReceiptRequest } from "./treasury-receipt.js";
import { fixture, simulate } from "./treasury.js";

const at = (hex: string) => hex.repeat(64);
const testAddress = (hash: string) => core.EnterpriseAddress.fromCredentials(0, {
  type: 0, hash: core.Hash28ByteBase16(hash),
}).toAddress().toBech32();
const openingHash = at("a");
const accreditationHash = at("b");
const closingHash = at("c");
const seedHash = at("d");
const feeHash = at("e");
const blockHash = at("f");
const systemStart = 1_797_000_000;
const network: ReceiptNetwork = { id: "local", magic: 42, systemStart };

function model(count = 3): TreasuryReceiptRequest {
  const draft = fixture(count);
  draft.validFrom = new Date((systemStart + 100) * 1000).toISOString();
  draft.validUntil = new Date((systemStart + 200) * 1000).toISOString();
  draft.founders = draft.founders.map((f) => ({
    ...f,
    address: testAddress(f.keyHash),
  }));
  return {
    draft,
    mapping: {
      network: "preprod",
      slotTimeZero: BigInt(systemStart) * 1000n,
      source: "private operator source reference",
      capacity: { network: "preprod", maxFounders: 3, evidenceReference: "private operator evidence reference" },
    },
    seed: { txHash: seedHash, outputIndex: 0 },
    openingHash,
    closingHash,
    evidence: "9".repeat(64),
  };
}

function testChain(count = 3) {
  const request = model(count);
  const { draft, mapping, seed, evidence } = request;
  const pact = deriveTreasury(draft, seed, mapping);
  const feeAddress = testAddress("8".repeat(56));
  const lovelace = (quantity: string) => ({ unit: "lovelace", quantity });
  const state = (txHash: string, phase: "open" | "accredited" | "closed", amount: string): UTxO => ({
    input: { txHash, outputIndex: 0 },
    output: {
      address: pact.address,
      amount: [lovelace(amount), { unit: pact.unit, quantity: "1" }],
      plutusData: serializeData(treasuryState(draft, mapping, phase, phase === "open" ? "" : evidence), "Mesh"),
    },
  });
  const utxo = (txHash: string, outputIndex: number, address: string, amount: string): UTxO => ({
    input: { txHash, outputIndex },
    output: { address, amount: [lovelace(amount)] },
  });
  const rows = simulate(draft).payouts;
  const fee = "500000";
  const change = "4500000";
  const outputs = new Map([
    [seedHash, [utxo(seedHash, 0, feeAddress, "1002000000")]],
    [feeHash, [utxo(feeHash, 0, feeAddress, "5000000")]],
    [openingHash, [state(openingHash, "open", draft.treasury)]],
    [accreditationHash, [state(accreditationHash, "accredited", draft.treasury)]],
    [closingHash, [
      state(closingHash, "closed", draft.reserve),
      ...rows.map((row, i) => utxo(closingHash, i + 1, row.address, row.amount)),
      utxo(closingHash, rows.length + 1, feeAddress, change),
    ]],
  ]);
  const blockTransactions = [openingHash, accreditationHash, closingHash];
  const inputsFor = (txid: string) =>
    ({ [openingHash]: [seedHash], [accreditationHash]: [openingHash], [closingHash]: [accreditationHash, feeHash] }[txid] ?? [])
      .map(tx_hash => ({ tx_hash, output_index: 0 }));
  const raw = new Map(blockTransactions.map(txid => [
    txid, { tx_hash: txid, block_height: 1, fees: fee, invalid: false },
  ]));
  const read = {
    get: vi.fn(async (path: string): Promise<unknown> => {
      if (path === "blocks/1") return { hash: blockHash };
      if (path === `blocks/${blockHash}/txs`) return blockTransactions;
      const found = /^txs\/([0-9a-f]{64})(\/utxos)?$/.exec(path);
      if (!found) throw new Error("Unexpected indexer endpoint.");
      return found[2] ? { inputs: inputsFor(found[1]) } : raw.get(found[1]);
    }),
    fetchTxInfo: vi.fn(async (txid: string) => ({ hash: txid, validContract: true })),
    fetchUTxOs: vi.fn(async (txid: string, index?: number) => (outputs.get(txid) ?? []).filter(u =>
      index === undefined || u.input.outputIndex === index)),
  };
  return {
    read, request, raw, outputs, blockTransactions,
    provider: read as unknown as ReceiptProvider,
    token: encodeReceiptManifest(request, network),
  };
}

describe("wallet-free public receipt", () => {
  it("transports only public manifest fields in a self-contained link", () => {
    const request = model();
    Object.assign(request.draft.founders[0], { alias: "private local alias" });
    const token = encodeReceiptManifest(request, network);
    expect(Buffer.from(token, "base64url").toString()).not.toContain("private");
    const url = new URL(publicReceiptLink(closingHash, token), "http://127.0.0.1");
    expect(url.searchParams.get("receipt")).toBe(closingHash);
    expect(url.search).not.toContain(token);
    const rebuilt = decodeReceiptManifest(new URLSearchParams(url.hash.slice(1)).get("manifest"), closingHash);
    expect(rebuilt.request.mapping.slotTimeZero).toBe(request.mapping.slotTimeZero);
    expect(rebuilt.network).toEqual(network);
    expect(rebuilt.request.seed).toEqual(request.seed);
  });

  it.each([1, 2, 3])("reconciles exact synthetic chain history for %i founders without a wallet", async count => {
    const data = testChain(count);
    const receipt = await readPublicReceipt(data.provider, closingHash, data.token, async () => network);
    const result = simulate(data.request.draft);
    expect(receipt).toMatchObject({
      status: "confirmed", network,
      openingHash, accreditationHash, closingHash, block: blockHash,
      initialFunds: data.request.draft.treasury,
      reserve: data.request.draft.reserve, reserveLocked: true,
      fee: "500000", totalPaid: result.distributable,
      payouts: result.payouts,
    });
    expect(receipt.externalInputs).toHaveLength(1);
    expect(receipt.externalInputs[0].output.amount).toEqual([{ unit: "lovelace", quantity: "5000000" }]);
    expect(receipt.feeChange).toHaveLength(1);
    expect(receipt.feeChange[0].output.amount).toEqual([{ unit: "lovelace", quantity: "4500000" }]);
  });

  it("rejects a different hash or network before reading transaction history", async () => {
    const data = testChain();
    const otherGenesis = vi.fn(async () => ({ ...network, systemStart: systemStart + 1 }));
    await expect(readPublicReceipt(data.provider, at("0"), data.token, otherGenesis)).rejects.toThrow("does not match this closing");
    expect(otherGenesis).not.toHaveBeenCalled();
    await expect(readPublicReceipt(data.provider, closingHash, data.token, otherGenesis)).rejects.toThrow("does not match the configured indexer");
    expect(data.read.get).not.toHaveBeenCalled();
  });

  it("does not accept malformed, noncanonical or oversized tokens", () => {
    const request = model();
    const token = encodeReceiptManifest(request, network);
    const obj = JSON.parse(Buffer.from(token, "base64url").toString());
    const malformed = Buffer.from(JSON.stringify({ ...obj, added: "ignore me" })).toString("base64url");
    expect(() => decodeReceiptManifest(malformed, closingHash)).toThrow("not canonical");
    expect(() => decodeReceiptManifest("x".repeat(48_001), closingHash)).toThrow("complete receipt link");
    expect(() => decodeReceiptManifest(token + "=", closingHash)).toThrow("complete receipt link");
    expect(() => encodeReceiptManifest(request, { id: "preprod", magic: 2 })).toThrow("verified");
    expect(() => encodeReceiptManifest(request, { ...network, systemStart: systemStart + 1 })).toThrow("slot origin");
  });

  it("rejects missing block membership, failed scripts and the wrong returned hash", async () => {
    const missing = testChain();
    missing.blockTransactions.pop();
    await expect(readPublicReceipt(missing.provider, closingHash, missing.token, async () => network)).rejects.toThrow("absent from");
    const failed = testChain();
    failed.raw.get(accreditationHash)!.invalid = true;
    await expect(readPublicReceipt(failed.provider, closingHash, failed.token, async () => network)).rejects.toThrow("did not confirm successful");
    const wrong = testChain();
    wrong.raw.get(closingHash)!.tx_hash = at("0");
    await expect(readPublicReceipt(wrong.provider, closingHash, wrong.token, async () => network)).rejects.toThrow("different transaction hash");
  });

  it("rejects a changed script claim, evidence commitment, or ancestor", async () => {
    const data = testChain();
    const mismatched = model();
    mismatched.mapping.capacity!.maxFounders = 4;
    const wrongScript = encodeReceiptManifest(mismatched, network);
    await expect(readPublicReceipt(data.provider, closingHash, wrongScript, async () => network)).rejects.toThrow("one-shot treasury identity");
    mismatched.mapping.capacity!.maxFounders = 3;
    mismatched.evidence = at("6");
    const wrongEvidence = encodeReceiptManifest(mismatched, network);
    await expect(readPublicReceipt(data.provider, closingHash, wrongEvidence, async () => network)).rejects.toThrow("state identity and terms");
    const get = data.read.get.getMockImplementation()!;
    data.read.get.mockImplementation(path => path === `txs/${accreditationHash}/utxos`
      ? Promise.resolve({ inputs: [{ tx_hash: seedHash, output_index: 0 }] }) : get(path));
    await expect(readPublicReceipt(data.provider, closingHash, data.token, async () => network)).rejects.toThrow("does not descend");
  });

  it("rejects incorrect founder outputs and fee-payer change", async () => {
    const payouts = testChain();
    payouts.outputs.get(closingHash)![1].output.amount[0].quantity = "374999999";
    await expect(readPublicReceipt(payouts.provider, closingHash, payouts.token, async () => network)).rejects.toThrow("payout does not match");
    const fees = testChain();
    fees.outputs.get(closingHash)!.at(-1)!.output.amount[0].quantity = "4499999";
    await expect(readPublicReceipt(fees.provider, closingHash, fees.token, async () => network)).rejects.toThrow("does not reconcile");
  });
});

