/**
 * collection-stats — route adapter.
 *
 * Exports:
 *   tool    — canonical descriptor (single source of truth for this slug)
 *   handler — pure async ctx → result, called by the createRoute() wrapper
 *
 * The HTTP entrypoint is api/tools/collection-stats.mjs (4-line shim).
 *
 * Behaviour:
 *   - Accepts ?slug=foo or ?slug=foo&slug=bar (repeated query param) or
 *     POST { slugs: ["foo","bar"] }. Up to 5 slugs per request.
 *   - Returns a single object when one slug is requested, an array when
 *     multiple slugs are requested. Preserved from the legacy handler.
 *   - x402-paid: $0.02 USDC per call. 5-minute cache per slug-set.
 */

import { z } from "zod";
import { fetchStats } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/collection-stats";

// OpenSea slugs are lowercase alphanumeric + dashes.
const SLUG_RX = /^[a-z0-9-]+$/;

// Accept slugs from either ?slug=x&slug=y, ?slugs=x,y, or POST { slugs: [...] }.
const slugsField = z.preprocess(
  v => {
    if (v == null) return [];
    if (Array.isArray(v)) {
      return v.map(s => String(s).trim().toLowerCase()).filter(Boolean);
    }
    if (typeof v === "string") {
      return v.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
    }
    return [];
  },
  z.array(z.string().regex(SLUG_RX, "slug must be lowercase a-z, 0-9, dash"))
    .min(1, "at least one slug is required")
    .max(5, "max 5 slugs per request"),
);

// Allow `slug` (legacy singular) as an alias for `slugs`.
const inputsZod = z.preprocess(
  v => {
    if (!v || typeof v !== "object") return v;
    if (v.slugs != null) return v;
    if (v.slug != null) return { ...v, slugs: v.slug };
    return v;
  },
  z.object({ slugs: slugsField }).strip(),
);

const collectionShape = {
  type: "object",
  properties: {
    slug:             { type: "string" },
    name:             { type: "string" },
    chain:            { type: "string", description: "EVM chain reported by OpenSea (e.g. 'ethereum', 'base')" },
    contract:         { type: "string", nullable: true },
    totalSupply:      { type: "integer", nullable: true },
    owners:           { type: "integer", nullable: true },
    ownershipPct:     { type: "integer", nullable: true, description: "owners / totalSupply * 100, rounded" },
    floorEth:         { type: "number",  nullable: true },
    floorUsd:         { type: "number",  nullable: true },
    volume24hEth:     { type: "number",  nullable: true },
    volumeUsd24h:     { type: "number",  nullable: true },
    sales24h:         { type: "integer", nullable: true },
    avgPrice24hEth:   { type: "number",  nullable: true },
    allTimeVolumeEth: { type: "number",  nullable: true },
    creatorRoyaltyPct:{ type: "number" },
    protocolFeePct:   { type: "number" },
    topBidsEth:       { type: "array", items: { type: "number" }, description: "Top 5 live collection-bid prices in ETH" },
    bidFloorEth:      { type: "number", nullable: true, description: "Highest live bid (topBidsEth[0]) or null" },
    fetchedAt:        { type: "string", format: "date-time" },
  },
  required: [
    "slug", "name", "chain", "creatorRoyaltyPct", "protocolFeePct",
    "topBidsEth", "fetchedAt",
  ],
};

export const tool = {
  slug: "collection-stats",
  version: "1.0.0",
  displayName: "Collection Stats",
  description:
    "NFT collection health snapshot from OpenSea: floor price, 24h volume, total sales, owner count with distribution percentage, creator royalty vs protocol fee split, and top-5 live bids. Multi-slug compare supported (up to 5 slugs per request). 5-minute cache.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["opensea", "nft", "collection", "floor", "volume", "base"],

  inputs: {
    type: "object",
    properties: {
      slug: {
        oneOf: [
          { type: "string", description: "Single OpenSea collection slug (e.g. 'normies-art')" },
          { type: "array", items: { type: "string" }, maxItems: 5, description: "Repeated query param OR comma-separated string for multi-slug compare" },
        ],
        description: "OpenSea collection slug(s). Pass ?slug=x or ?slug=x&slug=y or POST { slugs: [...] }.",
      },
      slugs: {
        type: "array",
        items: { type: "string" },
        maxItems: 5,
        description: "Alias for `slug` when passed as an array (preferred in POST bodies).",
      },
    },
    required: ["slug"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    description: "Single collection object when one slug is requested; array of collection objects when multiple slugs are requested.",
    oneOf: [
      collectionShape,
      { type: "array", items: collectionShape },
    ],
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-call collection health snapshot",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["slugs"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 112 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  const slugs = input.slugs;
  const results = await Promise.all(slugs.map(fetchStats));
  return results.length === 1 ? results[0] : results;
}

