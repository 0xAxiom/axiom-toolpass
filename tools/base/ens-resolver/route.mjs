/**
 * ens-resolver — route adapter.
 *
 * Exports:
 *   tool    — canonical descriptor (single source of truth for this slug)
 *   handler — pure async ctx → result, called by the createRoute() wrapper
 *
 * The HTTP entrypoint is api/tools/ens-resolver.mjs (3-line shim).
 */

import { z } from "zod";
import { resolveItems } from "./lib.mjs";

// Accept items either as a comma-separated GET ?items= string, or POST body
// array. The preprocessor normalizes both shapes into string[].
const itemsField = z.preprocess(
  v => {
    if (Array.isArray(v)) {
      return v.map(s => String(s).trim()).filter(Boolean);
    }
    if (typeof v === "string") {
      return v.split(",").map(s => s.trim()).filter(Boolean);
    }
    return [];
  },
  z.array(z.string().min(1)).min(1).max(20),
);

// Allow alias `item` from the legacy `?item=` query.
const inputsZod = z.preprocess(
  v => {
    if (!v || typeof v !== "object") return v;
    if (v.items != null) return v;
    if (v.item != null) return { ...v, items: v.item };
    return v;
  },
  z.object({ items: itemsField }).strip(),
);

export const tool = {
  slug: "ens-resolver",
  version: "1.0.0",
  displayName: "ENS Resolver",
  description:
    "Batch ENS name/address resolution on Ethereum mainnet. Forward: ENS name (.eth etc) → address (up to 20 names). Reverse: Ethereum address → primary ENS name. Also returns avatar URL when available. Free — no payment required. Handles .eth names and any ENS subdomain.",
  category: "infra",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["ens", "ethereum", "identity", "resolver", "address", "free"],

  inputs: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "string", description: "ENS name (e.g. 'vitalik.eth') or Ethereum address (e.g. '0xd8dA6BF...')" },
        maxItems: 20,
        description: "Array of ENS names and/or Ethereum addresses to resolve. Mix is OK.",
      },
    },
    required: ["items"],
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      count: { type: "integer", description: "Total items queried" },
      resolved: { type: "integer", description: "Number of items successfully resolved to both name and address" },
      unresolved: { type: "integer", description: "Number of items with no ENS record" },
      results: {
        type: "array",
        items: {
          type: "object",
          properties: {
            input: { type: "string", description: "The original input value" },
            name: { type: "string", nullable: true, description: "Resolved ENS primary name, or null if none" },
            address: { type: "string", nullable: true, description: "Resolved Ethereum address (lowercased), or null if not found" },
            avatar: { type: "string", nullable: true, description: "ENS avatar URL, or null if not set" },
            resolved: { type: "boolean", description: "True if both name and address are known" },
            error: { type: "string", nullable: true, description: "Resolution-failure note (no upstream details leaked)" },
          },
        },
      },
      network: { type: "string", description: "Always 'ethereum-mainnet'" },
      cachedFor: { type: "string", description: "Per-item cache TTL" },
    },
  },

  pricing: {
    free: { description: "Free ENS resolution" },
  },
  // Tier modes:
  //   "free"   — never check auth, never charge
  //   "tiered" — always succeed; resolveTier() upgrades response when SIWE+Pass / x402 succeeds
  //   "paid"   — must pay (x402) or hold Pass; otherwise return 402
  access: { mode: "free" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields: ["items"],
    ttlMs: 60_000,
    cdnMaxAge: 60,
    cdnSMaxAge: 60,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 121 },
  allowedMethods: ["GET", "POST"],

  endpoint: "https://www.clawbots.org/api/tools/ens-resolver",
};

export async function handler({ input }) {
  return await resolveItems(input.items);
}

