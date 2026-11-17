/**
 * Minimal Base JSON-RPC helpers shared by the chain-primitive tools.
 *
 * Deliberately tiny and dependency-free: every tool built on this answers with
 * plain eth_* calls, so it cannot break the way the 8 tools retired on
 * 2026-11-16 did (they depended on indexer products — holder lists, address
 * history, chain stats — that no RPC node can serve).
 */

const DEFAULT_RPCS = [
  "https://mainnet.base.org",
  "https://base.publicnode.com",
];

/** BASE_RPC_URL first (it is the keyed, higher-quota endpoint), then fallbacks. */
export function rpcUrls() {
  const env = [process.env.BASE_RPC_URL, process.env.BASE_RPC_FALLBACKS]
    .filter(Boolean).join(",");
  const fromEnv = env.split(",").map(s => s.trim()).filter(Boolean);
  return [...new Set([...fromEnv, ...DEFAULT_RPCS])];
}

/**
 * Provenance without the credential: an RPC URL can carry an API key in its
 * path (Infura uses /v3/<key>), and these values are returned to the caller.
 */
export function rpcOrigin(url) {
  try { return new URL(url).origin; } catch { return "unknown-rpc"; }
}

/**
 * True when a JSON-RPC error describes the EVM executing and refusing, rather
 * than the provider failing us. These are deterministic: every node will give
 * the same answer for the same block, so retrying other providers is both
 * pointless and destroys the revert payload we need.
 */
function isExecutionError(err) {
  if (!err) return false;
  if (err.code === 3) return true;                 // standard "execution reverted"
  const m = String(err.message || "").toLowerCase();
  return /execution reverted|revert|out of (gas|funds)|outoffunds|insufficient funds|gas required exceeds|intrinsic gas/.test(m);
}

/** Thrown for a deterministic EVM refusal; carries the raw revert payload. */
export class EvmExecutionError extends Error {
  constructor(message, data) {
    super(message);
    this.name = "EvmExecutionError";
    this.code = "evm_execution_error";
    this.isExecutionError = true;
    this.revertData = typeof data === "string" ? data
      : (typeof data?.data === "string" ? data.data : null);
  }
}

/**
 * Single JSON-RPC call with provider fallback. Reports every transport
 * failure, but surfaces an EVM execution error immediately and preserves
 * `error.data` — that payload is the revert reason, and dropping it is the
 * difference between "execution reverted" and a named custom error.
 */
export async function rpc(method, params, { timeoutMs = 10_000 } = {}) {
  const failures = [];
  for (const url of rpcUrls()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      if (json?.error && isExecutionError(json.error)) {
        throw new EvmExecutionError(json.error.message || "execution reverted", json.error.data);
      }
      if (!res.ok || json?.error) {
        throw new Error(json?.error?.message || `rpc ${res.status}`);
      }
      return { result: json.result, rpcUrl: url };
    } catch (err) {
      if (err instanceof EvmExecutionError) throw err;   // deterministic: do not retry
      failures.push(`${rpcOrigin(url)}: ${err?.message || "unknown"}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const e = new Error(`all Base RPCs failed for ${method} -> ${failures.join("; ")}`);
  e.httpStatus = 502;
  e.code = "rpc_failed";
  throw e;
}

export async function ethCall(to, data, opts) {
  return rpc("eth_call", [{ to, data }, "latest"], opts);
}

export const ADDRESS_RE = /^0x[a-f0-9]{40}$/;

export function normalizeAddress(value, field = "address") {
  const s = String(value || "").trim().toLowerCase();
  if (!ADDRESS_RE.test(s)) {
    const e = new Error(`${field} must be a 0x-prefixed 40-character address`);
    e.httpStatus = 400;
    e.code = "invalid_address";
    throw e;
  }
  return s;
}

/** ERC-20/721 string getters return an ABI-encoded string OR a raw bytes32. */
export function decodeAbiString(hex) {
  if (!hex || hex === "0x") return null;
  const body = hex.slice(2);
  if (body.length === 64) {
    const s = Buffer.from(body, "hex").toString("utf8").replace(/\0+$/, "").trim();
    return s || null;
  }
  if (body.length >= 128) {
    const len = parseInt(body.slice(64, 128), 16);
    if (!Number.isFinite(len) || len <= 0) return null;
    const s = Buffer.from(body.slice(128, 128 + len * 2), "hex")
      .toString("utf8").replace(/\0+$/, "").trim();
    return s || null;
  }
  return null;
}

/** Exact decimal string from an integer amount. No float, so no precision loss. */
export function formatUnits(raw, decimals) {
  if (raw == null || decimals == null || !Number.isFinite(decimals)) return null;
  let v;
  try { v = BigInt(raw); } catch { return null; }
  const neg = v < 0n;
  if (neg) v = -v;
  const s = v.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals) || "0";
  const frac = decimals ? s.slice(s.length - decimals).replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

export function padAddressArg(address) {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

export function padUintArg(value) {
  return BigInt(value).toString(16).padStart(64, "0");
}

export const SELECTORS = {
  name:            "0x06fdde03",
  symbol:          "0x95d89b41",
  decimals:        "0x313ce567",
  totalSupply:     "0x18160ddd",
  balanceOf:       "0x70a08231",
  tokenURI:        "0xc87b56dd",
  ownerOf:         "0x6352211e",
};
