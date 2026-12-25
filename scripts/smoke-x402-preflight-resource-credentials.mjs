import assert from "node:assert/strict";
import { evaluateCallerExpectations, normalizeRequirement } from "../tools/base/x402-preflight/lib.mjs";

const normalized = normalizeRequirement({
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  maxAmountRequired: "10000",
  resource: "https://user:pass@www.clawbots.org/api/tools/gas-oracle",
});

assert.equal(normalized.resourceCredentials, true);
const result = evaluateCallerExpectations({
  maxUsdc: 0.05,
  network: "eip155:8453",
  payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  resource: "https://user:pass@www.clawbots.org/api/tools/gas-oracle",
}, [normalized], new URL("https://www.clawbots.org/api/tools/gas-oracle"));

assert.equal(result.verdict, "fail");
assert.equal(result.mayInvokeSigner, false);
assert.match(result.failures.join(" | "), /userinfo-bearing resources/);

const clean = normalizeRequirement({
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  maxAmountRequired: "10000",
  resource: "https://www.clawbots.org/api/tools/gas-oracle",
});
assert.equal(clean.resourceCredentials, false);

console.log("x402-preflight resource-userinfo regression: pass");
