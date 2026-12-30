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

const oversizedAtomicAmount = guardX402Cost({
  accepts: [{ ...base, maxAmountRequired: "9007199254740992", resource: "https://www.clawbots.org/api/tools/gas-oracle" }],
  maxUsdc: 0.05,
});
assert.equal(oversizedAtomicAmount.decision, "deny");
assert.equal(oversizedAtomicAmount.requirements[0].usdc, null);
assert.match(oversizedAtomicAmount.warnings.join(" | "), /invalid atomic USDC amounts/);

for (const invalidMaxUsdc of [Number.NaN, Number.POSITIVE_INFINITY, -0.01]) {
  assert.throws(
    () => guardX402Cost({ accepts: [{ ...base, resource: "https://www.clawbots.org/api/tools/gas-oracle" }], maxUsdc: invalidMaxUsdc }),
    error => error?.code === "bad_input" && /finite non-negative number/.test(error.message),
    `expected invalid maxUsdc rejection for ${String(invalidMaxUsdc)}`,
  );
}

console.log("x402-cost-guard resource port/protocol regression: pass");
