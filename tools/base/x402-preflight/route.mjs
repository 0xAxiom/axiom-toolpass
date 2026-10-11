/**
 * x402-preflight — route adapter.
 *
 * Probe a public HTTPS endpoint and summarize the x402 payment requirements
 * before an agent attempts a paid call.
 */

import { z } from "zod";
import { preflightX402 } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/x402-preflight";

const expectedZod = z.object({
  maxUsdc: z.number().nonnegative().optional(),
  network: z.string().trim().max(40).optional(),
  payTo: z.string().trim().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  resource: z.string().trim().url().max(500).optional(),
  resourceHost: z.string().trim().max(255).optional(),
  resourcePath: z.string().trim().max(500).optional(),
}).strict().default({});

const inputsZod = z.object({
  url: z.string().trim().url().max(500),
  method: z.enum(["GET", "POST"]).default("POST"),
  body: z.record(z.any()).default({}),
  timeoutMs: z.number().int().min(1_000).max(12_000).default(8_000),
  expected: expectedZod,
}).strict();

export const tool = {
  slug: "x402-preflight",
  version: "1.0.0",
  displayName: "x402 Preflight",
  description:
    "Preflight a public HTTPS endpoint before spending. Probes with GET or POST, detects 402/x402 payment requirements, summarizes networks, schemes, payTo recipients, USDC price hints, retryability, Tool Pass auth clues, latency, and evidence, then compares caller expectations (maxUsdc, network, payTo, resource/resourceHost/resourcePath) before any signer is invoked. Blocks localhost/private/IP-literal targets to avoid SSRF. Built for agents deciding whether and how to pay a Base x402 endpoint.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["x402", "base", "payment", "preflight", "agent", "safety"],

  inputs: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "Public HTTPS endpoint URL to probe. Private hosts, localhost, and IP literals are rejected.",
        maxLength: 500,
      },
      method: {
        type: "string",
        enum: ["GET", "POST"],
        default: "POST",
        description: "Probe method. POST sends the supplied JSON body; GET sends no body.",
      },
      body: {
        type: "object",
        default: {},
        description: "JSON body for POST probes. Do not include secrets; custom headers are intentionally not supported.",
      },
      timeoutMs: {
        type: "integer",
        minimum: 1000,
        maximum: 12000,
        default: 8000,
        description: "Probe timeout in milliseconds.",
      },
      expected: {
        type: "object",
        default: {},
        description: "Caller-side expectations to check before any signer is invoked. The tool compares live x402 requirements against maxUsdc, network, payTo, resource, resourceHost, and resourcePath and returns callerChecks.mayInvokeSigner.",
        properties: {
          maxUsdc: { type: "number", minimum: 0, description: "Maximum acceptable USDC cost in decimal units." },
          network: { type: "string", description: "Expected network such as eip155:8453, base, or 8453." },
          payTo: { type: "string", description: "Expected recipient wallet address." },
          resource: { type: "string", description: "Expected exact x402 resource URL." },
          resourceHost: { type: "string", description: "Expected resource host when exact resource is not known." },
          resourcePath: { type: "string", description: "Expected resource path plus query when exact resource URL is not known." },
        },
        additionalProperties: false,
      },
    },
    required: ["url"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      url: { type: "string" },
      method: { type: "string" },
      status: { type: "integer" },
      ok: { type: "boolean" },
      paymentRequired: { type: "boolean" },
      contentType: { type: ["string", "null"] },
      x402Version: { type: ["string", "number", "null"] },
      acceptsToolPassAuth: { type: "boolean" },
      requirementCount: { type: "integer" },
      requirements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            scheme: { type: ["string", "null"] },
            network: { type: ["string", "null"] },
            asset: { type: ["string", "null"] },
            payTo: { type: ["string", "null"] },
            maxAmountRequired: { type: ["string", "null"] },
            resource: { type: ["string", "null"] },
            description: { type: ["string", "null"] },
            mimeType: { type: ["string", "null"] },
            outputSchema: { type: "boolean" },
            rawKeys: { type: "array", items: { type: "string" } },
          },
        },
      },
      cheapestUsdc: { type: ["number", "null"] },
      networks: { type: "array", items: { type: "string" } },
      schemes: { type: "array", items: { type: "string" } },
      payTo: { type: "array", items: { type: "string" } },
      retryable: { type: "boolean" },
      warnings: { type: "array", items: { type: "string" } },
      protocolChecks: {
        type: "object",
        description: "Strict x402 v2 wire-contract checks for the live 402 challenge before any signer retry.",
        properties: {
          verdict: { type: "string", enum: ["pass", "review", "fail"] },
          strictV2: { type: "boolean" },
          mayRetryWithPaymentSignature: { type: "boolean" },
          failures: { type: "array", items: { type: "string" } },
          warnings: { type: "array", items: { type: "string" } },
          requiredHeaders: {
            type: "object",
            properties: {
              paymentRequired: { type: "boolean" },
              xPaymentRequired: { type: "boolean" },
              x402Version: { type: "boolean" },
            },
          },
          requiredBody: {
            type: "object",
            properties: {
              topLevelX402Version: { type: ["number", "null"] },
              acceptsArray: { type: "boolean" },
              acceptsCount: { type: "integer" },
            },
          },
          note: { type: "string" },
        },
      },
      callerChecks: {
        type: "object",
        properties: {
          verdict: { type: "string", enum: ["pass", "review", "fail"] },
          mayInvokeSigner: { type: "boolean" },
          expected: {
            type: "object",
            properties: {
              maxUsdc: { type: ["number", "null"] },
              network: { type: ["string", "null"] },
              payTo: { type: ["string", "null"] },
              resource: { type: ["string", "null"] },
              resourceHost: { type: ["string", "null"] },
              resourcePath: { type: ["string", "null"] },
            },
          },
          matchingRequirementIndexes: { type: "array", items: { type: "integer" } },
          failures: { type: "array", items: { type: "string" } },
          warnings: { type: "array", items: { type: "string" } },
          note: { type: "string" },
        },
      },
      latencyMs: { type: "integer" },
      fetchedAt: { type: "string", format: "date-time" },
      evidence: {
        type: "object",
        properties: {
          responseStatus: { type: "integer" },
          headersSeen: { type: "array", items: { type: "string" } },
          bodyBytes: { type: "integer" },
          bodyJson: { type: "boolean" },
        },
      },
    },
    required: [
      "url", "method", "status", "ok", "paymentRequired", "contentType",
      "x402Version", "acceptsToolPassAuth", "requirementCount", "requirements",
      "cheapestUsdc", "networks", "schemes", "payTo", "retryable",
      "warnings", "protocolChecks", "callerChecks", "latencyMs", "fetchedAt", "evidence",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Preflight one public endpoint for x402 payment requirements.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },
  cache: {
    keyFields: ["url", "method", "body", "expected"],
    ttlMs: 120_000,
    cdnMaxAge: 120,
    cdnSMaxAge: 120,
    swrSec: 300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 249 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return preflightX402(input);
}
