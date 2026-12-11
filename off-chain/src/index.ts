// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { GiftCardContract, getGiftCardValidators } from "daopact-off-chain";
//
// Node-only helpers (reading the blueprint from disk, building a wallet from
// environment variables) live behind the "daopact-off-chain/node"
// subpath so they never reach a browser bundle.
export * from "./contract.js";
export * from "./treasury.js";
export * from "./treasury-protocol.js";
export { assertFounderCapacity, capacityPolicy } from "./capacity.js";
export type { CapacityPolicy } from "./capacity.js";

export * from "./treasury-transactions.js";
export * from "./treasury-receipt.js";
