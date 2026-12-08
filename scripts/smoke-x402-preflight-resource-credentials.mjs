import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
const challenge = {
  x402Version: 2,
  accepts: [{
    scheme: "exact",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
    maxAmountRequired: "10000",
    resource: "https://user:pass@example.com/api/paid",
  }],
};

const encodedChallenge = Buffer.from(JSON.stringify(challenge)).toString("base64");
globalThis.fetch = async () => new Response(JSON.stringify(challenge), {
  status: 402,
  headers: {
    "content-type": "application/json",
    "payment-required": encodedChallenge,
    "x-payment-required": encodedChallenge,
    "x-402-version": "2",
  },
});

try {
  const result = await preflightX402({ url: "https://example.com/api/paid", method: "GET", expected: {} });
  assert.equal(result.evidence.resourceCredentialBindings, 1);
  assert.match(result.warnings.join(" | "), /userinfo-bearing resources/);
  assert.equal(result.callerChecks.mayInvokeSigner, false);
  assert.match(result.callerChecks.failures.join(" | "), /URL credentials/);
  console.log("x402 preflight resource-userinfo payment binding: pass");
} finally {
  globalThis.fetch = originalFetch;
}
