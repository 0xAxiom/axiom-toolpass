/**
 * mcp-first-call-card — route adapter.
 *
 * Turns a public MCP Server Card into the cold-arrival receipt an agent needs:
 * endpoint, transport, capabilities, auth/payment hints, first safe initialize
 * request, optional initialize probe, and legibility gaps.
 */

import { z } from "zod";
import { buildMcpFirstCallCard } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/mcp-first-call-card";

const inputsZod = z.object({
  origin: z.string().trim().url().max(300).optional().describe("Public HTTPS origin. The tool fetches <origin>/.well-known/mcp.json."),
  cardUrl: z.string().trim().url().max(500).optional().describe("Explicit public HTTPS MCP Server Card URL."),
  probeInitialize: z.preprocess(
    (v) => (typeof v === "string" ? v !== "false" : v ?? true),
    z.boolean().default(true),
  ),
  timeoutMs: z.preprocess(
    (v) => (v == null || v === "" ? 8_000 : typeof v === "string" ? Number(v) : v),
    z.number().int().min(1_000).max(12_000).default(8_000),
  ),
}).strict().refine((v) => Boolean(v.origin || v.cardUrl), {
  message: "provide either origin or cardUrl",
  path: ["origin"],
});

const nullableString = z.string().nullable();
const firstSafeCallZod = z.object({
  method: z.literal("POST"),
  url: nullableString,
  headers: z.record(z.string()),
  body: z.record(z.any()),
  note: z.string(),
});

const outputsZod = z.object({
  cardUrl: z.string(),
  fetchedAt: z.string(),
  verdict: z.enum(["ready", "partial", "blocked"]),
  problems: z.array(z.string()),
  server: z.object({
    name: nullableString,
    title: nullableString,
    version: nullableString,
    description: nullableString,
    schemaVersion: nullableString,
    protocolVersion: nullableString,
  }),
  endpoint: nullableString,
  transport: z.object({
    type: nullableString,
    endpoint: nullableString,
  }),
  capabilities: z.array(z.string()),
  counts: z.object({
    tools: z.number().int(),
    resources: z.number().int(),
    prompts: z.number().int(),
  }),
  samples: z.object({
    tools: z.array(z.string()),
    resources: z.array(z.string()),
    prompts: z.array(z.string()),
  }),
  authPayment: z.object({
    mentionsX402: z.boolean(),
    mentionsToolPass: z.boolean(),
    mentionsApiKey: z.boolean(),
    declaredSecurityKeys: z.array(z.string()),
  }),
  firstSafeCall: firstSafeCallZod,
  initializeProbe: z.object({
    attempted: z.boolean(),
    status: z.number().int().nullable(),
    ok: z.boolean(),
    jsonrpc: z.boolean(),
    protocolVersion: nullableString,
    serverName: nullableString,
    error: nullableString,
    latencyMs: z.number().int().nullable(),
  }),
  evidence: z.object({
    cardStatus: z.number().int(),
    cardContentType: nullableString,
    cardBytes: z.number().int(),
    cardLatencyMs: z.number().int(),
    redirected: z.boolean(),
    location: nullableString,
    dnsChecked: z.boolean(),
    bodyLimitBytes: z.number().int(),
  }),
});

export const tool = {
  slug: "mcp-first-call-card",
  version: "1.0.0",
  displayName: "MCP First Call Card",
  description:
    "Inspect a public MCP Server Card before an agent connects. Fetches /.well-known/mcp.json, extracts endpoint, transport, capabilities, tool/resource/prompt counts, auth/payment hints, and returns the first safe initialize request plus an optional live initialize probe. Built for cold-agent onboarding, first-call affordances, and payment/refusal legibility. HTTPS-only with DNS/private-network SSRF guards.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["mcp", "agent", "server-card", "first-call", "preflight", "x402", "onboarding"],

  inputs: {
    type: "object",
    properties: {
      origin: {
        type: "string",
        description: "Public HTTPS origin. The tool fetches <origin>/.well-known/mcp.json. Private hosts and IP literals are rejected.",
        maxLength: 300,
      },
      cardUrl: {
        type: "string",
        description: "Explicit public HTTPS MCP Server Card URL. Private hosts and IP literals are rejected.",
        maxLength: 500,
      },
      probeInitialize: {
        type: "boolean",
        default: true,
        description: "If true, POST a safe MCP initialize request to the card endpoint. It does not invoke tools or send secrets.",
      },
      timeoutMs: {
        type: "integer",
        minimum: 1000,
        maximum: 12000,
        default: 8000,
        description: "Per-network-call timeout in milliseconds.",
      },
    },
    additionalProperties: false,
    anyOf: [{ required: ["origin"] }, { required: ["cardUrl"] }],
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      cardUrl: { type: "string", description: "Fetched MCP Server Card URL." },
      fetchedAt: { type: "string", format: "date-time" },
      verdict: { type: "string", enum: ["ready", "partial", "blocked"], description: "ready when card shape and initialize probe are usable; partial/blocked identify legibility gaps." },
      problems: { type: "array", items: { type: "string" } },
      server: { type: "object", description: "Server name/title/version/schema/protocol summary." },
      endpoint: { type: ["string", "null"], description: "Absolute MCP endpoint derived from the card." },
      transport: { type: "object", description: "Transport type and declared endpoint." },
      capabilities: { type: "array", items: { type: "string" }, description: "Declared top-level MCP capabilities." },
      counts: { type: "object", description: "Counts of listed tools/resources/prompts in the card." },
      samples: { type: "object", description: "First listed tools/resources/prompts, bounded for context." },
      authPayment: { type: "object", description: "Cheap hints for x402, Tool Pass/SIWE/EIP-3009, API key, or declared security scheme language." },
      firstSafeCall: { type: "object", description: "Copyable initialize request that should not spend, mutate, or leak secrets." },
      initializeProbe: { type: "object", description: "Live response summary for the safe initialize probe, if enabled." },
      evidence: { type: "object", description: "Fetch status, bytes, latency, and SSRF guard evidence." },
    },
    required: ["cardUrl", "fetchedAt", "verdict", "problems", "server", "endpoint", "transport", "capabilities", "counts", "samples", "authPayment", "firstSafeCall", "initializeProbe", "evidence"],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "MCP Server Card first-call and initialize preflight receipt.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 20 }, perWallet: { rpm: 200 } },
  cache: {
    keyFields: ["origin", "cardUrl", "probeInitialize"],
    ttlMs: 120_000,
    cdnMaxAge: 120,
    cdnSMaxAge: 120,
    swrSec: 300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 307 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return buildMcpFirstCallCard(input);
}
