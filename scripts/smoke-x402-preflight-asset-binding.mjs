import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
const challenge = {
  x402Version: 2,
  accepts: [{
    scheme: "exact",
    network: "eip155:8453",
    asset: "0x0000000000000000000000000000000000000001",
    payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
    maxAmountRequired: "10000",
    resource: "https://example.com/asset-check",
  }],
};
const encoded = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");

try {
  globalThis.fetch = async () => new Response(JSON.stringify(challenge), {
    status: 402,
    headers: {
      "content-type": "application/json",
      "payment-required": encoded,
      "x-payment-required": encoded,
      "x-402-version": "2",
    },
  });

  const result = await preflightX402({
    url: "https://example.com/asset-check",
    method: "GET",
    expected: {
      maxUsdc: 0.02,
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      resource: "https://example.com/asset-check",
    },
  });
  assert.equal(result.callerChecks.verdict, "fail");
  assert.equal(result.callerChecks.mayInvokeSigner, false);
  assert.match(result.callerChecks.failures.join(" | "), /not Base USDC/);
  assert.match(result.warnings.join(" | "), /non-Base-USDC asset/);
  console.log("x402 preflight Base-USDC asset binding regression: pass");
} finally {
  globalThis.fetch = originalFetch;
}
