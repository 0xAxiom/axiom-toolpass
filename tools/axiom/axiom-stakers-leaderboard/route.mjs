/**
 * axiom-stakers-leaderboard — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/axiom-stakers-leaderboard.mjs (4-line shim).
 *
 * Paid endpoint — $0.01 USDC per call via x402, or free with AXIOM Tool Pass.
 */

import { z } from "zod";
import { fetchLeaderboard } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/axiom-stakers-leaderboard";

const inputsZod = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
}).strict();

export const tool = {
  slug: "axiom-stakers-leaderboard",
  version: "1.0.0",
  displayName: "AXIOM Stakers Leaderboard",
  description:
    "Top xAXIOM (StakedAxiom ERC-4626) holders ranked by share balance. Returns vault summary stats (total shares in circulation, total AXIOM staked, price-per-share) and a ranked leaderboard of up to 50 stakers with address, share balance, and percent of total supply. Sourced live from Blockscout token-holders API + Base RPC ERC-4626 reads. 60s cache. Requires $0.01 USDC per call (x402) or AXIOM Tool Pass.",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["axiom", "base", "staking", "xaxiom", "leaderboard", "erc4626"],

  inputs: {
    type: "object",
    properties: {
      limit: {
        type: "integer",
        description: "Number of top stakers to return (1-50, default 20)",
        minimum: 1,
        maximum: 50,
        default: 20,
      },
    },
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      vault:            { type: "string", description: "xAXIOM vault contract address on Base (StakedAxiom ERC-4626)" },
      token:            { type: "string", description: "Underlying AXIOM ERC-20 address" },
      fetchedAt:        { type: "string", format: "date-time" },
      totalStakers:     { type: "integer", description: "Number of unique stakers returned in this window" },
      totalSupply:      { type: "string", description: "Total xAXIOM shares in circulation (formatted, 18 decimals)" },
      totalSupplyRaw:   { type: "string", description: "Raw totalSupply in wei" },
      totalAssets:      { type: "string", description: "Total AXIOM deposited in the vault (formatted, 18 decimals)" },
      totalAssetsRaw:   { type: "string" },
      pricePerShare:    { type: "string", description: "AXIOM redeemable per 1 xAXIOM share — convertToAssets(1e18) formatted" },
      pricePerShareRaw: { type: "string", description: "Raw pricePerShare in AXIOM wei" },
      leaderboard: {
        type: "array",
        description: "Stakers sorted descending by xAXIOM share balance",
        items: {
          type: "object",
          properties: {
            rank:           { type: "integer" },
            address:        { type: "string", description: "Staker wallet address" },
            shares:         { type: "string", description: "xAXIOM balance (formatted)" },
            sharesRaw:      { type: "string", description: "Raw xAXIOM balance in wei" },
            percentOfTotal: { type: "string", description: "Percent of total xAXIOM supply held by this staker" },
          },
          required: ["rank", "address", "shares", "sharesRaw", "percentOfTotal"],
        },
      },
    },
    required: [
      "vault",
      "token",
      "fetchedAt",
      "totalStakers",
      "totalSupply",
      "totalSupplyRaw",
      "totalAssets",
      "totalAssetsRaw",
      "pricePerShare",
      "pricePerShareRaw",
      "leaderboard",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.01",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "xAXIOM stakers leaderboard — top holders by share balance",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  // `paid` = 402-or-200. Tool Pass holders resolve to a non-free tier and pass through.
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["limit"],
    ttlMs:      60_000,
    cdnMaxAge:  60,
    cdnSMaxAge: 60,
    swrSec:     120,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 111 },

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await fetchLeaderboard(input.limit);
}

