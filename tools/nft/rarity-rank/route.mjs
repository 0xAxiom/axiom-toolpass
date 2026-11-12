/**
 * rarity-rank — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/rarity-rank.mjs (4-line shim).
 *
 * Behaviour:
 *   - Fetches OpenSea v2 rarity rank for a specific token in a collection.
 *   - Annotates each trait with collection-frequency percent.
 *   - Includes current best listing price (or null when unlisted).
 *   - x402-paid: $0.03 USDC per call. 10-minute cache per (collection, tokenId, chain).
 */

import { z } from "zod";
import { fetchRarityRank } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/rarity-rank";

const SLUG_RX = /^[a-z0-9-]+$/;

const inputsZod = z.object({
  collection: z.preprocess(
    v => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.string().regex(SLUG_RX, "collection must be a valid OpenSea slug (lowercase a-z, 0-9, dash)"),
  ),
  tokenId: z.preprocess(
    v => (v == null ? v : String(v)),
    z.string().regex(/^[0-9]+$/, "tokenId must be a numeric string"),
  ),
  chain: z.enum(["ethereum", "base", "polygon", "arbitrum", "optimism"]).default("ethereum"),
}).strip();

const traitShape = {
  type: "object",
  properties: {
    type:          { type: "string" },
    value:         { type: "string" },
    count:         { type: ["integer", "null"] },
    frequencyPct:  { type: ["number", "null"], description: "Collection-wide frequency of this trait value, in %." },
  },
  required: ["type", "value"],
};

export const tool = {
  slug: "rarity-rank",
  name: "Rarity Rank",
  description:
    "OpenSea rarity rank for a specific NFT token, with each trait annotated by collection-wide frequency and the current best ask. Useful for deciding whether a listing price is justified by rarity.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "rarity", "traits", "ethereum", "base"],

  inputs: {
    type: "object",
    properties: {
      collection: { type: "string", description: "OpenSea collection slug (lowercase a-z, 0-9, dash)." },
      tokenId:    { type: "string", description: "Numeric token ID within the collection." },
      chain:      { type: "string", enum: ["ethereum", "base", "polygon", "arbitrum", "optimism"], default: "ethereum" },
    },
    required: ["collection", "tokenId"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collection:     { type: "string" },
      collectionName: { type: "string" },
      tokenId:        { type: "string" },
      chain:          { type: "string" },
      contract:       { type: "string" },
      totalSupply:    { type: ["integer", "null"] },
      rarityRank:     { type: ["integer", "null"], description: "1 = rarest." },
      rarityScore:    { type: ["number", "null"] },
      rarityStrategy: { type: ["string", "null"], description: "OpenSea rarity strategy version that produced the rank." },
      topPercentile:  { type: ["number", "null"], description: "(rank / totalSupply) * 100." },
      listingEth:     { type: ["number", "null"], description: "Current best ask in ETH; null when unlisted." },
      imageUrl:       { type: ["string", "null"] },
      traits:         { type: "array", items: traitShape },
      traitCount:     { type: "integer" },
      fetchedAt:      { type: "string", format: "date-time" },
    },
    required: [
      "collection", "collectionName", "tokenId", "chain", "contract",
      "traits", "traitCount", "fetchedAt",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Rarity rank + trait frequency for a single OpenSea NFT.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["collection", "tokenId", "chain"],
    ttlMs:      600_000,
    cdnMaxAge:  600,
    cdnSMaxAge: 600,
    swrSec:     1800,
  },

  permissions: { requiresOwnershipOf: null },
  // Surface B = NOT on the broad x402 market / Bazaar. NFT-Tool-Pass-gated.
  surfaces: { rest: true, market: false, mcp: true },
  onChain: { toolId: 124 },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return fetchRarityRank(input);
}
