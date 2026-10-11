/**
 * agent-binding-scout — route adapter.
 *
 * Exports:
 *   tool    — canonical descriptor (single source of truth for this slug)
 *   handler — pure async ctx → result, called by the createRoute() wrapper
 *
 * The HTTP entrypoint is api/tools/agent-binding-scout.mjs (4-line shim).
 *
 * Discovery primitive for ERC-8217 agent-bound NFTs in any OpenSea collection.
 * Paid ($0.01 USDC via x402; AXIOM Tool Pass holders bypass).
 */

import { z } from "zod";
import { scanCollection } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/agent-binding-scout";

const inputsZod = z
  .object({
    collection: z
      .string()
      .trim()
      .min(1, "collection is required (OpenSea slug, e.g. 'normies')")
      .regex(/^[a-z0-9-]+$/i, "collection must be a valid OpenSea slug"),
    chain: z
      .preprocess(v => (typeof v === "string" ? v.trim().toLowerCase() : v), z.string().regex(/^[a-z0-9-]+$/, "chain must be a lowercase identifier"))
      .default("ethereum"),
    limit: z
      .preprocess(v => (v === undefined || v === null || v === "" ? 5 : Number(v)), z.number().int().min(1).max(10))
      .default(5),
  })
  .strict();

export const tool = {
  slug: "agent-binding-scout",
  version: "1.0.0",
  displayName: "Agent Binding Scout",
  description:
    "Discovery primitive for ERC-8217 agent-bound NFTs in any OpenSea collection. Given a collection slug, returns the subset of NFTs with an agent binding, each enriched with the inline binding payload (agent_id, binding_contract, agent { chain, token_id, contract_address }, registered_by). Built on OpenSea's `has_agent_binding=true` filter (May 2026). Per-NFT enrichment is serialized to dodge OpenSea's stale-cache bug on parallel fan-out. 60s in-memory cache per (collection, chain, limit).",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["nft", "agent-binding", "erc-8217", "erc-8004", "opensea", "discovery", "x402", "base"],

  inputs: {
    type: "object",
    properties: {
      collection: {
        type: "string",
        description: "OpenSea collection slug (e.g. 'normies'). Required.",
      },
      chain: {
        type: "string",
        default: "ethereum",
        description: "Chain identifier used for the per-NFT enrichment fetch. Defaults to 'ethereum'.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 10,
        default: 5,
        description: "Number of bound NFTs to return. Capped at 10 — each entry costs one additional OpenSea call.",
      },
    },
    required: ["collection"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collection:    { type: "string" },
      chain:         { type: "string" },
      fetchedAt:     { type: "string", format: "date-time" },
      bindingsFound: { type: "integer" },
      next: {
        type: ["string", "null"],
        description: "Opaque cursor from OpenSea for the next page, or null when exhausted.",
      },
      bindings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            nft: {
              type: "object",
              properties: {
                identifier:  { type: "string" },
                contract:    { type: "string" },
                name:        { type: ["string", "null"] },
                image_url:   { type: ["string", "null"] },
                opensea_url: { type: ["string", "null"] },
              },
            },
            binding: {
              type: ["object", "null"],
              description: "ERC-8217 agent_binding payload from OpenSea's get_nft endpoint",
              properties: {
                agent_id:         { type: "string", description: "ERC-8004 agent token id" },
                binding_contract: { type: "string", description: "ERC-8217 binding contract address" },
                agent: {
                  type: "object",
                  properties: {
                    chain:            { type: "string" },
                    token_id:         { type: "string" },
                    contract_address: { type: "string", description: "ERC-8004 adapter contract for the agent" },
                  },
                },
                registered_by: { type: "string", description: "Wallet that registered the binding" },
              },
            },
          },
        },
      },
    },
    required: ["collection", "chain", "fetchedAt", "bindingsFound", "next", "bindings"],
  },

  pricing: {
    x402: {
      usdc:        "0.01",
      payTo:       "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network:     "eip155:8453",
      description: "Per-call x402 micropayment for OpenSea ERC-8217 binding scan",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  // 402-or-200: pay via x402 or hold AXIOM Tool Pass; otherwise return 402.
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["collection", "chain", "limit"],
    ttlMs:      60_000,
    cdnMaxAge:  60,
    cdnSMaxAge: 60,
    swrSec:     120,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 109 },
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  const { collection, chain, limit } = input;
  return await scanCollection({ collection, chain, limit });
}

