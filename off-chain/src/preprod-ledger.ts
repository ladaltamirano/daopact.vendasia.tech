import { castProtocol } from "@meshsdk/core";
import type { Protocol } from "@meshsdk/core";
import { createPreprodReader } from "./preprod.js";
import type { PreprodConfig } from "./preprod.js";

// Mesh 2.0.1 uses Shelley slot 86400 at 1655769600000 ms with 1 s slots.
export const preprodSlotTimeZero = 1655769600000 - 86400 * 1000;

const validHash = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export function preprodLedgerParameters(data: any): {params: Protocol; costModels: number[][]} {
  const numeric = {
    epoch: data?.epoch, minFeeA: data?.min_fee_a, minFeeB: data?.min_fee_b,
    maxBlockSize: data?.max_block_size, maxTxSize: data?.max_tx_size,
    maxBlockHeaderSize: data?.max_block_header_size, keyDeposit: data?.key_deposit,
    poolDeposit: data?.pool_deposit, decentralisation: data?.decentralisation_param ?? 0,
    priceMem: data?.price_mem, priceStep: data?.price_step, maxValSize: data?.max_val_size,
    collateralPercent: data?.collateral_percent, maxCollateralInputs: data?.max_collateral_inputs,
    coinsPerUtxoSize: data?.coins_per_utxo_size ?? data?.coins_per_utxo_word,
    minFeeRefScriptCostPerByte: data?.min_fee_ref_script_cost_per_byte ?? 0,
  };
  const strings = {
    minPoolCost: data?.min_pool_cost, maxTxExMem: data?.max_tx_ex_mem,
    maxTxExSteps: data?.max_tx_ex_steps, maxBlockExMem: data?.max_block_ex_mem,
    maxBlockExSteps: data?.max_block_ex_steps,
  };
  for (const value of Object.values(numeric)) {
    if ((typeof value !== "number" && (typeof value !== "string" || !value.trim())) ||
        !Number.isFinite(Number(value)) || Number(value) < 0)
      throw new Error("Preprod protocol parameters are incomplete.");
  }
  if ([numeric.maxTxSize, numeric.maxValSize, numeric.coinsPerUtxoSize,
    numeric.collateralPercent, numeric.maxCollateralInputs, numeric.minFeeA, numeric.minFeeB]
    .some(v => !Number.isSafeInteger(Number(v)) || Number(v) <= 0))
    throw new Error("Preprod transaction limits are invalid.");
  if (Object.values(strings).some(v => !/^\d+$/.test(String(v))) ||
      Number(strings.maxTxExMem) <= 0 || Number(strings.maxTxExSteps) <= 0)
    throw new Error("Preprod execution limits are incomplete.");
  const costModels = ["PlutusV1","PlutusV2","PlutusV3"].map(version => data?.cost_models_raw?.[version]);
  if (costModels.some(model => !Array.isArray(model) || !model.length ||
      model.some(value => !Number.isSafeInteger(value))))
    throw new Error("Preprod provider did not return all Plutus cost models.");
  return {params:castProtocol({...numeric,...strings}),costModels};
}

/** Trusted Preprod clock and same-epoch parameters. No wallet or submission required. */
export async function readPreprodLedger(config: PreprodConfig, request: typeof fetch = fetch) {
  const reader = createPreprodReader(config,request);
  const network = await reader.verifyNetwork();
  const tip = await reader.get("blocks/latest");
  const slotTimeZero = preprodSlotTimeZero;
  if (!validHash(tip?.hash) || !Number.isSafeInteger(tip?.slot) ||
      !Number.isSafeInteger(tip?.time) || !Number.isSafeInteger(tip?.epoch) ||
      tip.time * 1000 !== slotTimeZero + tip.slot * 1000)
    throw new Error("Preprod tip does not match the expected Shelley slot clock.");
  const parameters = preprodLedgerParameters(await reader.get("epochs/latest/parameters"));
  if (parameters.params.epoch !== tip.epoch)
    throw new Error("Preprod tip and protocol parameters are from different epochs. Retry.");
  return {network,tip:{time:tip.time,slot:tip.slot,epoch:tip.epoch,hash:tip.hash},slotTimeZero,...parameters};
}
