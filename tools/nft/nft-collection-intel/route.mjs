/**
 * nft-collection-intel — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/nft-collection-intel.mjs (4-line shim).
 *
 * Paid x402: $0.03 USDC per call (AXIOM Tool Pass holders bypass via SIWE).
 */

import { z } from "zod";
import { getCollectionIntel } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/nft-collection-intel";

const inputsZod = z.object({
  slug: z.string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase alphanumeric with hyphens"),
  chain: z.string().trim().toLowerCase().default("ethereum"),
}).strict();

export const tool = {
  slug: "nft-collection-intel",
  version: "1.0.0",
  displayName: "NFT Collection Intel",
  description:
    "NFT collection intelligence via OpenSea. Returns floor price, volume, holder distribution, listing depth, wash trading indicators, and sweep probability for any collection. 5min cache. $0.03 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["nft", "collection", "floor-price", "opensea", "analytics", "base"],

  inputs: {
    type: "object",
    properties: {
      slug: {
        type: "string",
        description: "OpenSea collection slug (e.g. 'normies', 'axiom-tool-pass')",
      },
      chain: {
        type: "string",
        description: "Chain name (default: ethereum)",
        default: "ethereum",
      },
    },
    required: ["slug"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collection:  { type: "string" },
      chain:       { type: "string" },
      fetchedAt:   { type: "string", format: "date-time" },
      name:        { type: "string" },
      description: { type: ["string", "null"] },
      imageUrl:    { type: ["string", "null"] },
      floor: {
        type: ["object", "null"],
        properties: {
          price:    { type: "number" },
          currency: { type: "string" },
        },
      },
      volume: {
        type: "object",
        properties: {
          last24h:  { type: "number" },
          last7d:   { type: "number" },
          last30d:  { type: "number" },
        },
      },
      sales: {
        type: "object",
        properties: {
          last24h:      { type: "number" },
          averagePrice: { type: "number" },
        },
      },
      holders: {
        type: "object",
        properties: {
          uniqueOwners:   { type: "number" },
          totalSupply:    { type: "number" },
          ownershipRatio: { type: "string" },
        },
      },
      listings: {
        type: "object",
        properties: {
          count:            { type: "number" },
          sweepProbability: { type: "string", enum: ["none", "low", "medium", "high"] },
        },
      },
      flags:   { type: "array", items: { type: "string" } },
      signals: { type: "array", items: { type: "string" } },
      topListings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            tokenId:  { type: ["string", "null"] },
            price:    { type: ["string", "null"] },
            currency: { type: "string" },
          },
        },
      },
    },
    required: ["collection", "chain", "fetchedAt", "name", "volume", "sales", "holders", "listings", "flags", "signals", "topListings"],
  },

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "NFT collection intelligence",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["slug", "chain"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 117 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getCollectionIntel(input.slug, input.chain);
}
