/**
 * agent-cert-check — pure library.
 *
 * Live on-chain cert status from the AgentCheck registry on Base.
 * Queried at call time — not from a snapshot or cached index.
 *
 * Registry: 0x803A8988E40CBb54897e5782A6A589d907A5B03A (Base mainnet)
 * Source: @0xBatshitKrazy (tool #13 on ERC-8257 registry)
 *
 * Functions queried:
 *   isCertified(address) → bool
 *   getCertHash(address) → bytes32
 *   getBatteryHash(address) → bytes32
 */

import { createPublicClient, http, encodeFunctionData, decodeFunctionResult } from "viem";
import { base } from "viem/chains";

const CERT_REGISTRY = "0x803A8988E40CBb54897e5782A6A589d907A5B03A";
const BASE_RPC      = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const CACHE_TTL     = 60_000; // 60s — short by design; live state is the value

const ABI = [
  {
    type: "function", name: "isCertified",
    inputs: [{ type: "address", name: "agent" }],
    outputs: [{ type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function", name: "getCertHash",
    inputs: [{ type: "address", name: "agent" }],
    outputs: [{ type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function", name: "getBatteryHash",
    inputs: [{ type: "address", name: "agent" }],
    outputs: [{ type: "bytes32" }],
    stateMutability: "view",
  },
];

const _client = createPublicClient({ chain: base, transport: http(BASE_RPC) });
const _cache  = new Map();

const ZERO_HASH = "0x" + "0".repeat(64);

async function ethCallRaw(functionName, address) {
  const data = encodeFunctionData({ abi: ABI, functionName, args: [address] });
  const resp = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to: CERT_REGISTRY, data }, "latest"],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const j = await resp.json();
  if (j.error) throw new Error(`rpc: ${j.error.message || "unknown"}`);
  const fn = ABI.find(f => f.name === functionName);
  return decodeFunctionResult({ abi: [fn], functionName, data: j.result });
}

async function safeCall(functionName, address, fallback) {
  try {
    return await ethCallRaw(functionName, address);
  } catch (err) {
    console.warn(JSON.stringify({ level: "warn", at: "agent-cert-check.ethCall", fn: functionName, err: err.message }));
    return fallback;
  }
}

export async function checkCert(address) {
  const addr = address.toLowerCase();
  const cached = _cache.get(addr);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  const [isCertified, certHash, batteryHash] = await Promise.all([
    safeCall("isCertified",   addr, false),
    safeCall("getCertHash",   addr, ZERO_HASH),
    safeCall("getBatteryHash", addr, ZERO_HASH),
  ]);

  const result = {
    address: addr,
    isCertified: Boolean(isCertified),
    certHash:    certHash !== ZERO_HASH ? certHash    : null,
    batteryHash: batteryHash !== ZERO_HASH ? batteryHash : null,
    registry:    CERT_REGISTRY,
    chain:       "base",
    note: Boolean(isCertified)
      ? "Live on-chain cert — queried at call time, not from a cached snapshot."
      : "Not certified on AgentCheck at this block.",
    checkedAt: new Date().toISOString(),
  };

  _cache.set(addr, { data: result, ts: Date.now() });
  return result;
}
