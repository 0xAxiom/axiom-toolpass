import assert from "node:assert/strict";
import { guardX402Cost } from "../tools/base/x402-cost-guard/lib.mjs";

const base = {
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  maxAmountRequired: "10000",
};

const credentialed = guardX402Cost({
  accepts: [{ ...base, resource: "https://user:pass@www.clawbots.org/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(credentialed.decision, "deny");
assert.equal(credentialed.evidence.resourceCredentialBindings, 1);
assert.equal(credentialed.evidence.signerSafety.mayInvokeSigner, false);
assert.equal(credentialed.evidence.signerSafety.noSignerCalledOnDenyOrReview, true);
assert.equal(credentialed.actionPlan.signerSafety.noSignerCalledOnDenyOrReview, true);
assert.match(credentialed.warnings.join(" | "), /userinfo-bearing resources/);

const clean = guardX402Cost({
  accepts: [{ ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(clean.evidence.resourceCredentialBindings, 0);
assert.equal(clean.evidence.signerSafety.signerCalled, false);
assert.equal(clean.evidence.signerSafety.paymentSubmitted, false);
assert.equal(clean.evidence.signerSafety.noSignerCalledOnDenyOrReview, false);
assert.equal(clean.actionPlan.signerSafety.noSignerCalledOnDenyOrReview, false);

const bound = guardX402Cost({
  accepts: [{ ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
  expectedPayTo: base.payTo,
  expectedResourceHost: "www.clawbots.org",
});
assert.equal(bound.decision, "allow");
const driftedBinding = guardX402Cost({
  accepts: [{ ...base, resource: "https://evil.example/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
  expectedPayTo: base.payTo,
  expectedResourceHost: "www.clawbots.org",
});
assert.notEqual(driftedBinding.decision, "allow");
assert.match(driftedBinding.warnings.join(" | "), /expectedResourceHost/);

const methodDrift = guardX402Cost({
  accepts: [
    { ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle", method: "POST" },
    { ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle", httpMethod: "GET" },
  ],
  maxUsdc: 0.05,
});
assert.notEqual(methodDrift.decision, "allow");
assert.equal(methodDrift.evidence.resourceMethodDrift, true);
assert.deepEqual(methodDrift.evidence.resourceMethods, ["POST", "GET"]);
assert.match(methodDrift.warnings.join(" | "), /multiple resource methods/);

const methodAlias = guardX402Cost({
  accepts: [{ ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle", httpMethod: "POST" }],
  maxUsdc: 0.05,
});
assert.equal(methodAlias.decision, "allow");
assert.deepEqual(methodAlias.evidence.resourceMethods, ["POST"]);

assert.throws(
  () => guardX402Cost({ accepts: [base], expectedPayTo: "not-an-address" }),
  /expectedPayTo must be a 0x-prefixed EVM address/,
);
assert.throws(
  () => guardX402Cost({ accepts: [base], expectedResourceHost: "https://www.clawbots.org/path" }),
  /expectedResourceHost must be a hostname/,
);
const missingPayToOptIn = guardX402Cost({
  accepts: [{ ...base, payTo: undefined, resource: "https://www.clawbots.org/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
  allowMissingPayTo: true,
});
assert.equal(missingPayToOptIn.decision, "allow");
assert.equal(missingPayToOptIn.allowed, true);
assert.equal(missingPayToOptIn.evidence.allowMissingPayTo, true);
assert.equal(missingPayToOptIn.evidence.recipientCount, 0);

const nonDefaultPort = guardX402Cost({
  accepts: [{ ...base, resource: "https://www.clawbots.org:8443/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(nonDefaultPort.decision, "deny");
assert.equal(nonDefaultPort.requirements[0].resourcePort, 8443);
assert.equal(nonDefaultPort.requirements[0].resourcePortOk, false);
assert.match(nonDefaultPort.warnings.join(" | "), /non-default HTTPS port/);

const explicitHttpsPort = guardX402Cost({
  accepts: [{ ...base, resource: "https://www.clawbots.org:443/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(explicitHttpsPort.decision, "allow");
assert.equal(explicitHttpsPort.requirements[0].resourcePort, 443);
assert.equal(explicitHttpsPort.requirements[0].resourcePortOk, true);

const httpPort443 = guardX402Cost({
  accepts: [{ ...base, resource: "http://www.clawbots.org:443/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(httpPort443.decision, "deny");
assert.equal(httpPort443.requirements[0].resourcePort, 443);
assert.equal(httpPort443.requirements[0].resourcePortOk, false);
assert.match(httpPort443.warnings.join(" | "), /not HTTPS/);

console.log("x402-cost-guard resource port/protocol regression: pass");
