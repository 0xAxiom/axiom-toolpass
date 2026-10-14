/**
 * agent-directory — route adapter.
 *
 * Paginated Base registry directory for agents/builders that need machine-
 * checkable tool identities before paying, calling, or trusting an endpoint.
 */

import { z } from "zod";
import { listAgentDirectory } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/agent-directory";

function normalizeOriginInput(value) {
  if (value == null || value === "") return undefined;
  const raw = String(value).trim();
  try {
    return new URL(raw).origin;
  } catch {
    return raw.replace(/\/$/, "");
  }
}

const inputsZod = z.object({
  owner: z.preprocess(
    (v) => (v == null || v === "" ? undefined : String(v).trim().toLowerCase()),
    z.string().regex(/^0x[a-f0-9]{40}$/, "owner must be a Base address").optional(),
  ),
  origin: z.preprocess(
    normalizeOriginInput,
    z.string().url("origin must be a URL origin or URL on the target origin, e.g. https://www.clawbots.org").optional(),
  ),
  limit: z.preprocess(
    (v) => (v == null || v === "" ? 25 : typeof v === "string" ? Number(v) : v),
    z.number().int().min(1).max(50).default(25),
  ),
  offset: z.preprocess(
    (v) => (v == null || v === "" ? 0 : typeof v === "string" ? Number(v) : v),
    z.number().int().min(0).max(10000).default(0),
  ),
  includeManifest: z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : v == null ? false : v),
    z.boolean().default(false),
  ),
}).strict();

const toolEntrySchema = z.object({
  toolId: z.number().int(),
  creator: z.string(),
  metadataURI: z.string(),
  manifestHash: z.string(),
  accessPredicate: z.string(),
  slug: z.string().nullable(),
  origin: z.string().nullable(),
  isClawbotsTool: z.boolean(),
  manifest: z.any().optional().nullable(),
});

const outputsZod = z.object({
  chain: z.literal("base"),
  registry: z.string(),
  registryStandard: z.literal("ERC-8257"),
  fetchedAt: z.string(),
  totalRegistrySlots: z.number().int(),
  totalRegistered: z.number().int(),
  totalMatched: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
  nextOffset: z.number().int().nullable(),
  filters: z.object({
    owner: z.string().nullable(),
    origin: z.string().nullable(),
    includeManifest: z.boolean(),
  }),
  knownAgents: z.array(z.object({
    name: z.string(),
    standard: z.literal("ERC-8004"),
    chain: z.literal("base"),
    agentId: z.number().int(),
    registry: z.string(),
    metadataURI: z.string(),
    creator: z.string(),
  })),
  tools: z.array(toolEntrySchema),
  evidence: z.object({
    rpcUrlsTried: z.array(z.string()),
    toolRegistryCall: z.string(),
    manifestEnrichment: z.string(),
  }),
});

export const tool = {
  slug: "agent-directory",
  version: "1.0.0",
  displayName: "Agent Directory",
  description:
    "Paginated Base registry directory for machine-checkable agent tools. Reads ERC-8257 ToolRegistry configs, filters by creator/origin, optionally enriches returned rows with live manifests, and includes Axiom's ERC-8004 agent anchor so callers can connect tool identities to an agent registration receipt.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "registry", "erc-8257", "erc-8004", "base", "directory", "receipts"],

  inputs: {
    type: "object",
    properties: {
      owner: { type: "string", description: "Optional creator wallet filter (0x...)." },
      origin: { type: "string", description: "Optional origin filter. Accepts either an origin or any URL on that origin, e.g. https://www.clawbots.org or https://www.clawbots.org/api/tools/gas-oracle." },
      limit: { type: "integer", description: "Page size, 1-50. Default 25.", default: 25 },
      offset: { type: "integer", description: "Zero-based row offset. Default 0.", default: 0 },
      includeManifest: { type: "boolean", description: "Fetch live manifest summaries for returned rows only, including hashMatchesOnChain receipts against each ERC-8257 registry config. Default false.", default: false },
    },
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      chain: { type: "string", description: "Always base." },
      registry: { type: "string", description: "ERC-8257 ToolRegistry contract address on Base." },
      registryStandard: { type: "string", description: "Always ERC-8257." },
      fetchedAt: { type: "string", format: "date-time" },
      totalRegistrySlots: { type: "integer", description: "Raw toolCount() from the registry." },
      totalRegistered: { type: "integer", description: "Non-empty configs found." },
      totalMatched: { type: "integer", description: "Rows matching owner/origin filters before pagination." },
      limit: { type: "integer" },
      offset: { type: "integer" },
      nextOffset: { type: ["integer", "null"] },
      filters: { type: "object" },
      knownAgents: { type: "array", description: "Known ERC-8004 agent anchors related to this directory." },
      tools: { type: "array", description: "Paginated registered ERC-8257 tool configs." },
      evidence: { type: "object", description: "Calls and upstreams used to build the directory." },
    },
    required: ["chain", "registry", "registryStandard", "fetchedAt", "totalRegistrySlots", "totalRegistered", "totalMatched", "limit", "offset", "nextOffset", "filters", "knownAgents", "tools", "evidence"],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-8257 / ERC-8004 registry directory lookup",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },
  cache: {
    keyFields: ["owner", "origin", "limit", "offset", "includeManifest"],
    ttlMs: 300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  onChain: { toolId: 211 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return listAgentDirectory(input);
}
