/**
 * axiom-influence-impact — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/axiom-influence-impact.mjs (4-line shim).
 *
 * Paid endpoint ($0.01 USDC, x402). Returns the per-token influence-to-volume
 * attribution leaderboard from the latest daily snapshot. Filter with
 * ?token=<SYMBOL> for a single token; omit to get the full snapshot.
 *
 * Methodology, caveats, and refresh cadence live in
 * tools/axiom-influence-impact/README.md.
 */

import { z } from "zod";
import { loadSnapshot } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/axiom-influence-impact";

const inputsZod = z
  .object({
    token: z.string().trim().min(1).max(32).optional(),
  })
  .strict();

export const tool = {
  slug: "axiom-influence-impact",
  version: "1.0.0",
  displayName: "Axiom Influence Impact",
  description:
    "Per-token attribution leaderboard mapping crypto-Twitter accounts to onchain volume they caused. Pulls from a daily-refreshed snapshot of watched tokens. Query the full leaderboard or one token by symbol. Useful for vetting influencer claims, copy-trade research, and ecosystem analytics.",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["axiom", "base", "attribution", "crypto-twitter", "x402"],

  inputs: {
    type: "object",
    properties: {
      token: {
        type: "string",
        description: "Optional token symbol (e.g. AXIOM). Omit for full leaderboard.",
      },
    },
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      generatedAt: { type: "string", format: "date-time" },
      stalenessHours: { type: "number" },
      tokens: {
        type: "object",
        description:
          "Map of token-symbol → attribution payload. Present when no `token` filter is supplied.",
      },
      token: { type: "string", description: "Token symbol (single-token response)." },
      contract: { type: "string" },
      pool: { type: "string" },
      window: { type: "string" },
      computedAt: { type: "string", format: "date-time" },
      sampleSize: {
        type: "object",
        properties: {
          tweets: { type: "integer" },
          bars: { type: "integer" },
        },
      },
      baseline_hourly_usd: { type: "number" },
      leaderboard: {
        type: "array",
        items: {
          type: "object",
          properties: {
            author: { type: "string" },
            posts: { type: "integer" },
            total_attributed_usd: { type: "number" },
            avg_per_post: { type: "number" },
            last_seen: { type: "string", format: "date-time" },
            sample_tweet_url: { type: "string" },
          },
        },
      },
      error: { type: "string", description: "Present when the token has no wired pool." },
    },
    required: ["generatedAt", "stalenessHours"],
  },

  pricing: {
    x402: {
      usdc: "0.01",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-token influence-to-volume attribution leaderboard",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields: ["token"],
    ttlMs: 300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  allowedMethods: ["GET", "POST"],
  onChain: { toolId: 107 },
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  let snap;
  try {
    snap = loadSnapshot();
  } catch (err) {
    const e = new Error(`failed to load attribution snapshot: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  const token = (input?.token || "").toUpperCase();
  if (token) {
    const entry = snap.tokens?.[token];
    if (!entry) {
      const e = new Error("token not in watched list");
      e.httpStatus = 404;
      e.code = "not_found";
      e.details = { known: Object.keys(snap.tokens ?? {}) };
      throw e;
    }
    return {
      generatedAt: snap.generatedAt,
      stalenessHours: snap.stalenessHours,
      ...entry,
    };
  }

  return snap;
}

