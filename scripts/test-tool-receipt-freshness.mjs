import assert from "node:assert/strict";
import { manifestFreshnessProblems } from "../tools/agent/tool-receipt-check/freshness.mjs";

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

assert.deepEqual(manifestFreshnessProblems({
  initial: stable,
  recheck: { ...stable, ok: false, json: null },
  initialHash: "0x" + "1".repeat(64),
  recheckHash: "0x" + "1".repeat(64),
}), [
  "payment-time manifest re-fetch was not a valid 2xx JSON response",
]);

assert.deepEqual(manifestFreshnessProblems({
  initial: { ...stable, bodySha256: undefined },
  recheck: { ...stable, bodySha256: undefined },
  initialHash: null,
  recheckHash: null,
}), [
  "payment-time manifest bytes fingerprint missing",
  "payment-time manifest hash fingerprint missing",
]);

assert.deepEqual(manifestFreshnessProblems({
  initial: stable,
  recheck: { ...stable, status: 503 },
  initialHash: "0x" + "1".repeat(64),
  recheckHash: "0x" + "1".repeat(64),
}), [
  "manifest HTTP status changed between trust and payment-time re-fetch",
]);

console.log("tool-receipt-check payment-time freshness regression: pass");