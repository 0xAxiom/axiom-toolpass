/**
 * tool-receipt-check — route adapter.
 *
 * Checks whether a paid or gated agent tool has the receipts another agent
 * needs before trusting it: live manifest, SDK-valid hash, on-chain registry
 * anchor, access predicate collection, and endpoint payment/status probe.
 */

import { z } from "zod";
import { checkToolReceipt } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/tool-receipt-check";

const slugZod = z.string().trim().toLowerCase().regex(/^[a-z0-9-]{3,80}$/, "slug must be lowercase letters/numbers/dashes");

const inputsZod = z.object({
  slug: slugZod.optional().describe("Clawbots ai-tool slug. Builds https://www.clawbots.org/.well-known/ai-tool/<slug>.json."),
  manifestUrl: z.string().trim().url().max(500).optional().describe("Explicit HTTPS ERC-8257 ai-tool manifest URL."),
  toolId: z.preprocess(
    (v) => (v == null || v === "" ? undefined : typeof v === "string" ? Number(v) : v),
    z.number().int().positive().optional(),
  ),
  probeEndpoint: z.preprocess(
    (v) => (typeof v === "string" ? v !== "false" : v ?? true),
    z.boolean().default(true),
  ),
  timeoutMs: z.preprocess(
    (v) => (v == null || v === "" ? 8_000 : typeof v === "string" ? Number(v) : v),
    z.number().int().min(2_000).max(12_000).default(8_000),
  ),
}).strict().refine((v) => Boolean(v.slug || v.manifestUrl), {
  message: "provide either slug or manifestUrl",
  path: ["slug"],
});

const outputsZod = z.object({
  slug: z.string().nullable(),
  manifestUrl: z.string(),
  endpoint: z.string().nullable(),
  chain: z.literal("base"),
  registry: z.string(),
  fetchedAt: z.string(),
  verdict: z.enum(["pass", "warn", "fail"]),
  problems: z.array(z.string()),
  manifest: z.object({
    status: z.number().int(),
    valid: z.boolean(),
    hash: z.string().nullable(),
    name: z.string().nullable(),
    description: z.string().nullable(),
    issues: z.array(z.string()),
    latencyMs: z.number().int(),
  }),
  onChain: z.object({
    toolId: z.number().int(),
    creator: z.string(),
    metadataURI: z.string(),
    manifestHash: z.string(),
    accessPredicate: z.string(),
    metadataMatches: z.boolean(),
    hashMatches: z.boolean(),
    toolPassCollectionConfigured: z.boolean(),
    collections: z.array(z.string()),
  }).nullable(),
  endpointProbe: z.object({
    attempted: z.boolean(),
    status: z.number().int().nullable(),
    paymentRequired: z.boolean(),
    requirementCount: z.number().int(),
    networks: z.array(z.string()),
    payTo: z.array(z.string()),
    latencyMs: z.number().int().nullable(),
    error: z.string().nullable(),
  }),
  evidence: z.object({
    rpcUrlsTried: z.array(z.string()),
    registryCall: z.string(),
    predicateCall: z.string(),
    manifestBytes: z.number().int(),
    manifestUrlCanonical: z.boolean(),
    manifestTextCanonical: z.boolean(),
    toolPassCollection: z.string(),
    endpointCanonical: z.boolean(),
    creatorAuthoritative: z.boolean(),
  }),
});

export const tool = {
  slug: "tool-receipt-check",
  version: "1.0.0",
  displayName: "Tool Receipt Check",
  description:
    "Preflight a tool before another agent trusts or pays it. Fetches a live ERC-8257 ai-tool manifest, validates it with @opensea/tool-sdk, computes the manifest hash, compares it to Base ToolRegistry state, checks the Tool Pass predicate collection when present, and probes the endpoint for live/payment status. Built for provenance, cadence, and failure-semantics checks before agent-to-tool spend.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "erc-8257", "registry", "manifest", "provenance", "x402", "preflight", "base"],

  inputs: {
    type: "object",
    properties: {
      slug: {
        type: "string",
        description: "Clawbots ai-tool slug. Builds https://www.clawbots.org/.well-known/ai-tool/<slug>.json.",
        pattern: "^[a-z0-9-]{3,80}$",
      },
      manifestUrl: {
        type: "string",
        description: "Explicit HTTPS ERC-8257 ai-tool manifest URL. Use this for non-clawbots tools.",
        maxLength: 500,
      },
      toolId: {
        type: "integer",
        description: "Optional Base ERC-8257 ToolRegistry id. If omitted, the checker uses manifest.onChain.toolId when present.",
        minimum: 1,
      },
      probeEndpoint: {
        type: "boolean",
        default: true,
        description: "POST {} to the manifest endpoint and summarize status/x402 requirements. Disable for endpoints where a probe would be inappropriate.",
      },
      timeoutMs: {
        type: "integer",
        minimum: 2000,
        maximum: 12000,
        default: 8000,
        description: "Per-network-call timeout in milliseconds.",
      },
    },
    additionalProperties: false,
    anyOf: [{ required: ["slug"] }, { required: ["manifestUrl"] }],
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      slug: { type: ["string", "null"] },
      manifestUrl: { type: "string" },
      endpoint: { type: ["string", "null"] },
      chain: { type: "string" },
      registry: { type: "string" },
      fetchedAt: { type: "string", format: "date-time" },
      verdict: { type: "string", enum: ["pass", "warn", "fail"], description: "pass when manifest, registry hash, predicate collection, and endpoint probe all check out; warn/fail otherwise." },
      problems: { type: "array", items: { type: "string" } },
      manifest: { type: "object", description: "Live manifest status, SDK validity, and computed hash." },
      onChain: { type: ["object", "null"], description: "Base ToolRegistry config and equality checks, if a toolId was available." },
      endpointProbe: { type: "object", description: "Unauthenticated POST {} probe summary." },
      evidence: { type: "object", description: "RPCs, registry calls, canonical URL/text checks, endpoint canonicality, creator authority, and bytes used for the receipt." },
    },
    required: ["slug", "manifestUrl", "endpoint", "chain", "registry", "fetchedAt", "verdict", "problems", "manifest", "onChain", "endpointProbe", "evidence"],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-8257 manifest, registry, predicate, and endpoint receipt check.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 20 }, perWallet: { rpm: 200 } },
  cache: {
    keyFields: ["slug", "manifestUrl", "toolId", "probeEndpoint"],
    ttlMs: 120_000,
    cdnMaxAge: 120,
    cdnSMaxAge: 120,
    swrSec: 300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 294 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return checkToolReceipt(input);
}
