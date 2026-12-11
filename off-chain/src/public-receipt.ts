import type { IFetcher, UTxO } from "@meshsdk/core";
import { assertFounderCapacity } from "./capacity.js";
import { canonicalDraft, importDraft } from "./treasury.js";
import type { Draft } from "./treasury.js";
import { readTreasuryReceipt } from "./treasury-receipt.js";
import type { TreasuryReceiptRequest } from "./treasury-receipt.js";

/** Chain identity comes from the server's provider, never from a CIP-30 network ID. */
export interface ReceiptNetwork {
  id: "local" | "preprod";
  magic: number;
  systemStart?: number;
  genesisHash?: string;
}

export type ReceiptProvider = IFetcher & {
  get(path: string): Promise<unknown>;
};

type JsonObject = Record<string, unknown>;

const hex64 = /^[0-9a-f]{64}$/;
const unsignedDecimal = /^(0|[1-9][0-9]*)$/;
const maxTokenLength = 48_000;

function record(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid public receipt manifest.");
  }
  return value as JsonObject;
}

function hash(value: unknown, label: string): string {
  if (typeof value !== "string" || !hex64.test(value)) {
    throw new Error(`Supply a 32-byte ${label} as lowercase hexadecimal.`);
  }
  return value;
}

function normalizeNetwork(value: unknown): ReceiptNetwork {
  const { id, magic, systemStart, genesisHash } = record(value);
  if (
    (id !== "local" && id !== "preprod") ||
    typeof magic !== "number" || !Number.isInteger(magic) ||
    magic < 0 || magic > 0xffffffff ||
    (id === "preprod" && magic !== 1)
  ) {
    throw new Error("The receipt requires a verified local or Preprod network identity.");
  }
  const network: ReceiptNetwork = { id, magic };
  if (systemStart !== undefined) {
    if (!Number.isSafeInteger(systemStart) || Number(systemStart) <= 0 ||
        !Number.isSafeInteger(Number(systemStart) * 1000)) {
      throw new Error("Invalid receipt network system start.");
    }
    network.systemStart = Number(systemStart);
  }
  if (genesisHash !== undefined) network.genesisHash = hash(genesisHash, "genesis block hash");
  return network;
}

function slotOrigin(value: unknown): bigint {
  if (
    typeof value !== "string" || !unsignedDecimal.test(value) ||
    value.length > 16 || BigInt(value) > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new Error("Invalid receipt slot origin.");
  }
  return BigInt(value);
}

function outIndex(value: unknown): number {
  if (
    typeof value !== "number" || !Number.isSafeInteger(value) ||
    value < 0 || value > 0xffff
  ) {
    throw new Error("Invalid receipt seed output index.");
  }
  return value;
}

/**
 * Encode only the parameters needed to reproduce the state token and its history.
 * Source URLs, capacity evidence references, UI aliases and wallet material are
 * deliberately not part of the public transport. The historical script parameter
 * is not a statement about supported capacity.
 */
export function encodeReceiptManifest(
  request: TreasuryReceiptRequest, observedNetwork: ReceiptNetwork,
): string {
  const network = normalizeNetwork(observedNetwork);
  if (request.mapping.network !== "preprod") {
    throw new Error("Unsupported treasury slot format.");
  }
  const slotTimeZero = slotOrigin(String(request.mapping.slotTimeZero));
  if (network.id === "local" && network.systemStart !== undefined &&
      slotTimeZero !== BigInt(network.systemStart) * 1000n) {
    throw new Error("The manifest slot origin does not match the local chain's genesis.");
  }
  const draft = JSON.parse(canonicalDraft(request.draft)) as Draft;
  const cap = assertFounderCapacity(request.mapping.capacity, draft.founders.length);
  const token = Buffer.from(JSON.stringify({
    version: 1,
    network,
    closingHash: hash(request.closingHash, "closing transaction hash"),
    openingHash: hash(request.openingHash, "opening transaction hash"),
    seed: {
      txHash: hash(request.seed.txHash, "seed transaction hash"),
      outputIndex: outIndex(request.seed.outputIndex),
    },
    slotTimeZero: slotTimeZero.toString(),
    scriptFounderParameter: cap.maxFounders,
    evidence: hash(request.evidence, "evidence commitment"),
    draft,
  }), "utf8").toString("base64url");
  if (token.length > maxTokenLength) {
    throw new Error("This manifest exceeds the receipt link transport size.");
  }
  return token;
}

/** Reject malleable encodings and any fields the public schema does not carry. */
export function decodeReceiptManifest(
  token: unknown, closingHash: unknown,
): { request: TreasuryReceiptRequest; network: ReceiptNetwork } {
  const expected = hash(closingHash, "closing transaction hash");
  if (
    typeof token !== "string" || !token || token.length > maxTokenLength ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    throw new Error("Open a complete receipt link with its public pact manifest.");
  }
  let value: JsonObject;
  try {
    value = record(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
  } catch {
    throw new Error("Invalid public receipt manifest.");
  }
  if (value.version !== 1) throw new Error("Unsupported receipt manifest version.");
  if (value.closingHash !== expected) {
    throw new Error("The public manifest does not match this closing transaction hash.");
  }
  const network = normalizeNetwork(value.network);
  const seed = record(value.seed);
  const request: TreasuryReceiptRequest = {
    closingHash: expected,
    openingHash: hash(value.openingHash, "opening transaction hash"),
    seed: {
      txHash: hash(seed.txHash, "seed transaction hash"),
      outputIndex: outIndex(seed.outputIndex),
    },
    mapping: {
      network: "preprod", // Script serialization schema, not observed chain identity.
      source: "Historical receipt slot origin",
      slotTimeZero: slotOrigin(value.slotTimeZero),
      capacity: {
        network: "preprod",
        maxFounders: value.scriptFounderParameter as number,
        evidenceReference: "Historical script parameter only; not a capacity claim",
      },
    },
    evidence: hash(value.evidence, "evidence commitment"),
    draft: importDraft(JSON.stringify(value.draft)),
  };
  if (encodeReceiptManifest(request, network) !== token) {
    throw new Error("The public receipt manifest is not canonical.");
  }
  return { request, network };
}

export function publicReceiptLink(closingHash: string, token: string): string {
  decodeReceiptManifest(token, closingHash);
  // The manifest stays in the URL fragment until the reader explicitly requests verification.
  return `/?receipt=${closingHash}#manifest=${token}`;
}

function publicUtxo(u: UTxO) {
  return {
    input: { txHash: u.input.txHash, outputIndex: u.input.outputIndex },
    output: {
      address: u.output.address,
      amount: u.output.amount.map(({ unit, quantity }) => ({ unit, quantity })),
    },
  };
}

function checkedProvider(provider: ReceiptProvider): ReceiptProvider {
  return new Proxy(provider, {
    get(target, property) {
      if (property === "get") return async (path: string) => {
        let result: unknown;
        try { result = await target.get(path); }
        catch { throw new Error("The configured indexer could not read the transaction history."); }
        const transaction = /^txs\/([0-9a-f]{64})$/.exec(path);
        if (transaction) {
          const raw = record(result);
          const claimedHash = raw.hash ?? raw.tx_hash;
          if (claimedHash !== undefined && claimedHash !== transaction[1]) {
            throw new Error("The indexer returned a different transaction hash.");
          }
          if (
            raw.invalid === true || raw.valid_contract === false ||
            (raw.invalid !== false && raw.valid_contract !== true)
          ) {
            throw new Error("The indexer did not confirm successful script execution.");
          }
        }
        return result;
      };
      if (property === "fetchUTxOs" || property === "fetchTxInfo") {
        return async (...args: unknown[]) => {
          try { return await Reflect.apply(target[property], target, args); }
          catch { throw new Error("The configured indexer could not resolve transaction history."); }
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Wallet-free. The manifest is a claim; all displayed receipt amounts are reconciled with the configured chain. */
export async function readPublicReceipt(
  provider: ReceiptProvider, closingHash: unknown, token: unknown,
  verifyNetwork: () => Promise<ReceiptNetwork>,
) {
  const { request, network: claimedNetwork } = decodeReceiptManifest(token, closingHash);
  let confirmedNetwork: ReceiptNetwork | undefined;
  const receipt = await readTreasuryReceipt(checkedProvider(provider), request, async () => {
    let actual: ReceiptNetwork;
    try { actual = normalizeNetwork(await verifyNetwork()); }
    catch { throw new Error("The configured provider's network could not be verified."); }
    if (
      actual.id !== claimedNetwork.id || actual.magic !== claimedNetwork.magic ||
      actual.systemStart !== claimedNetwork.systemStart ||
      actual.genesisHash !== claimedNetwork.genesisHash
    ) {
      throw new Error("The receipt network does not match the configured indexer.");
    }
    confirmedNetwork = actual;
  });
  return {
    ...receipt,
    network: confirmedNetwork!,
    externalInputs: receipt.externalInputs.map(publicUtxo),
    feeChange: receipt.feeChange.map(publicUtxo),
  };
}

