import assert from "node:assert/strict";
import { manifestFreshnessProblems } from "../tools/agent/tool-receipt-check/lib.mjs";

const stable = {
  status: 200,
  ok: true,
  json: { name: "stable" },
  bodySha256: "a".repeat(64),
};

assert.deepEqual(manifestFreshnessProblems({
  initial: stable,
  recheck: { ...stable },
  initialHash: "0x" + "1".repeat(64),
  recheckHash: "0x" + "1".repeat(64),
}), []);

assert.deepEqual(manifestFreshnessProblems({
  initial: stable,
  recheck: { ...stable, bodySha256: "b".repeat(64) },
  initialHash: "0x" + "1".repeat(64),
  recheckHash: "0x" + "2".repeat(64),
}), [
  "served manifest bytes changed between trust and payment-time re-fetch",
  "manifest hash changed between trust and payment-time re-fetch",
]);

assert.deepEqual(manifestFreshnessProblems({ initial: stable, recheck: null }), [
  "payment-time manifest re-fetch failed",
]);

console.log("tool-receipt-check payment-time freshness regression: pass");