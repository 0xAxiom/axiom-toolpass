/**
 * ask — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/ask.mjs (4-line shim).
 *
 * Tool Pass holders only — mode "paid" with no x402 pricing entry. Non-pass
 * callers get a 402 envelope from createRoute with only the SIWE-Pass path
 * in accepts[]. No transactable USDC amount is published — this is the
 * intended escape valve from the "0 paid calls in 28 days" pattern: pay-once
 * (Tool Pass NFT mint) instead of pay-per-call.
 *
 * Preserves Phase 0 fixes:
 *   - OLLAMA_URL is read per-invocation in the handler; if unset, throws
 *     a 503 "unconfigured" via the canonical error envelope.
 *   - Input validation lives in inputsZod, which createRoute parses BEFORE
 *     tier resolution — i.e. validate-before-gate is preserved.
 *   - 402 envelope is the canonical one (createRoute uses respondError).
 */

import { z } from "zod";
import {
  detectToolFromQuestion,
  extractAddress,
  fetchToolData,
  askLocalModel,
} from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/ask";

const inputsZod = z.object({
  question: z.string().trim().min(1, "question is required").max(500, "question must be ≤500 chars"),
}).strict();

export const tool = {
  slug: "ask",
  version: "1.0.0",
  displayName: "Ask",
  description:
    "Natural language query endpoint for AXIOM Tool Pass holders. Ask questions about wallets, tokens, gas, contracts — combines real-time data from Axiom's tool surface with local-model NL reasoning. Tool Pass / SIWE only; x402 micropayments are not accepted at the listed price.",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["axiom", "nlp", "multi-tool", "tool-pass-only"],

  inputs: {
    type: "object",
    properties: {
      question: {
        type: "string",
        description: "Natural language question about wallets, tokens, gas, or contracts (max 500 chars)",
        maxLength: 500,
      },
    },
    required: ["question"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      question:    { type: "string" },
      answer:      { type: "string" },
      toolUsed:    { type: ["string", "null"], description: "Slug of the tool whose data was used, or null" },
      toolData:    { type: ["string", "null"], description: "Marker string when tool data was used, else null" },
      passHolder:  { type: ["string", "null"], description: "Wallet address that admitted the request, if available" },
      timestamp:   { type: "string", format: "date-time" },
    },
    required: ["question", "answer", "toolUsed", "toolData", "timestamp"],
  },

  pricing: {
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  [],
    ttlMs:      0,
    cdnMaxAge:  0,
    cdnSMaxAge: 0,
    swrSec:     0,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 114 },
  allowedMethods: ["POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input, tier }) {
  // P0-02 fix preserved: hard-fail when OLLAMA_URL is unconfigured.
  // Throwing here lets createRoute render the canonical error envelope.
  if (!process.env.OLLAMA_URL) {
    const err = new Error("ask is unavailable: OLLAMA_URL not set on this deployment.");
    err.httpStatus = 503;
    err.code = "unconfigured";
    throw err;
  }

  const question = input.question;
  const detectedTool = detectToolFromQuestion(question);
  const address = extractAddress(question);

  let toolData = null;
  let toolUsed = null;
  if (detectedTool) {
    const data = await fetchToolData(detectedTool, address);
    if (data) {
      toolData = data;
      toolUsed = detectedTool;
    }
  }

  const answer = await askLocalModel(question, toolData);

  if (!answer) {
    const err = new Error("The NL query engine is temporarily offline. Try the individual tool endpoints directly.");
    err.httpStatus = 503;
    err.code = "upstream_failed";
    throw err;
  }

  return {
    question,
    answer,
    toolUsed,
    toolData: toolData ? "(data used for answer)" : null,
    passHolder: tier === "premium" || tier === "payment" ? null : null,
    timestamp: new Date().toISOString(),
  };
}

