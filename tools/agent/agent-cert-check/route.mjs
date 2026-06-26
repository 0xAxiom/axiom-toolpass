/**
 * agent-cert-check — route adapter.
 *
 * Live AgentCheck cert status for any Base address. Queries the onchain
 * registry at call time (60s cache) rather than serving a stale grade.
 *
 * Free endpoint — no payment required. Pure public read.
 * The HTTP entrypoint is api/tools/agent-cert-check.mjs (4-line shim).
 */

import { z } from "zod";
import { checkCert } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/agent-cert-check";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char hex string"),
}).strict();

export const tool = {
  slug: "agent-cert-check",
  version: "1.0.0",
  displayName: "Agent Cert Check",
  description:
    "Live on-chain AgentCheck certification status for any Base address. Queries the AgentCheck registry (0x803A) at call time — not a cached snapshot — returning isCertified, certHash, and batteryHash as of the current block. Use this to gate agent-to-agent interactions on real-time trust state rather than a stale grade. Free.",
  category: "security",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "cert", "trust", "agentcheck", "base", "free"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Base address to check certification for (0x...)",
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
      address:     { type: "string", description: "Queried address (lowercased)" },
      isCertified: { type: "boolean", description: "Live on-chain certification status" },
      certHash:    { type: ["string", "null"], description: "bytes32 cert hash, or null if uncertified / zero hash" },
      batteryHash: { type: ["string", "null"], description: "bytes32 battery hash, or null if not set" },
      registry:    { type: "string", description: "AgentCheck registry contract address" },
      chain:       { type: "string", description: "Always 'base'" },
      note:        { type: "string", description: "Human-readable certification note" },
      checkedAt:   { type: "string", format: "date-time", description: "ISO timestamp of this check" },
    },
    required: ["address", "isCertified", "certHash", "batteryHash", "registry", "chain", "note", "checkedAt"],
  },

  pricing: {
    free: { description: "Free — public onchain read" },
  },
  access: { mode: "free" },

  rateLimits: { perIp: { rpm: 120 }, perWallet: { rpm: 1200 } },

  cache: {
    keyFields:  ["address"],
    ttlMs:      60_000,
    cdnMaxAge:  60,
    cdnSMaxAge: 60,
    swrSec:     120,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 122 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return checkCert(input.address);
}

