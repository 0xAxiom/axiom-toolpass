/**
 * contract-safety-scanner — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/contract-safety-scanner.mjs (4-line shim).
 *
 * Paid (402-or-200) at $0.10 USDC; AXIOM Tool Pass holders bypass via SIWE.
 */

import { z } from "zod";
import { scanContract } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/contract-safety-scanner";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char hex string"),
}).strict();

export const tool = {
  slug: "contract-safety-scanner",
  version: "1.0.0",
  displayName: "Contract Safety Scanner",
  description:
    "Smart contract safety analysis on Base. Checks verification status, EIP-1967 proxy patterns, admin/owner functions, upgrade capabilities, self-destruct risk, and bytecode size. Returns a 0-100 safety score with risks + positives. $0.10 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "nft",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["contract", "security", "audit", "base", "proxy-detection"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Smart contract address on Base (0x...)",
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
      contract:    { type: "string" },
      chain:       { type: "string" },
      fetchedAt:   { type: "string", format: "date-time" },
      safetyScore: { type: "integer", minimum: 0, maximum: 100 },
      safetyLevel: {
        type: "string",
        enum: ["likely_safe", "moderate_risk", "high_risk", "dangerous", "not_a_contract"],
      },
      risks:     { type: "array", items: { type: "string" } },
      positives: { type: "array", items: { type: "string" } },
      details: {
        type: "object",
        properties: {
          isVerified:      { type: "boolean" },
          compilerVersion: { type: ["string", "null"] },
          contractName:    { type: ["string", "null"] },
          isProxy:         { type: "boolean" },
          proxySlots: {
            type: "array",
            items: {
              type: "object",
              properties: {
                slot:           { type: "string" },
                implementation: { type: "string" },
              },
              required: ["slot", "implementation"],
            },
          },
          bytecodeSize: { type: "integer" },
          label:        { type: ["string", "null"] },
        },
        required: ["isVerified", "isProxy", "bytecodeSize", "proxySlots"],
      },
    },
    required: ["contract", "chain", "fetchedAt", "safetyScore", "safetyLevel", "risks", "positives", "details"],
  },

  pricing: {
    x402: {
      usdc: "0.10",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-scan micropayment",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["address"],
    ttlMs:      600_000,
    cdnMaxAge:  600,
    cdnSMaxAge: 600,
    swrSec:     1200,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 115 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return scanContract(input.address);
}

