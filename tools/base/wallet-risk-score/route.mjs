/**
 * wallet-risk-score — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/wallet-risk-score.mjs (4-line shim).
 *
 * Paid (402-or-200) at $0.05 USDC; AXIOM Tool Pass holders bypass via SIWE.
 */

import { z } from "zod";
import { analyzeWallet } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/wallet-risk-score";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char hex string"),
}).strict();

export const tool = {
  slug: "wallet-risk-score",
  version: "1.0.0",
  displayName: "Wallet Risk Score",
  description:
    "Wallet risk scoring for agent-to-agent trust decisions on Base. Analyzes ETH balance, transaction count, token transfer activity, contract-vs-EOA status, ENS ownership, and known Blockscout labels to produce a 0-100 risk score with flags and positives. 5min cache. $0.05 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["wallet", "risk", "trust", "base", "security"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Wallet address to analyze (0x...)",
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
      riskScore: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        description: "0=critical risk, 100=very safe",
      },
      riskLevel: {
        type: "string",
        enum: ["low", "medium", "high", "critical"],
      },
      flags:     { type: "array", items: { type: "string" }, description: "Risk indicators found" },
      positives: { type: "array", items: { type: "string" }, description: "Trust indicators found" },
      details: {
        type: "object",
        properties: {
          ethBalance:         { type: "string" },
          transactionCount:   { type: "string" },
          tokenTransferCount: { type: "string" },
          isContract:         { type: "boolean" },
          ens:                { type: ["string", "null"] },
          label:              { type: ["string", "null"] },
        },
        required: ["ethBalance", "transactionCount", "tokenTransferCount", "isContract", "ens", "label"],
      },
    },
    required: ["address", "chain", "fetchedAt", "riskScore", "riskLevel", "flags", "positives", "details"],
  },

  pricing: {
    x402: {
      usdc: "0.05",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-wallet risk-score micropayment",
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
  onChain: { toolId: 120 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return analyzeWallet(input.address);
}
