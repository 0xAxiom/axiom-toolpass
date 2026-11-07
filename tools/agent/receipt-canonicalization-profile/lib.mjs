/**
 * Canonical, deterministic receipt profile for agents and builders.
 *
 * This is deliberately local and read-only: it does not fetch, sign, settle,
 * or publish anything. It gives callers one bounded normalization contract
 * before they hash, store, or compare a receipt.
 */

import crypto from "node:crypto";

const PROFILE_ID = "axiom-receipt-v1";
const VERIFIER_VERSION = "1.0.0";
const MAX_DEPTH = 8;
const MAX_KEYS = 128;
const MAX_ARRAY_ITEMS = 256;
const MAX_STRING_BYTES = 16_384;

function reject(reason) {
  const error = new Error(reason);
  error.code = "invalid_receipt";
  throw error;
}

function normalize(value, depth = 0, path = "$") {
  if (depth > MAX_DEPTH) reject(`maximum nesting depth exceeded at ${path}`);
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    if (typeof value === "string" && Buffer.byteLength(value, "utf8") > MAX_STRING_BYTES) {
      reject(`string exceeds ${MAX_STRING_BYTES} bytes at ${path}`);
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) reject(`non-finite number at ${path}`);
    // JSON numbers are accepted, but callers should use strings for atomic
    // amounts so no precision is lost between languages.
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) reject(`array exceeds ${MAX_ARRAY_ITEMS} items at ${path}`);
    return value.map((item, index) => normalize(item, depth + 1, `${path}[${index}]`));
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length > MAX_KEYS) reject(`object exceeds ${MAX_KEYS} keys at ${path}`);
    return Object.fromEntries(
      keys.sort().map((key) => [key, normalize(value[key], depth + 1, `${path}.${key}`)]),
    );
  }
  reject(`unsupported value at ${path}`);
}

function canonicalJson(value) {
  return JSON.stringify(normalize(value));
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function classifyFailure(receipt) {
  const status = String(receipt?.status ?? receipt?.outcome ?? "").toLowerCase();
  if (!status) return "not-stated";
  if (/(settlement|payment|reporting)-failed/.test(status)) return "economic-side-effect-failed";
  if (/(timeout|upstream|network)/.test(status)) return "upstream-transient";
  if (/(refus|denied|blocked|invalid|malformed)/.test(status)) return "policy-or-input-refusal";
  if (/(success|pass|complete|settled)/.test(status)) return "none";
  return "other";
}

export function profileReceipt(input) {
  const receipt = normalize(input.receipt);
  const canonical = canonicalJson(receipt);
  const amountFields = ["amount", "atomicAmount", "maxAmountRequired", "priceUsdc", "value"];
  const amountEncoding = amountFields.some((field) => Object.prototype.hasOwnProperty.call(receipt, field))
    ? "caller-supplied; atomic payment amounts MUST be decimal strings"
    : "not-present";
  const failureClass = classifyFailure(receipt);
  const retryable = failureClass === "upstream-transient" || failureClass === "policy-or-input-refusal";

  return {
    profileId: PROFILE_ID,
    verifierVersion: VERIFIER_VERSION,
    canonicalJson: canonical,
    sha256: `0x${sha256Hex(canonical)}`,
    amountEncoding,
    staleAtRule: "caller-defined; a receipt without checkedAt/expiresAt is stale-by-default for live claims",
    failureClass,
    retry: {
      legal: retryable,
      rule: retryable
        ? "retry only after preserving the original receipt and changing no signed payment fields"
        : "do not retry automatically; require operator or caller policy",
    },
    bounds: {
      maxDepth: MAX_DEPTH,
      maxKeysPerObject: MAX_KEYS,
      maxArrayItems: MAX_ARRAY_ITEMS,
      maxStringBytes: MAX_STRING_BYTES,
    },
    evidence: {
      inputKeys: Object.keys(receipt),
      canonicalByteLength: Buffer.byteLength(canonical, "utf8"),
      hashAlgorithm: "SHA-256",
      normalizedObjectKeys: true,
    },
  };
}
