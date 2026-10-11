/**
 * axiom-whale-alerts — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/axiom-whale-alerts.mjs (3-line shim).
 *
 * Paid x402: $0.02 USDC per call (AXIOM Tool Pass holders bypass via SIWE).
 * Scans the last ~2h 45m of Base blocks for large $AXIOM transfers and
 * classifies each one: staker, dumper, new-wallet, LP-add/remove, CEX.
 */

import { z } from "zod";
import { getWhaleEvents } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/axiom-whale-alerts";

const inputsZod = z.object({
  thresholdUsd:   z.number().min(10).max(100_000).default(1000),
  lookbackBlocks: z.number().int().min(100).max(10_000).default(5000),
}).strict();

export const tool = {
  slug: "axiom-whale-alerts",
  version: "1.0.0",
  displayName: "AXIOM Whale Alerts",
  description:
    "Live $AXIOM whale-move detector on Base. Scans recent blocks for large ERC-20 transfers above a USD threshold and classifies each one: staker (sent to StakedAxiom vault), dumper (sold into DEX pool), new-wallet (first-ever recipient), LP-add, LP-remove, exchange-deposit, or exchange-withdraw. Powered by Base RPC + DexScreener. 2min cache. $0.02 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["axiom", "base", "whale", "token-analytics", "transfers", "staking"],

  inputs: {
    type: "object",
    properties: {
      thresholdUsd: {
        type: "number",
        description: "Minimum USD value to include a transfer (default: 1000)",
        default: 1000,
        minimum: 10,
        maximum: 100000,
      },
      lookbackBlocks: {
        type: "integer",
        description: "Number of recent Base blocks to scan (default: 5000 ≈ 2h 45m)",
        default: 5000,
        minimum: 100,
        maximum: 10000,
      },
    },
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token:       { type: "string", description: "$AXIOM ERC-20 contract on Base" },
      fetchedAt:   { type: "string", format: "date-time" },
      priceUsd:    { type: "number", description: "Current $AXIOM price in USD (DexScreener)" },
      window: {
        type: "object",
        properties: {
          fromBlock: { type: "integer" },
          toBlock:   { type: "integer" },
          blocks:    { type: "integer" },
        },
      },
      thresholdUsd:          { type: "number" },
      discoveredPairs:       { type: "array", items: { type: "string" } },
      knownCexCount:         { type: "integer" },
      stakedAxiomConfigured: { type: "boolean" },
      cohortCounts: {
        type: "object",
        description: "Count of events per cohort label",
        additionalProperties: { type: "integer" },
      },
      events: {
        type: "array",
        items: {
          type: "object",
          properties: {
            cohort:      { type: "string", enum: ["staker", "exchange-deposit", "exchange-withdraw", "dumper", "LP-remove", "LP-add", "new-wallet"] },
            txHash:      { type: "string" },
            logIndex:    { type: "integer" },
            blockNumber: { type: "integer" },
            timestamp:   { type: "string", format: "date-time" },
            from:        { type: "string" },
            to:          { type: "string" },
            amountRaw:   { type: "string" },
            amount:      { type: "string" },
            tokens:      { type: "number" },
            valueUsd:    { type: "number" },
          },
        },
      },
    },
    required: ["token", "fetchedAt", "priceUsd", "window", "thresholdUsd", "discoveredPairs", "knownCexCount", "stakedAxiomConfigured", "cohortCounts", "events"],
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "$AXIOM whale-move detection",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields:  ["thresholdUsd", "lookbackBlocks"],
    ttlMs:      120_000,
    cdnMaxAge:  120,
    cdnSMaxAge: 120,
    swrSec:     240,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 128 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getWhaleEvents({
    thresholdUsd:   input.thresholdUsd   ?? 1000,
    lookbackBlocks: input.lookbackBlocks ?? 5000,
  });
}

