/**
 * token-supply — route adapter.
 *
 * Pure eth_call against the token contract. Priced at $0.002, the measured
 * median for this topic in the CDP Bazaar, where only 5 hosts serve ~538
 * unique payers — the least contested primitive in the index.
 */
import { z } from "zod";
import { getTokenSupply } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/token-supply";

const inputsZod = z.object({
  token: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "token must be a 0x address"),
}).strict();

export const tool = {
  slug: "token-supply",
  version: "1.0.0",
  displayName: "Token Supply",
  description:
    "ERC-20 identity and supply read straight from the contract on Base: name, symbol, decimals, raw totalSupply and the decimal-scaled supply. Answered with eth_call only, so it is current the moment a block lands and has no indexer to fall behind. $0.002 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["erc20", "supply", "token", "base", "rpc"],

  inputs: {
    type: "object",
    properties: {
      token: { type: "string", description: "ERC-20 contract address on Base (e.g. '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')." },
    },
    required: ["token"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token:          { type: "string" },
      chain:          { type: "string" },
      fetchedAt:      { type: "string", format: "date-time" },
      name:           { type: ["string", "null"] },
      symbol:         { type: ["string", "null"] },
      decimals:       { type: ["integer", "null"] },
      totalSupplyRaw: { type: "string" },
      totalSupply:    { type: ["string", "null"] },
      evidence:       { type: "object" },
    },
    required: ["token", "chain", "fetchedAt", "totalSupplyRaw", "evidence"],
  },

  pricing: {
    x402: {
      usdc: "0.002",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-20 supply read from the contract",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["token"], ttlMs: 30_000, cdnMaxAge: 30, cdnSMaxAge: 30, swrSec: 60 },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 135 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await getTokenSupply(input.token);
}
