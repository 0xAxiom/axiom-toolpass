/**
 * normie-identity — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/normie-identity.mjs (4-line shim).
 *
 * Tier-graded:
 *   free    — identity basics (tokenId, name, type, traits)
 *   premium — adds agentId, chainId, tagline, backstory, greeting,
 *             personalityTraits, communicationStyle, quirks
 *   payment — same as premium
 *
 * Accepts both GET (?tokenId=...) and POST ({ tokenId }). createRoute
 * merges query + body before zod parses, so the handler reads input.tokenId
 * regardless of method (fixes the prior POST-broken bug).
 */

import { z } from "zod";
import { getIdentity, getInfo } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/normie-identity";

// Coerce string query params to integers. Upstream rejects 10000, so cap at 9999.
const inputsZod = z.object({
  tokenId: z.coerce.number().int().min(0).max(9999),
}).strict();

export const tool = {
  slug: "normie-identity",
  version: "1.0.0",
  displayName: "Normie Identity",
  description:
    "Normie persona lookup. Given a Normies NFT tokenId (0-9999), returns persona name, type (Human/Cat/Alien/Agent), and visual traits. Free tier returns identity basics. Premium tier ($0.002 USDC or AXIOM Tool Pass) adds the full agent persona: backstory, greeting, personality traits, communication style, and quirks. Data sourced from api.normies.art with a 5-minute upstream cache.",
  category: "normies",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["normies", "nft", "identity", "persona", "erc-8004", "agent", "x402", "base"],

  inputs: {
    type: "object",
    properties: {
      tokenId: {
        type: "integer",
        minimum: 0,
        maximum: 9999,
        description: "Normies NFT token ID (e.g. 7593). Required.",
      },
    },
    required: ["tokenId"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      tokenId:            { type: "integer" },
      name:               { type: ["string", "null"] },
      type:               { type: ["string", "null"], description: "Human, Cat, Alien, or Agent" },
      traits:             { type: "object", description: "Visual trait key-value pairs (Type, Gender, Age, Hair Style, etc.)" },
      fetchedAt:          { type: "string", format: "date-time" },
      tier:               { type: "string", enum: ["free", "premium", "payment"] },
      agentId:            { type: ["string", "null"], description: "ERC-8004 agent ID (premium only)" },
      chainId:            { type: ["integer", "null"], description: "Chain ID of the agent binding (premium only)" },
      tagline:            { type: ["string", "null"], description: "One-line tagline (premium only)" },
      backstory:          { type: ["string", "null"], description: "Full backstory text (premium only)" },
      greeting:           { type: ["string", "null"], description: "Default greeting message (premium only)" },
      personalityTraits:  { type: "array", items: { type: "string" }, description: "List of personality descriptors (premium only)" },
      communicationStyle: { type: ["string", "null"], description: "How the agent communicates (premium only)" },
      quirks:             { type: "array", items: { type: "string" }, description: "Behavioral quirks (premium only)" },
      _tier:              { type: "string", enum: ["free", "premium", "payment"] },
      _upgrade:           { type: "object", description: "Present on free tier only" },
    },
    required: ["tokenId", "name", "type", "traits", "fetchedAt", "tier", "_tier"],
  },

  pricing: {
    free: { description: "Identity basics (name, type, traits)" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
    x402: { usdc: "0.002", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75", network: "eip155:8453", description: "Premium tier — full agent persona" },
  },
  // `tiered` = always returns 200, response shape depends on resolved tier.
  access: { mode: "tiered" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["tokenId"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 110 },

  endpoint: ENDPOINT,
};

export async function handler({ input, tier }) {
  const id = input.tokenId;
  const identity = await getIdentity(id);

  const base = {
    tokenId: identity.tokenId ?? id,
    name: identity.name ?? null,
    type: identity.type ?? null,
    traits: identity.traits ?? {},
    fetchedAt: new Date().toISOString(),
    tier: tier === "free" ? "free" : "premium",
    _tier: tier,
  };

  if (tier === "free") {
    return {
      ...base,
      _upgrade: {
        method: "payment-signature or Tool Pass SIWE",
        hint: "Premium persona fields unlock with either the paid x402 challenge advertised in /api/manifest (Base eip155:8453, maxAmountRequired 2000) or `Authorization: SIWE <base64url(message)>.<0xsignature>` from a wallet holding an AXIOM Tool Pass. Prefer payment-signature for paid retries; x-payment is legacy compatibility.",
        x402: ENDPOINT,
        network: "eip155:8453",
        priceUsdc: "0.002",
        maxAmountRequired: "2000",
      },
    };
  }

  const info = await getInfo(id);
  return {
    ...base,
    agentId: info.agentId ?? null,
    chainId: info.chainId ?? null,
    tagline: info.tagline ?? null,
    backstory: info.backstory ?? null,
    greeting: info.greeting ?? null,
    personalityTraits: info.personalityTraits ?? [],
    communicationStyle: info.communicationStyle ?? null,
    quirks: info.quirks ?? [],
  };
}
