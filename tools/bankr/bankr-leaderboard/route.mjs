/**
 * bankr-leaderboard — route adapter.
 *
 * Exports:
 *   tool    — canonical descriptor (single source of truth for this slug)
 *   handler — pure async ctx → result, called by the createRoute() wrapper
 *
 * The HTTP entrypoint is api/tools/bankr-leaderboard.mjs (4-line shim).
 *
 * Paid endpoint — $0.005 USDC via x402 (or AXIOM Tool Pass bypass via SIWE).
 */

import { z } from "zod";
import { fetchRankings, TIMEFRAMES, SORTS } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/bankr-leaderboard";

const inputsZod = z.object({
  sort:      z.enum(SORTS).default("total"),
  timeframe: z.enum(TIMEFRAMES).default("total"),
  limit:     z.coerce.number().int().min(1).max(20).default(10),
}).strip();

export const tool = {
  slug: "bankr-leaderboard",
  version: "1.0.0",
  displayName: "Bankr Leaderboard",
  description:
    "Top traders on bankr.bot ranked by total Bankr Score or any of its components (staking, $BNKR, partner-coin boost, NFTs, PnL, mindshare, earnings, referrals). Configurable timeframe (24h/7d/30d/total) and limit (1-20). Cached upstream for 10 minutes. For copy-trading research, agent due-diligence, and onchain credibility.",
  category: "bankr",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["bankr", "base", "leaderboard", "traders", "x402"],

  inputs: {
    type: "object",
    properties: {
      sort: {
        type: "string",
        enum: SORTS,
        default: "total",
        description: "Score dimension to rank by",
      },
      timeframe: {
        type: "string",
        enum: TIMEFRAMES,
        default: "total",
        description: "Score lookback window",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 20,
        default: 10,
        description: "How many traders to return (1-20)",
      },
    },
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      data_as_of: { type: "string", format: "date-time", description: "When the upstream snapshot was fetched" },
      sort:       { type: "string", description: "Echoed sort dimension" },
      timeframe:  { type: "string", description: "Echoed timeframe" },
      source:     { type: "string", description: "Upstream leaderboard URL" },
      data: {
        type: "array",
        description: "Top traders sliced to `limit`",
        items: {
          type: "object",
          properties: {
            rank:        { type: "integer" },
            handle:      { type: "string" },
            x_id:        { type: "string" },
            pfp_url:     { type: "string" },
            score:       { type: "number" },
            breakdown: {
              type: "object",
              properties: {
                staking_usd: { type: "number" },
                bnkr_usd:    { type: "number" },
                booster_raw: { type: "number" },
                pnl_usd:     { type: "number" },
                nft_count:   { type: "integer" },
                mindshare:   { type: "number" },
                earn_usd:    { type: "number" },
                referral:    { type: "number" },
              },
            },
            profile_url: { type: "string" },
          },
        },
      },
    },
    required: ["data_as_of", "sort", "timeframe", "source", "data"],
  },

  pricing: {
    x402: {
      usdc:        "0.005",
      payTo:       "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network:     "eip155:8453",
      description: "Bankr leaderboard rankings",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["timeframe", "sortBy", "limit"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 108 },

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  const { sort, timeframe, limit } = input;
  const { fetched_at, traders } = await fetchRankings(timeframe, sort);
  return {
    data_as_of: fetched_at,
    sort,
    timeframe,
    data: traders.slice(0, limit),
    source: "https://bankr.bot/leaderboard",
  };
}

