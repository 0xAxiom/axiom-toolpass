/**
 * tx-simulate — route adapter.
 *
 * The differentiator is measured, not asserted. GoPlus ships a free keyless
 * transaction simulator; on a modern custom-error revert it returns
 * `revert_reason: "execution reverted"` and nothing more. On the same call
 * this returns `ERC721InsufficientApproval(operator=0x..., tokenId=1)`,
 * because it resolves the 4-byte selector against the contract's published
 * ABI and the token standards. That difference is the product.
 */
import { z } from "zod";
import { simulateTransaction } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/tx-simulate";

const inputsZod = z.object({
  from:  z.string().regex(/^0x[a-fA-F0-9]{40}$/, "from must be a 0x address"),
  to:    z.string().regex(/^0x[a-fA-F0-9]{40}$/, "to must be a 0x address"),
  data:  z.string().optional(),
  value: z.string().optional(),
  gas:   z.string().optional(),
}).strict();

export const tool = {
  slug: "tx-simulate",
  version: "1.0.0",
  displayName: "Transaction Simulate",
  description:
    "Simulates a Base transaction before it is signed and explains the failure when it fails. Modern contracts revert with a bare 4-byte custom-error selector carrying no message, so a plain eth_call and the free simulators report only 'execution reverted'; this resolves the selector against the contract's published ABI and the ERC-20/721 standards and returns the error name with decoded arguments, alongside the gas estimate, native-balance sufficiency, whether the target has code, and the decoded function being called. $0.03 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["simulation", "revert", "preflight", "gas", "base"],

  inputs: {
    type: "object",
    properties: {
      from:  { type: "string", description: "Sender address.", example: "0xfC699e5e2AD955Eeb1582a84A99fEEa5f349155e" },
      to:    { type: "string", description: "Target address.", example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      data:  { type: "string", description: "Calldata as 0x hex.", example: "0xa9059cbb000000000000000000000000000000000000000000000000000000000000dead00000000000000000000000000000000000000000000000000000000000003e8" },
      value: { type: "string", description: "Native value in wei." },
      gas:   { type: "string", description: "Optional gas limit." },
    },
    required: ["from", "to"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      chain:       { type: "string" },
      fetchedAt:   { type: "string", format: "date-time" },
      request:     { type: "object" },
      willSucceed: { type: "boolean" },
      revert:      { type: ["object", "null"] },
      returnData:  { type: ["string", "null"] },
      gas:         { type: "object" },
      target:      { type: "object" },
      sender:      { type: "object" },
      decodedCall: { type: ["object", "null"] },
      warnings:    { type: "array", items: { type: "string" } },
      evidence:    { type: "object" },
    },
    required: ["chain", "fetchedAt", "willSucceed", "gas", "target", "warnings", "evidence"],
  },

  pricing: {
    x402: { usdc: "0.03", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
            network: "eip155:8453", description: "Pre-sign transaction simulation with decoded revert" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["from", "to", "data", "value"], ttlMs: 10_000, cdnMaxAge: 10, cdnSMaxAge: 10, swrSec: 30 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 140 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await simulateTransaction(input);
}
