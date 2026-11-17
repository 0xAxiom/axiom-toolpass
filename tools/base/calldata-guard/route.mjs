/**
 * calldata-guard — route adapter.
 *
 * Static analysis, so it is safe to run on payloads from untrusted sources —
 * unlike a simulator, nothing here executes. Priced at $0.03, near the
 * $0.01 clearing price of the pre-payment verification category, which is
 * currently the fastest-growing genuine demand in the Bazaar.
 */
import { z } from "zod";
import { guardCalldata } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/calldata-guard";

const inputsZod = z.object({
  to: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "to must be a 0x address"),
  data: z.string().min(10, "data must contain at least a 4-byte selector"),
}).strict();

export const tool = {
  slug: "calldata-guard",
  version: "1.0.0",
  displayName: "Calldata Guard",
  description:
    "Explains what a Base transaction payload will do before it is signed, and flags the patterns that drain wallets. Names the function from the contract's published ABI or the token standards, then scores the specific risks: an unlimited approve, setApprovalForAll over a whole collection, transferOwnership, a proxy upgrade, an EIP-2612 permit that never appears as an on-chain approval, or a target with no code at all. Static analysis only, nothing is executed, so it is safe to run on calldata handed over by a third party. $0.03 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["guard", "calldata", "approval", "signing", "safety"],

  inputs: {
    type: "object",
    properties: {
      to:   { type: "string", description: "Contract the calldata targets.", example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      data: { type: "string", description: "Transaction calldata as 0x hex.", example: "0x095ea7b3000000000000000000000000000000000000000000000000000000000000deadffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" },
    },
    required: ["to", "data"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      chain: { type: "string" }, fetchedAt: { type: "string", format: "date-time" },
      to: { type: "string" }, selector: { type: "string" },
      verdict: { type: "string", enum: ["DANGEROUS", "CAUTION", "UNVERIFIED", "ROUTINE"] },
      decodedCall: { type: ["object", "null"] },
      targetIsContract: { type: "boolean" },
      flags: { type: "array", items: { type: "object" } },
      flagCount: { type: "integer" },
      evidence: { type: "object" },
    },
    required: ["chain", "fetchedAt", "to", "selector", "verdict", "flags", "flagCount", "evidence"],
  },

  pricing: {
    x402: { usdc: "0.03", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
            network: "eip155:8453", description: "Pre-signing calldata risk analysis" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["to", "data"], ttlMs: 60_000, cdnMaxAge: 60, cdnSMaxAge: 60, swrSec: 120 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 141 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await guardCalldata(input);
}
