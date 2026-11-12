import { z } from "zod";
import { computeErc20Overlap } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/erc20-holder-overlap";

const addressField = v =>
  z.string().regex(/^0x[a-fA-F0-9]{40}$/, `${v} must be a valid EVM address (0x + 40 hex)`);

const inputsZod = z.object({
  tokenA: addressField("tokenA"),
  tokenB: addressField("tokenB"),
  minBalanceA: z.string().default("0").describe("Minimum token balance for tokenA holders (in wei/atomic units)"),
  minBalanceB: z.string().default("0").describe("Minimum token balance for tokenB holders (in wei/atomic units)"),
  maxPages: z.preprocess(
    v => (v == null || v === "" ? 5 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(20).default(5),
  ),
}).strip().refine(
  d => d.tokenA.toLowerCase() !== d.tokenB.toLowerCase(),
  { message: "tokenA and tokenB must be different addresses", path: ["tokenB"] },
);

export const tool = {
  slug: "erc20-holder-overlap",
  version: "1.0.0",
  displayName: "ERC-20 Holder Overlap",
  description:
    "Computes holder overlap between two ERC-20 tokens on Base. Returns the number of wallets holding both tokens (above optional minimum balances), overlap percentage, Jaccard similarity index, and top-25 shared wallets by combined holdings. Useful for community analysis, airdrop targeting, and token ecosystem research.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["erc20", "token", "holders", "overlap", "analysis", "airdrop", "base"],

  inputs: {
    type: "object",
    properties: {
      tokenA: {
        type: "string",
        description: "First ERC-20 token contract address on Base. E.g. '0x4200000000000000000000000000000000000006' for WETH.",
        example: "0x4200000000000000000000000000000000000006",
      },
      tokenB: {
        type: "string",
        description: "Second ERC-20 token contract address to compare against. Must differ from tokenA.",
        example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
      minBalanceA: {
        type: "string",
        description: "Minimum token balance for tokenA holders in atomic units (wei). Default '0' includes all holders. E.g. '1000000' for 1 USDC (6 decimals).",
        default: "0",
      },
      minBalanceB: {
        type: "string",
        description: "Minimum token balance for tokenB holders in atomic units (wei). Default '0' includes all holders.",
        default: "0",
      },
      maxPages: {
        type: "integer",
        description: "Max Blockscout pages to walk per token (default 5, max 20). Higher = more holders scanned but slower.",
        default: 5,
      },
    },
    required: ["tokenA", "tokenB"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      tokenA:            { type: "string",           description: "First token address (echoed, lowercased)" },
      tokenB:            { type: "string",           description: "Second token address (echoed, lowercased)" },
      holdersA:          { type: "integer",          description: "Distinct holders of tokenA above minBalanceA (within scanned pages)" },
      holdersB:          { type: "integer",          description: "Distinct holders of tokenB above minBalanceB (within scanned pages)" },
      minBalanceA:       { type: "string",           description: "Minimum balance filter applied for tokenA (atomic units)" },
      minBalanceB:       { type: "string",           description: "Minimum balance filter applied for tokenB (atomic units)" },
      overlapCount:      { type: "integer",          description: "Wallets holding both tokens above their respective minimums" },
      overlapPct:        { type: "number",           description: "overlapCount / min(holdersA, holdersB) * 100" },
      jaccardIndex:      { type: "number",           description: "|A ∩ B| / |A ∪ B|, range 0-1" },
      topOverlapWallets: {
        type: "array",
        description: "Up to 25 shared wallets, sorted by combined balance desc",
        items: {
          type: "object",
          properties: {
            address:  { type: "string" },
            balanceA: { type: "string" },
            balanceB: { type: "string" },
          },
          required: ["address", "balanceA", "balanceB"],
        },
      },
      pagesScannedA: { type: "integer", description: "Pages walked for tokenA" },
      pagesScannedB: { type: "integer", description: "Pages walked for tokenB" },
      note:          { type: ["string", "null"], description: "Warning when maxPages limit was hit" },
      fetchedAt:     { type: "string", format: "date-time" },
    },
    required: [
      "tokenA", "tokenB", "holdersA", "holdersB",
      "overlapCount", "overlapPct", "jaccardIndex",
      "topOverlapWallets", "pagesScannedA", "pagesScannedB", "fetchedAt",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-20 holder overlap analysis on Base via Blockscout.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields:  ["tokenA", "tokenB", "minBalanceA", "minBalanceB", "maxPages"],
    ttlMs:      600_000,
    cdnMaxAge:  600,
    cdnSMaxAge: 600,
    swrSec:     1800,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 131 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return computeErc20Overlap(input);
}

