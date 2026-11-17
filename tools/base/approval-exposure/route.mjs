/**
 * approval-exposure — route adapter.
 *
 * Takes the spender list from the caller on purpose. Discovering every
 * historical approval needs an indexer we do not have, and a tool that
 * silently returned a PARTIAL approval list would be worse than none: an
 * agent would read "no approvals" as safe. The response states its coverage.
 */
import { z } from "zod";
import { getApprovalExposure } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/approval-exposure";

const inputsZod = z.object({
  owner: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "owner must be a 0x address"),
  token: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "token must be a 0x address"),
  spenders: z.string().min(1, "at least one spender address is required"),
}).strict();

export const tool = {
  slug: "approval-exposure",
  version: "1.0.0",
  displayName: "Approval Exposure",
  description:
    "How much of a wallet's token balance a given set of spenders can take right now, read live from Base. Returns each spender's allowance, whether it is effectively unlimited, whether an operator holds collection-wide approval, and the exposure capped by the actual balance — because an unlimited allowance over an empty wallet is a future risk, not a present one, and conflating the two cries wolf. Checks only the spenders you pass, and says so in the response rather than implying an exhaustive audit. $0.05 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["approval", "allowance", "exposure", "wallet", "safety"],

  inputs: {
    type: "object",
    properties: {
      owner:    { type: "string", description: "Wallet whose approvals to check.", example: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045" },
      token:    { type: "string", description: "ERC-20 token address.", example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      spenders: { type: "string", description: "Comma-separated spender addresses, up to 10.", example: "0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43" },
    },
    required: ["owner", "token", "spenders"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      owner: { type: "string" }, token: { type: "string" }, chain: { type: "string" },
      fetchedAt: { type: "string", format: "date-time" },
      symbol: { type: ["string", "null"] }, decimals: { type: ["integer", "null"] },
      balanceRaw: { type: ["string", "null"] }, balance: { type: ["string", "null"] },
      spendersChecked: { type: "integer" },
      approvals: { type: "array", items: { type: "object" } },
      worstSeverity: { type: "string" },
      coverage: { type: "string" },
      evidence: { type: "object" },
    },
    required: ["owner", "token", "chain", "fetchedAt", "spendersChecked", "approvals", "worstSeverity", "coverage", "evidence"],
  },

  pricing: {
    x402: { usdc: "0.05", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
            network: "eip155:8453", description: "Live token approval exposure for named spenders" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["owner", "token", "spenders"], ttlMs: 15_000, cdnMaxAge: 15, cdnSMaxAge: 15, swrSec: 60 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 142 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await getApprovalExposure(input);
}
