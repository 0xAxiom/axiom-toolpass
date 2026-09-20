/**
 * portfolio-rebalance-advisor — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/portfolio-rebalance-advisor.mjs (4-line shim).
 *
 * Paid (402-or-200) at $0.05 USDC; AXIOM Tool Pass holders bypass via SIWE.
 */

import { z } from "zod";
import { advisePortfolio } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/portfolio-rebalance-advisor";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char hex string"),
}).strict();

export const tool = {
  slug: "portfolio-rebalance-advisor",
  version: "1.0.0",
  displayName: "Portfolio Evidence Review",
  description:
    "Portfolio evidence review for any wallet on Base. Reads token holdings, labels concentration and gas-readiness signals, and returns neutral review notes for caller-side analysis. It does not provide buy, sell, hold, entry, exit, or position-sizing instructions. 5min cache. $0.05 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["portfolio", "rebalance", "defi", "base", "risk-management"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Wallet address on Base (0x...)",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:   { type: "string" },
      chain:     { type: "string" },
      fetchedAt: { type: "string", format: "date-time" },
      holdings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            symbol:  { type: "string" },
            address: { type: "string" },
            balance: { type: "string" },
            type:    { type: "string", enum: ["core", "stablecoin", "altcoin"] },
            name:    { type: ["string", "null"] },
          },
          required: ["symbol", "address", "balance", "type"],
        },
      },
      suggestions: {
        type: "array",
        items: { type: "string" },
        description: "Neutral portfolio review notes retained under the legacy field name; not trading instructions.",
      },
      flags:       { type: "array", items: { type: "string" } },
      notAdvice:   { type: "string" },
      metrics: {
        type: "object",
        properties: {
          totalPositions:      { type: "integer" },
          stablecoinPositions: { type: "integer" },
          corePositions:       { type: "integer" },
          altcoinPositions:    { type: "integer" },
        },
        required: ["totalPositions", "stablecoinPositions", "corePositions", "altcoinPositions"],
      },
    },
    required: ["address", "chain", "fetchedAt", "holdings", "suggestions", "flags", "notAdvice", "metrics"],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "base",
      description: "Per-analysis micropayment",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["address"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 118 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return advisePortfolio(input.address);
}
