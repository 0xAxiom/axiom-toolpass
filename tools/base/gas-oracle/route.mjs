/**
 * gas-oracle — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/gas-oracle.mjs (4-line shim).
 *
 * Paid: $0.01 USDC via x402; AXIOM Tool Pass holders bypass via SIWE.
 * Cache: 15s (gas changes fast).
 */

import { z } from "zod";
import { getGasOracle } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/gas-oracle";

const inputsZod = z.object({}).strict();

export const tool = {
  slug: "gas-oracle",
  version: "1.0.0",
  displayName: "Gas Oracle",
  description:
    "Base chain gas oracle with timing recommendations. Returns current gas price, base fee, block utilization, priority fee suggestions (slow/normal/fast), recent-block aggregates, trend, and a best-time-to-transact heuristic. 15s cache. $0.01 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["gas", "oracle", "base", "timing", "fees"],

  inputs:  { type: "object", properties: {}, additionalProperties: false },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      chain:          { type: "string" },
      fetchedAt:      { type: "string", format: "date-time" },
      blockNumber:    { type: ["integer", "null"] },
      blockTimestamp: { type: ["string", "null"], format: "date-time" },
      current: {
        type: "object",
        properties: {
          gasPriceGwei:     { type: "number" },
          baseFeeGwei:      { type: ["number", "null"] },
          blockUtilization: { type: ["string", "null"] },
        },
        required: ["gasPriceGwei"],
      },
      suggestions: {
        type: "object",
        properties: {
          slow:   { type: "object", properties: { maxFeeGwei: { type: "number" }, label: { type: "string" } }, required: ["maxFeeGwei", "label"] },
          normal: { type: "object", properties: { maxFeeGwei: { type: "number" }, label: { type: "string" } }, required: ["maxFeeGwei", "label"] },
          fast:   { type: "object", properties: { maxFeeGwei: { type: "number" }, label: { type: "string" } }, required: ["maxFeeGwei", "label"] },
        },
        required: ["slow", "normal", "fast"],
      },
      recentBlocks: {
        type: ["object", "null"],
        properties: {
          avgBaseFeeGwei: { type: "number" },
          minBaseFeeGwei: { type: "number" },
          maxBaseFeeGwei: { type: "number" },
        },
      },
      trend:             { type: "string", enum: ["stable", "rising", "falling"] },
      timing:            { type: "string", enum: ["excellent", "good", "wait", "congested"] },
      timingExplanation: { type: "string" },
      l1DataFeeEstimate: { type: "string" },
    },
    required: ["chain", "fetchedAt", "current", "suggestions", "trend", "timing", "timingExplanation", "l1DataFeeEstimate"],
  },

  pricing: {
    x402: {
      usdc:        "0.01",
      payTo:       "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network:     "eip155:8453",
      description: "Base gas oracle",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  // paid = 402-or-200. Tool Pass holders (SIWE) bypass the 402 via resolveTier.
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  [],
    ttlMs:      15_000,
    cdnMaxAge:  15,
    cdnSMaxAge: 15,
    swrSec:     60,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 116 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler() {
  return await getGasOracle();
}

