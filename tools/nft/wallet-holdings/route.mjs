/**
 * wallet-holdings — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/wallet-holdings.mjs (4-line shim).
 *
 * Behaviour:
 *   - Paginates OpenSea v2 wallet NFTs (default 5 pages × 200 = 1000 cap).
 *   - Groups by collection, prices each at current floor, returns sorted rows.
 *   - x402-paid: $0.05 USDC per call (multi-fetch). 5-minute cache.
 */

import { z } from "zod";
import { fetchWalletHoldings } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/wallet-holdings";

const inputsZod = z.object({
  address: z.preprocess(
    v => (typeof v === "string" ? v.trim() : v),
    z.string().regex(/^0x[0-9a-fA-F]{40}$/, "address must be 0x + 40 hex"),
  ),
  chain: z.enum(["ethereum", "base", "polygon", "arbitrum", "optimism"]).default("ethereum"),
  limit: z.preprocess(
    v => (v == null || v === "" ? null : typeof v === "string" ? parseInt(v, 10) : v),
    z.union([z.number().int().min(1).max(500), z.null()]),
  ).default(null),
  maxPages: z.preprocess(
    v => (v == null || v === "" ? 5 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(20),
  ).default(5),
}).strip();

export const tool = {
  slug: "wallet-holdings",
  name: "Wallet Holdings",
  description:
    "NFT portfolio snapshot for a wallet address. Fetches all NFTs held (paginated), groups by collection, prices each at current floor, and totals estimated value. Useful for portfolio appraisals and position sizing.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "portfolio", "wallet", "holdings", "appraisal"],

  inputs: {
    type: "object",
    properties: {
      address:  { type: "string", description: "0x + 40 hex wallet address." },
      chain:    { type: "string", enum: ["ethereum", "base", "polygon", "arbitrum", "optimism"], default: "ethereum" },
      limit:    { type: ["integer", "null"], description: "Truncate to top-N collections by est. value (1-500). null = no truncation.", default: null },
      maxPages: { type: "integer", description: "Max pages of 200 NFTs to walk (1-20, default 5).", default: 5 },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:           { type: "string" },
      chain:             { type: "string" },
      totalNfts:         { type: "integer" },
      totalCollections:  { type: "integer" },
      estimatedTotalEth: { type: ["number", "null"], description: "Sum of (floor × count) for ETH-priced collections." },
      nftsWithoutFloor:  { type: "integer", description: "NFTs in collections whose floor is unknown / non-ETH." },
      collections: {
        type: "array",
        items: {
          type: "object",
          properties: {
            collection:        { type: "string" },
            count:             { type: "integer" },
            floorEth:          { type: ["number", "null"] },
            floorRaw:          { type: ["number", "null"] },
            floorSymbol:       { type: "string" },
            estimatedValueEth: { type: ["number", "null"] },
            tokens: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id:   { type: "string" },
                  name: { type: ["string", "null"] },
                  url:  { type: ["string", "null"] },
                },
                required: ["id"],
              },
            },
          },
          required: ["collection", "count", "floorSymbol"],
        },
      },
      truncated: { type: "boolean" },
      fetchedAt: { type: "string", format: "date-time" },
    },
    required: [
      "address", "chain", "totalNfts", "totalCollections",
      "nftsWithoutFloor", "collections", "fetchedAt",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Wallet NFT portfolio snapshot — paginated, floor-priced.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields:  ["address", "chain", "limit", "maxPages"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  onChain: { toolId: 126 },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return fetchWalletHoldings(input);
}
