/**
 * token-due-diligence — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/token-due-diligence.mjs (4-line shim).
 *
 * Paid (402-or-200) at $0.05 USDC; AXIOM Tool Pass holders bypass via SIWE.
 */

import { z } from "zod";
import { runDueDiligence } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/token-due-diligence";

const inputsZod = z.object({
  token: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "token must be a 0x-prefixed 40-char hex contract address"),
}).strict();

export const tool = {
  slug: "token-due-diligence",
  version: "1.0.0",
  displayName: "Token Due Diligence",
  description:
    "Token safety and quality analysis on Base. Checks holder concentration, verification status, transfer activity, top holder distribution, and red flags. Returns a 0-100 safety score with verdict (likely_safe/moderate_risk/high_risk/avoid). 2min cache. $0.05 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["token", "due-diligence", "safety", "base", "defi"],

  inputs: {
    type: "object",
    properties: {
      token: {
        type: "string",
        description: "ERC-20 token contract address on Base (0x...)",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
    },
    required: ["token"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token:       { type: "string" },
      chain:       { type: "string" },
      fetchedAt:   { type: "string", format: "date-time" },
      name:        { type: ["string", "null"] },
      symbol:      { type: ["string", "null"] },
      decimals:    { type: ["integer", "null"] },
      safetyScore: { type: "integer", minimum: 0, maximum: 100 },
      verdict: {
        type: "string",
        enum: ["likely_safe", "moderate_risk", "high_risk", "avoid"],
      },
      flags:     { type: "array", items: { type: "string" } },
      positives: { type: "array", items: { type: "string" } },
      details: {
        type: "object",
        properties: {
          holderCount:   { type: "string" },
          transferCount: { type: "string" },
          isVerified:    { type: "boolean" },
          totalSupply:   { type: ["string", "null"] },
          type:          { type: ["string", "null"] },
        },
        required: ["holderCount", "transferCount", "isVerified"],
      },
      topHolders: {
        type: "array",
        items: {
          type: "object",
          properties: {
            address: { type: ["string", "null"] },
            label:   { type: ["string", "null"] },
            value:   { type: "string" },
          },
        },
      },
    },
    required: [
      "token",
      "chain",
      "fetchedAt",
      "safetyScore",
      "verdict",
      "flags",
      "positives",
      "details",
      "topHolders",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-token due-diligence micropayment",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["token"],
    ttlMs:      120_000,
    cdnMaxAge:  120,
    cdnSMaxAge: 120,
    swrSec:     300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 119 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return runDueDiligence(input.token);
}
