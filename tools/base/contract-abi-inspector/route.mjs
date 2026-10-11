/**
 * contract-abi-inspector — route adapter.
 *
 * Returns verified contract metadata and ABI shape for any Base contract via
 * Blockscout. Useful for agents deciding whether a contract has verified
 * source, proxy indirection, write/payable methods, and enough ABI detail to
 * call safely before spending or executing.
 */

import { z } from "zod";
import { inspectContractAbi } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/contract-abi-inspector";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char Base contract address"),
  includeAbi: z.preprocess(
    v => v === true || v === "true" || v === "1",
    z.boolean().default(false),
  ),
}).strict();

const namedAddressSchema = z.object({
  address: z.string(),
  name: z.string().nullable(),
});

const outputsZod = z.object({
  address: z.string(),
  chain: z.literal("base"),
  fetchedAt: z.string(),
  blockscoutUrl: z.string(),
  name: z.string().nullable(),
  language: z.string().nullable(),
  compilerVersion: z.string().nullable(),
  evmVersion: z.string().nullable(),
  optimizationEnabled: z.boolean().nullable(),
  optimizationRuns: z.number().nullable(),
  licenseType: z.string().nullable(),
  verifiedAt: z.string().nullable(),
  verification: z.object({
    isVerified: z.boolean(),
    isFullyVerified: z.boolean(),
    isPartiallyVerified: z.boolean(),
    viaSourcify: z.boolean(),
    viaVerifierAlliance: z.boolean(),
    viaEthBytecodeDb: z.boolean(),
    certified: z.boolean(),
    changedBytecode: z.boolean(),
  }),
  proxy: z.object({
    type: z.string().nullable(),
    implementations: z.array(namedAddressSchema),
    verifiedTwinAddress: z.string().nullable(),
  }),
  abi: z.object({
    available: z.boolean(),
    entries: z.number().int(),
    functions: z.number().int(),
    readFunctions: z.number().int(),
    writeFunctions: z.number().int(),
    payableFunctions: z.number().int(),
    events: z.number().int(),
    errors: z.number().int(),
    constructors: z.number().int(),
    fallbackHandlers: z.number().int(),
    sampleReadFunctions: z.array(z.string()),
    sampleWriteFunctions: z.array(z.string()),
    sampleEvents: z.array(z.string()),
    raw: z.array(z.any()).nullable(),
  }),
  source: z.object({
    filePath: z.string().nullable(),
    hasSourceCode: z.boolean(),
    additionalSources: z.number().int(),
    sourcifyRepoUrl: z.string().nullable(),
  }),
  riskFlags: z.array(z.string()),
  evidence: z.array(z.string()),
});

export const tool = {
  slug: "contract-abi-inspector",
  version: "1.0.0",
  displayName: "Contract ABI Inspector",
  description:
    "Inspect a Base contract before an agent calls it. Returns verified-source status, compiler metadata, proxy implementation hints, ABI counts, sample read/write/event signatures, payable/write-method flags, and Blockscout evidence. Powered by Blockscout. 5min cache. $0.02 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "contract", "abi", "verification", "blockscout", "preflight", "proxy"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Contract address on Base (0x...).",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
      includeAbi: {
        type: "boolean",
        description: "If true, include the raw ABI array. Defaults false to keep responses compact.",
        default: false,
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address: { type: "string", description: "Normalized Base contract address." },
      chain: { type: "string", description: "Always 'base'." },
      fetchedAt: { type: "string", format: "date-time" },
      blockscoutUrl: { type: "string", description: "Human-readable Blockscout contract tab." },
      name: { type: ["string", "null"], description: "Verified contract name, if available." },
      language: { type: ["string", "null"], description: "Source language reported by Blockscout." },
      compilerVersion: { type: ["string", "null"], description: "Compiler version, if verified." },
      evmVersion: { type: ["string", "null"], description: "EVM version, if reported." },
      optimizationEnabled: { type: ["boolean", "null"], description: "Whether optimizer was enabled." },
      optimizationRuns: { type: ["number", "null"], description: "Optimizer runs, if reported." },
      licenseType: { type: ["string", "null"], description: "Source license type." },
      verifiedAt: { type: ["string", "null"], description: "Verification timestamp." },
      verification: { type: "object", description: "Verification booleans from Blockscout." },
      proxy: { type: "object", description: "Proxy type and implementation hints, if Blockscout reports them." },
      abi: { type: "object", description: "ABI availability, counts, sample signatures, and optional raw ABI." },
      source: { type: "object", description: "Source-code evidence fields." },
      riskFlags: { type: "array", items: { type: "string" }, description: "Compact caution flags for agents." },
      evidence: { type: "array", items: { type: "string" }, description: "Upstream URLs used for this lookup." },
    },
    required: [
      "address", "chain", "fetchedAt", "blockscoutUrl", "name", "language",
      "compilerVersion", "evmVersion", "optimizationEnabled", "optimizationRuns",
      "licenseType", "verifiedAt", "verification", "proxy", "abi", "source",
      "riskFlags", "evidence",
    ],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-contract Base ABI and verification preflight lookup",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields: ["address", "includeAbi"],
    ttlMs: 300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 277 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return inspectContractAbi(input.address, { includeAbi: input.includeAbi });
}
