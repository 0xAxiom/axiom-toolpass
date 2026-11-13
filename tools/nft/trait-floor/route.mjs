/**
 * trait-floor — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/trait-floor.mjs (4-line shim).
 *
 * Behaviour:
 *   - Walks OpenSea best-listings filtered by trait combination.
 *   - Returns trait-specific floor + premium vs collection floor.
 *   - x402-paid: $0.03 USDC per call. 5-minute cache.
 */

import { z } from "zod";
import { fetchTraitFloor } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/trait-floor";

const SLUG_RX = /^[a-z0-9-]+$/;

const traitPair = z.object({
  traitType: z.string().min(1).max(64),
  value: z.string().min(1).max(128),
}).strip();

// Accept either an array of { traitType, value } or a string array of "Type:Value".
const traitsField = z.preprocess(
  v => {
    if (Array.isArray(v)) {
      return v.map(item => {
        if (typeof item === "string") {
          const idx = item.indexOf(":");
          if (idx < 1) return item; // let zod surface the validation error
          return { traitType: item.slice(0, idx).trim(), value: item.slice(idx + 1).trim() };
        }
        return item;
      });
    }
    return v;
  },
  z.array(traitPair).min(1, "at least one trait required").max(5, "max 5 traits per request"),
);

const inputsZod = z.object({
  collection: z.preprocess(
    v => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.string().regex(SLUG_RX, "collection must be a valid OpenSea slug"),
  ),
  traits: traitsField,
  limit: z.preprocess(
    v => (v == null || v === "" ? 5 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(50),
  ).default(5),
}).strip();

export const tool = {
  slug: "trait-floor",
  name: "Trait Floor",
  description:
    "Trait-filtered floor price for an OpenSea collection. The collection floor is the cheapest *anything* listed — useless when traits are rarity-priced. This tool walks best-listings filtered by a Trait:Value combination and returns the trait-specific floor plus premium vs collection floor.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "floor", "trait", "rarity", "pricing"],

  inputs: {
    type: "object",
    properties: {
      collection: { type: "string", description: "OpenSea collection slug." },
      traits: {
        type: "array",
        description: "Array of {traitType, value} objects. Strings 'Type:Value' also accepted.",
        items: {
          type: "object",
          properties: {
            traitType: { type: "string" },
            value:     { type: "string" },
          },
          required: ["traitType", "value"],
        },
        minItems: 1, maxItems: 5,
      },
      limit: { type: "integer", description: "Max listings to fetch (default 5, max 50).", default: 5 },
    },
    required: ["collection", "traits"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collection:         { type: "string" },
      traits:             { type: "array", items: { type: "object" } },
      traitFloorEth:      { type: ["number", "null"], description: "Cheapest listing matching the trait filter, in ETH." },
      collectionFloorEth: { type: ["number", "null"], description: "Collection-wide floor, in ETH." },
      premiumPct:         { type: ["number", "null"], description: "(traitFloor / collectionFloor - 1) * 100." },
      listings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            eth:     { type: "number" },
            tokenId: { type: ["string", "null"] },
          },
          required: ["eth"],
        },
      },
      listingsFound: { type: "integer" },
      fetchedAt:     { type: "string", format: "date-time" },
    },
    required: ["collection", "traits", "listings", "listingsFound", "fetchedAt"],
  },

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Trait-filtered floor lookup for an OpenSea collection.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["collection", "traits", "limit"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  onChain: { toolId: 125 },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return fetchTraitFloor(input);
}
