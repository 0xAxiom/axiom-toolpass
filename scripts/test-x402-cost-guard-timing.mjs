import assert from "node:assert/strict";
import { guardX402Cost } from "../tools/base/x402-cost-guard/lib.mjs";

const base = {
  scheme: "exact",
  network: "eip155:8453",
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  maxAmountRequired: "10000",
  resource: "https://www.clawbots.org/api/tools/gas-oracle",
};

const expired = guardX402Cost({ accepts: [{ ...base, expiresAt: "2020-01-01T00:00:00Z" }] });
assert.equal(expired.decision, "deny");
assert.equal(expired.timing.expiredCount, 1);
assert.match(expired.warnings.join(" | "), /expired/);

const future = guardX402Cost({ accepts: [{ ...base, validAfter: "2999-01-01T00:00:00Z" }] });
assert.equal(future.decision, "deny");
assert.equal(future.timing.notYetValidCount, 1);
assert.match(future.warnings.join(" | "), /not valid yet/);

const mixedProtocol = guardX402Cost({ accepts: [
  base,
  { ...base, resource: "http://www.clawbots.org/api/tools/gas-oracle" },
] });
assert.notEqual(mixedProtocol.decision, "allow");
assert.match(mixedProtocol.warnings.join(" | "), /multiple resource protocols|not HTTPS/);

const credentialedAlternative = guardX402Cost({ accepts: [
  base,
  { ...base, resource: "https://user:pass@www.clawbots.org/api/tools/gas-oracle" },
] });
assert.notEqual(credentialedAlternative.decision, "allow");
assert.match(credentialedAlternative.warnings.join(" | "), /URL credentials/);

console.log("x402-cost-guard timing regression: pass");
