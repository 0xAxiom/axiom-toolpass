/**
 * axiom-burn-stats — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/axiom-burn-stats.mjs (3-line shim).
 *
 * Tier-graded:
 *   free    — aggregate stats only, includes _upgrade hint
 *   premium — aggregate + recentBurns
 *   payment — same as premium
 */

import { z } from "zod";
import { getBurnStats, getRecentBurns } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/axiom-burn-stats";

const inputsZod = z.object({}).strict();

export const tool = {
  slug: "axiom-burn-stats",
  version: "1.0.0",
  displayName: "AXIOM Burn Stats",
  description:
    "Live $AXIOM burn stats on Base — total burned, percent of supply, recent burn events. 30 s cache. Free tier returns aggregates; AXIOM Tool Pass holders (SIWE) or x402 micropayments unlock the recentBurns array (last 20 burn txs from Blockscout).",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["axiom", "base", "burn", "token-stats", "free"],

  inputs:  { type: "object", properties: {}, additionalProperties: false },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token: { type: "string", description: "$AXIOM ERC-20 contract on Base" },
      deadAddress: { type: "string", description: "Burn address (0x...dEaD)" },
      fetchedAt: { type: "string", format: "date-time" },
      burnStats: {
        type: "object",
        properties: {
          totalBurnedRaw: { type: "string" },
          totalBurned:    { type: "string" },
          percentBurned:  { type: "string" },
          totalSupply:    { type: "string" },
        },
      },
      recentBurns: {
        type: "array",
        description: "Premium-tier only (Tool Pass holders / x402)",
        items: {
          type: "object",
          properties: {
            txHash:          { type: "string" },
            blockNumber:     { type: "integer" },
            timestamp:       { type: "string", format: "date-time" },
            amount:          { type: "string" },
            amountFormatted: { type: "string" },
          },
        },
      },
      _tier:    { type: "string", enum: ["free", "premium", "payment"] },
      _upgrade: { type: "object", description: "Present on free tier only" },
    },
    required: ["token", "fetchedAt", "burnStats", "_tier"],
  },

  pricing: {
    free: { description: "Aggregate burn stats" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
    x402: { usdc: "0.005", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75", network: "eip155:8453", description: "Premium tier — recent burns" },
  },
  // `tiered` = always returns 200, response shape depends on resolved tier.
  access: { mode: "tiered" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  [],
    ttlMs:      30_000,
    cdnMaxAge:  30,
    cdnSMaxAge: 30,
    swrSec:     60,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 105 },

  endpoint: ENDPOINT,
};

export async function handler({ tier }) {
  const base = await getBurnStats();
  if (tier === "free") {
    return {
      ...base,
      _tier: "free",
      _upgrade: {
        method: "x402 or Tool Pass SIWE",
        hint: "Premium recentBurns unlock with either the paid x402 challenge advertised in /api/manifest (Base eip155:8453, maxAmountRequired 5000) or `Authorization: SIWE <base64url(message)>.<0xsignature>` from a wallet holding an AXIOM Tool Pass. Do not use deprecated holder-only shortcut headers.",
        x402: ENDPOINT,
      },
    };
  }
  const recentBurns = await getRecentBurns();
  return { ...base, recentBurns, _tier: tier };
}

