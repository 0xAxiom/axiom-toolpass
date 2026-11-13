/**
 * bankr-deployer-profile — route adapter.
 *
 * Given a deployer wallet address, returns all tokens they've launched on
 * Bankr (via the discover API) plus summary stats: total tokens, total mcap,
 * win rate (tokens that crossed $100K), average mcap, and 24h volume.
 *
 * Agents use this to vet a deployer before aping a new launch.
 *
 * x402-paid: $0.25 USDC per call. 5-minute cache per address.
 */

import { z } from "zod";
import { fetchDeployerProfile } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/bankr-deployer-profile";

const ADDR_RX = /^0x[0-9a-fA-F]{40}$/;

const tokenSchema = z.object({
  address:             z.string(),
  name:                z.string().nullable(),
  symbol:              z.string().nullable(),
  market_cap_usd:      z.number(),
  vol_24h_usd:         z.number(),
  price_change_24h_pct: z.number(),
  tx_count_24h:        z.number(),
  deployed_at:         z.string().nullable(),
  last_trade_at:       z.string().nullable(),
  tweet_url:           z.string().nullable(),
  image_uri:           z.string().nullable(),
});

const inputsZod = z.object({
  address: z.preprocess(
    v => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.string().regex(ADDR_RX, "must be a valid 0x Ethereum address"),
  ),
}).strict();

const outputsZod = z.object({
  address:              z.string(),
  handle:               z.string().nullable(),
  total_tokens:         z.number().int(),
  total_market_cap_usd: z.number(),
  avg_market_cap_usd:   z.number(),
  total_vol_24h_usd:    z.number(),
  win_count:            z.number().int(),
  win_rate_pct:         z.number(),
  win_threshold_usd:    z.number(),
  tokens:               z.array(tokenSchema),
  fetched_at:           z.string(),
});

export const tool = {
  slug: "bankr-deployer-profile",
  version: "1.0.0",
  displayName: "Bankr Deployer Profile",
  description:
    "Returns all Bankr tokens deployed by a wallet address, with summary stats: total launches, total market cap, win rate (tokens that crossed $100K mcap), average mcap, and 24h volume. Useful for vetting a deployer before entering a new launch.",
  category: "bankr",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["bankr", "deployer", "token", "risk", "base"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Deployer wallet address (0x-prefixed, 40 hex chars).",
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:              { type: "string", description: "Queried deployer address (lowercased)" },
      handle:               { type: ["string", "null"], description: "Twitter/X handle of the deployer, if known" },
      total_tokens:         { type: "integer", description: "Total number of tokens launched by this deployer on Bankr" },
      total_market_cap_usd: { type: "number", description: "Sum of current market cap across all tokens" },
      avg_market_cap_usd:   { type: "number", description: "Average market cap per token" },
      total_vol_24h_usd:    { type: "number", description: "Combined 24h trading volume across all tokens" },
      win_count:            { type: "integer", description: "Number of tokens that crossed the $100K mcap threshold" },
      win_rate_pct:         { type: "number", description: "Win count / total tokens × 100" },
      win_threshold_usd:    { type: "number", description: "Mcap threshold used to define a 'win' (currently $100K)" },
      tokens: {
        type: "array",
        description: "All tokens by this deployer, sorted by market cap descending",
        items: {
          type: "object",
          properties: {
            address:             { type: "string" },
            name:                { type: ["string", "null"] },
            symbol:              { type: ["string", "null"] },
            market_cap_usd:      { type: "number" },
            vol_24h_usd:         { type: "number" },
            price_change_24h_pct: { type: "number" },
            tx_count_24h:        { type: "integer" },
            deployed_at:         { type: ["string", "null"] },
            last_trade_at:       { type: ["string", "null"] },
            tweet_url:           { type: ["string", "null"] },
            image_uri:           { type: ["string", "null"] },
          },
        },
      },
      fetched_at: { type: "string", format: "date-time" },
    },
    required: [
      "address", "handle", "total_tokens", "total_market_cap_usd",
      "avg_market_cap_usd", "total_vol_24h_usd", "win_count", "win_rate_pct",
      "win_threshold_usd", "tokens", "fetched_at",
    ],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.25",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Bankr deployer risk profile — all launches, win rate, and mcap stats in one call.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields: ["address"],
    ttlMs:     300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec:    600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 133 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return fetchDeployerProfile(input.address);
}

