import { z } from "zod";
import { checkTokenSafety } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/token-safety";

const inputsZod = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "Must be a valid EVM address"),
  chain: z.enum(["base", "ethereum", "arbitrum", "polygon"]).default("base"),
}).strip();

export const tool = {
  slug: "token-safety",
  version: "1.0.0",
  displayName: "Token Safety Check",
  description:
    "Pre-execution token safety scan. Checks for honeypots, sell restrictions, hidden owners, balance manipulation, excessive taxes, proxy contracts, blacklists, and more. Powered by GoPlus Security + Blockscout verification. Returns a risk level (DANGEROUS / HIGH_RISK / MEDIUM_RISK / LOW_RISK / LIKELY_SAFE) with detailed findings. Use before any trade or token interaction.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["security", "token", "honeypot", "safety", "goplus", "pre-trade", "agent"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Token contract address (0x + 40 hex chars). E.g. '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' for USDC on Base.",
        example: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      },
      chain: {
        type: "string",
        description: "Chain to check on: base, ethereum, arbitrum, or polygon.",
        default: "base",
        enum: ["base", "ethereum", "arbitrum", "polygon"],
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:        { type: "string",  description: "Token address (echoed, lowercased)" },
      chain:          { type: "string",  description: "Chain checked" },
      chainId:        { type: "string",  description: "Numeric chain ID" },
      riskLevel:      { type: "string",  description: "Overall risk: DANGEROUS, HIGH_RISK, MEDIUM_RISK, LOW_RISK, or LIKELY_SAFE", enum: ["DANGEROUS", "HIGH_RISK", "MEDIUM_RISK", "LOW_RISK", "LIKELY_SAFE"] },
      riskCount:      { type: "integer", description: "Total number of risk findings" },
      criticalCount:  { type: "integer", description: "Number of critical-severity findings" },
      highCount:      { type: "integer", description: "Number of high-severity findings" },
      risks:          {
        type: "array",
        description: "Individual risk findings",
        items: {
          type: "object",
          properties: {
            severity: { type: "string", enum: ["critical", "high", "medium", "low"] },
            category: { type: "string" },
            detail:   { type: "string" },
          },
          required: ["severity", "category", "detail"],
        },
      },
      tokenInfo: {
        type: "object",
        description: "Token metadata from GoPlus + Blockscout",
      },
      sources: {
        type: "object",
        properties: {
          goplus:     { type: "boolean" },
          blockscout: { type: "boolean" },
        },
      },
      fetchedAt: { type: "string", format: "date-time" },
    },
    required: ["address", "chain", "riskLevel", "riskCount", "risks", "fetchedAt"],
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Token safety scan via GoPlus Security + Blockscout.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["address", "chain"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 130 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return checkTokenSafety(input);
}
