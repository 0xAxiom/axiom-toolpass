/**
 * sweep-quote — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/sweep-quote.mjs (4-line shim).
 *
 * Behaviour:
 *   - Walks OpenSea best-listings for a collection slug, deduplicates by token
 *     ID, and returns the largest set that fits inside a given ETH budget.
 *   - Inputs accept the canonical `collection` + `budgetEth` (with `maxPages`)
 *     and the legacy `slug` + `budget` aliases for backward compatibility.
 *   - x402-paid: $0.03 USDC per call. 5-minute cache per (collection, budget,
 *     maxPages) triple.
 *
 * NOTE on outputs schema: the handler return shape is authoritative. The
 * pre-migration .well-known manifest declared `nftCount`, `totalCost`,
 * `avgPrice`, `slippage`, `remainingBudget` etc. — none of which the runtime
 * actually emits. The schema below is rebuilt from the handler's return
 * statement (closes audit P0-05).
 */

import { z } from "zod";
import { quoteSweep } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/sweep-quote";

const SLUG_RX = /^[a-z0-9-]+$/;

// Accept canonical names plus legacy aliases (slug → collection, budget → budgetEth).
const inputsZod = z.preprocess(
  v => {
    if (!v || typeof v !== "object") return v;
    const out = { ...v };
    if (out.collection == null && out.slug != null) out.collection = out.slug;
    if (out.budgetEth == null && out.budget != null) out.budgetEth = out.budget;
    delete out.slug;
    delete out.budget;
    return out;
  },
  z.object({
    collection: z.preprocess(
      v => (typeof v === "string" ? v.trim().toLowerCase() : v),
      z.string().regex(SLUG_RX, "collection must be a valid OpenSea slug (lowercase a-z, 0-9, dash)"),
    ),
    budgetEth: z.preprocess(
      v => (typeof v === "string" ? parseFloat(v) : v),
      z.number().positive("budgetEth must be > 0").max(10000, "budgetEth max is 10000"),
    ),
    maxPages: z.preprocess(
      v => (v == null || v === "" ? 30 : typeof v === "string" ? parseInt(v, 10) : v),
      z.number().int().min(1).max(60).default(30),
    ),
  }).strict(),
);

export const tool = {
  slug: "sweep-quote",
  version: "1.0.0",
  displayName: "Sweep Quote",
  description:
    "Quote a real NFT sweep cost on OpenSea. Walks up the best-listing curve for a collection, deduplicates by token ID, and returns how many NFTs fit a given ETH budget — with average, floor, ceiling, slippage, budget utilization, and the token IDs that would be acquired.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "sweep", "floor", "trading", "base"],

  inputs: {
    type: "object",
    properties: {
      collection: { type: "string", description: "OpenSea collection slug (lowercase a-z, 0-9, dash). Legacy alias: `slug`." },
      budgetEth:  { type: "number", description: "ETH budget for the sweep (0 < x ≤ 10000). Legacy alias: `budget`." },
      maxPages:   { type: "integer", description: "Max OpenSea pages to walk (default 30, max 60).", default: 30 },
    },
    required: ["collection", "budgetEth"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      slug:          { type: "string", description: "Collection slug that was quoted" },
      budgetEth:     { type: "number", description: "Echoed input budget in ETH" },
      sweptCount:    { type: "integer", description: "Number of NFTs that would be acquired" },
      totalEth:      { type: "number", description: "Total ETH spent across the swept set" },
      avgEth:        { type: "number", description: "Average price per acquired NFT in ETH" },
      floorEth:      { type: "number", description: "Cheapest live listing seen, in ETH" },
      ceilingEth:    { type: "number", description: "Price of the last (most expensive) NFT acquired" },
      slippagePct:   { type: "number", description: "(ceiling/floor - 1) * 100" },
      budgetUsedPct: { type: "number", description: "(totalEth / budgetEth) * 100" },
      tokenIds:      { type: "array", items: { type: "string" }, description: "Token IDs that would be acquired, cheapest-first" },
      contract:      { type: ["string", "null"], description: "NFT contract address (lowercased) inferred from the first listing" },
      pagesScanned:  { type: "integer", description: "Pages of OpenSea best-listings walked" },
      listingsSeen:  { type: "integer", description: "Raw listings observed across the walk" },
      uniqueTokens:  { type: "integer", description: "Distinct token IDs observed (after dedup)" },
      fetchedAt:     { type: "string", format: "date-time" },
    },
    required: [
      "slug", "budgetEth", "sweptCount", "totalEth", "avgEth",
      "floorEth", "ceilingEth", "slippagePct", "budgetUsedPct",
      "tokenIds", "pagesScanned", "listingsSeen", "uniqueTokens", "fetchedAt",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "NFT sweep quote — one full walk of OpenSea best-listings for a collection.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["collection", "budgetEth", "maxPages"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 113 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return quoteSweep(input.collection, input.budgetEth, input.maxPages);
}
