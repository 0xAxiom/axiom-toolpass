import assert from "node:assert/strict";
import { evaluateCallerExpectations } from "../tools/base/x402-preflight/lib.mjs";

const payTo = "0xef2cc7d15d3421629f93ffa39727f14179f31c75";
const requirement = {
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo,
  maxAmountRequired: "10000",
  resource: "https://www.clawbots.org/api/tools/gas-oracle",
};
const url = new URL(requirement.resource);
const complete = {
  maxUsdc: 0.02,
  network: "eip155:8453",
  payTo,
  resourceHost: "www.clawbots.org",
  resourcePath: "/api/tools/gas-oracle",
};

const allowed = evaluateCallerExpectations(complete, [requirement], url);
assert.equal(allowed.verdict, "pass");
assert.equal(allowed.mayInvokeSigner, true);

const missingNetwork = evaluateCallerExpectations({ ...complete, network: undefined }, [requirement], url);
assert.equal(missingNetwork.verdict, "review");
assert.equal(missingNetwork.mayInvokeSigner, false);
assert.match(missingNetwork.warnings.join(" | "), /expected\.network is required/);

console.log("x402 preflight explicit network binding: pass");