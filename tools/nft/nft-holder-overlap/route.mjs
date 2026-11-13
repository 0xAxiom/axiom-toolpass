/**
 * nft-holder-overlap — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/nft-holder-overlap.mjs (4-line shim).
 *
 * Behaviour:
 *   - Accepts two OpenSea collection slugs.
 *   - Walks each collection's NFT list (with owner data) to build holder sets.
 *   - Returns overlap count, overlap %, Jaccard index, and top-25 shared wallets.
 *   - x402-paid: $0.05 USDC per call. 10-minute cache per (collectionA, collectionB, maxPages).
 *
 * Use cases:
 *   - Cross-marketing: "How many Normies holders also hold Pudgy Penguins?"
 *   - Airdrop targeting: find wallets that hold both collections.
 *   - Ecosystem health: measure community deduplication between related projects.
 */

import { z } from "zod";
import { computeHolderOverlap } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/nft-holder-overlap";

const SLUG_RX = /^[a-z0-9-]+$/;

const slugField = v =>
  z.preprocess(
    s => (typeof s === "string" ? s.trim().toLowerCase() : s),
    z.string().regex(SLUG_RX, `${v} must be a valid OpenSea slug (lowercase a-z, 0-9, dash)`),
  );

const inputsZod = z.object({
  collectionA: slugField("collectionA"),
  collectionB: slugField("collectionB"),
  maxPages: z.preprocess(
    v => (v == null || v === "" ? 10 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(30).default(10),
  ),
}).strip().refine(
  d => d.collectionA !== d.collectionB,
  { message: "collectionA and collectionB must be different slugs", path: ["collectionB"] },
);

export const tool = {
  slug: "nft-holder-overlap",
  version: "1.0.0",
  displayName: "NFT Holder Overlap",
  description:
    "Computes holder overlap between two OpenSea NFT collections. Returns the number of wallets that hold both, overlap as a percentage of the smaller holder set, the Jaccard similarity index, and the top-25 shared wallets by combined holdings. Useful for cross-marketing analysis, airdrop targeting, and community overlap research.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "holders", "overlap", "analysis", "airdrop", "community"],

  inputs: {
    type: "object",
    properties: {
      collectionA: {
        type: "string",
        description: "First OpenSea collection slug (lowercase a-z, 0-9, dash). E.g. 'normies-art'.",
      },
      collectionB: {
        type: "string",
        description: "Second OpenSea collection slug to compare against. Must differ from collectionA.",
      },
      maxPages: {
        type: "integer",
        description: "Max Blockscout holder pages to walk per collection (default 10, max 30). Higher = more complete holder set but slower.",
        default: 10,
      },
    },
    required: ["collectionA", "collectionB"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collectionA:       { type: "string",           description: "First collection slug (echoed)" },
      collectionB:       { type: "string",           description: "Second collection slug (echoed)" },
      holdersA:          { type: "integer",          description: "Distinct holder count for collectionA (within scanned pages)" },
      holdersB:          { type: "integer",          description: "Distinct holder count for collectionB (within scanned pages)" },
      overlapCount:      { type: "integer",          description: "Wallets holding at least one token in each collection" },
      overlapPct:        { type: "number",           description: "overlapCount / min(holdersA, holdersB) × 100" },
      jaccardIndex:      { type: "number",           description: "|A ∩ B| / |A ∪ B|, range 0–1" },
      topOverlapWallets: {
        type: "array",
        description: "Up to 25 shared wallets, sorted by combined holdings desc",
        items: {
          type: "object",
          properties: {
            address:      { type: "string" },
            holdingsInA:  { type: "integer" },
            holdingsInB:  { type: "integer" },
          },
          required: ["address", "holdingsInA", "holdingsInB"],
        },
      },
      pagesScannedA:     { type: "integer",          description: "Pages walked for collectionA" },
      pagesScannedB:     { type: "integer",          description: "Pages walked for collectionB" },
      note:              { type: ["string", "null"],  description: "Warning when maxPages limit was hit and results may be incomplete" },
      fetchedAt:         { type: "string",           format: "date-time" },
    },
    required: [
      "collectionA", "collectionB",
      "holdersA", "holdersB",
      "overlapCount", "overlapPct", "jaccardIndex",
      "topOverlapWallets",
      "pagesScannedA", "pagesScannedB",
      "fetchedAt",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "NFT holder overlap analysis — parallel walk of two OpenSea collections.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields:  ["collectionA", "collectionB", "maxPages"],
    ttlMs:      600_000,
    cdnMaxAge:  600,
    cdnSMaxAge: 600,
    swrSec:     1800,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 129 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return computeHolderOverlap(input);
}
