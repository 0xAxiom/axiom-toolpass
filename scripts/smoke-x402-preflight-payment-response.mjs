import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  const encoded = Buffer.from(JSON.stringify({ status: "settled", transaction: "0xabc", network: "base" }), "utf8").toString("base64url");
  globalThis.fetch = async () => new Response(JSON.stringify({ x402Version: 2, accepts: [] }), {
    status: 200,
    headers: { "content-type": "application/json", "payment-response": encoded },
  });
  const result = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.deepEqual(result.evidence.paymentResponse, {
    present: true,
    parseable: true,
    raw: null,
    payload: {
      success: true,
      status: "settled",
      paymentFlow: "settled",
      transaction: "0xabc",
      network: "eip155:8453",
      error: null,
      rawKeys: ["network", "status", "transaction"],
    },
  });

  assert.equal(result.evidence.paymentResponse.payload.paymentFlow, "settled");

  const pendingEncoded = Buffer.from(JSON.stringify({ status: "settlement_pending", transaction: "0xpending", network: "eip155:8453" }), "utf8").toString("base64url");
  globalThis.fetch = async () => new Response("pending", { status: 202, headers: { "payment-response": pendingEncoded } });
  const pending = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(pending.evidence.paymentResponse.payload.paymentFlow, "settlement_pending");

  const failedEncoded = Buffer.from(JSON.stringify({ success: false, status: "rejected", error: "invalid_payment" }), "utf8").toString("base64url");
  globalThis.fetch = async () => new Response("failed", { status: 402, headers: { "payment-response": failedEncoded } });
  const failed = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(failed.evidence.paymentResponse.payload.paymentFlow, "failed");

  globalThis.fetch = async () => new Response("ok", { status: 200, headers: { "payment-response": "not-json" } });
  const malformed = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(malformed.evidence.paymentResponse.present, true);
  assert.equal(malformed.evidence.paymentResponse.parseable, false);
  assert.equal(malformed.evidence.paymentResponse.payload, null);
  console.log("x402 payment-response settlement evidence: pass");
} finally {
  globalThis.fetch = originalFetch;
}
