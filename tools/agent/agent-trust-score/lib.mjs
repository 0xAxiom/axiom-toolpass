/**
 * agent-trust-score — pure library.
 *
 * Aggregates three independent signal sources into a 0-100 trust score:
 *   1. AgentCheck cert  (0x803A8988E40CBb54897e5782A6A589d907A5B03A on Base)
 *   2. ERC-8257 tool registry (0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1 on Base)
 *   3. Blockscout onchain profile (tx count, ETH balance, ENS, wallet age)
 *
 * No side effects. No req/res. Cache is module-scoped (Map, 5-min TTL).
 * Uses viem encodeFunctionData/decodeFunctionResult for correct ABI encoding.
 */

import { encodeFunctionData, decodeFunctionResult } from "viem";

const BASE_RPC      = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const BLOCKSCOUT    = "https://base.blockscout.com/api/v2";
const CERT_REGISTRY = "0x803A8988E40CBb54897e5782A6A589d907A5B03A";
const TOOL_REGISTRY = "0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1";
const CACHE_TTL     = 300_000; // 5 min

const _cache = new Map();

// ── RPC helpers ────────────────────────────────────────────────────────────

async function ethCallRaw(to, data) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to, data }, "latest"],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  const j = await r.json();
  if (j.error) throw new Error(`rpc: ${j.error.message || "unknown"}`);
  return j.result;
}

// ── AgentCheck ────────────────────────────────────────────────────────────

const CERT_ABI = [
  { type: "function", name: "isCertified",    inputs: [{ type: "address" }], outputs: [{ type: "bool" }],    stateMutability: "view" },
  { type: "function", name: "getCertHash",     inputs: [{ type: "address" }], outputs: [{ type: "bytes32" }], stateMutability: "view" },
  { type: "function", name: "getBatteryHash",  inputs: [{ type: "address" }], outputs: [{ type: "bytes32" }], stateMutability: "view" },
];

const ZERO_HASH = "0x" + "0".repeat(64);

async function fetchCert(addr) {
  const args = [addr];
  const [certRaw, certHashRaw, batteryRaw] = await Promise.allSettled([
    ethCallRaw(CERT_REGISTRY, encodeFunctionData({ abi: CERT_ABI, functionName: "isCertified",   args })),
    ethCallRaw(CERT_REGISTRY, encodeFunctionData({ abi: CERT_ABI, functionName: "getCertHash",    args })),
    ethCallRaw(CERT_REGISTRY, encodeFunctionData({ abi: CERT_ABI, functionName: "getBatteryHash", args })),
  ]);

  const isCertified = certRaw.status === "fulfilled"
    ? Boolean(decodeFunctionResult({ abi: CERT_ABI, functionName: "isCertified",   data: certRaw.value }))
    : false;

  const certHash = certHashRaw.status === "fulfilled"
    ? String(decodeFunctionResult({ abi: CERT_ABI, functionName: "getCertHash",    data: certHashRaw.value }))
    : null;

  const batteryHash = batteryRaw.status === "fulfilled"
    ? String(decodeFunctionResult({ abi: CERT_ABI, functionName: "getBatteryHash", data: batteryRaw.value }))
    : null;

  return {
    isCertified,
    certHash:    certHash    && certHash    !== ZERO_HASH ? certHash    : null,
    batteryHash: batteryHash && batteryHash !== ZERO_HASH ? batteryHash : null,
  };
}

// ── ERC-8257 tool count ────────────────────────────────────────────────────

const TOOL_ABI = [
  { type: "function", name: "getToolCount",  inputs: [],                      outputs: [{ type: "uint256" }],                                        stateMutability: "view" },
  { type: "function", name: "getToolConfig", inputs: [{ type: "uint256", name: "toolId" }], outputs: [{ type: "string" }, { type: "bytes32" }, { type: "address" }], stateMutability: "view" },
];

async function fetchToolCountForCreator(addr) {
  const totalRaw = await ethCallRaw(
    TOOL_REGISTRY,
    encodeFunctionData({ abi: TOOL_ABI, functionName: "getToolCount", args: [] }),
  ).catch(() => null);

  if (!totalRaw || totalRaw === "0x") return 0;

  const total = Number(decodeFunctionResult({ abi: TOOL_ABI, functionName: "getToolCount", data: totalRaw }));
  if (total === 0) return 0;

  const lowerAddr = addr.toLowerCase();
  let count = 0;

  // Batch in groups of 10 with a 6s overall timeout to stay within Vercel limits
  const deadline = Date.now() + 6_000;
  for (let i = 1; i <= total; i += 10) {
    if (Date.now() > deadline) break;
    const batch = [];
    for (let j = i; j < Math.min(i + 10, total + 1); j++) {
      batch.push(
        ethCallRaw(
          TOOL_REGISTRY,
          encodeFunctionData({ abi: TOOL_ABI, functionName: "getToolConfig", args: [BigInt(j)] }),
        )
          .then((raw) => {
            if (!raw || raw === "0x") return;
            const [, , owner] = decodeFunctionResult({ abi: TOOL_ABI, functionName: "getToolConfig", data: raw });
            if (String(owner).toLowerCase() === lowerAddr) count++;
          })
          .catch(() => {}),
      );
    }
    await Promise.all(batch);
  }
  return count;
}

// ── Blockscout onchain profile ─────────────────────────────────────────────

async function fetchBlockscoutProfile(addr) {
  const [infoRes, countersRes] = await Promise.allSettled([
    fetch(`${BLOCKSCOUT}/addresses/${addr}`,           { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
    fetch(`${BLOCKSCOUT}/addresses/${addr}/counters`,  { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
  ]);

  const info     = infoRes.status === "fulfilled"     && infoRes.value.ok     ? await infoRes.value.json()     : null;
  const counters = countersRes.status === "fulfilled" && countersRes.value.ok ? await countersRes.value.json() : null;

  const txCount    = counters?.transactions_count ? parseInt(counters.transactions_count, 10) : 0;
  const balanceWei = info?.coin_balance || "0";
  let ethBalance = 0;
  try { ethBalance = Number(BigInt(balanceWei)) / 1e18; } catch { /* non-numeric balance */ }
  const ensName    = info?.ens_domain_name || null;
  const isContract = Boolean(info?.is_contract);

  let ageDays = 0;
  if (info?.first_tx_timestamp) {
    const msAgo = Date.now() - new Date(info.first_tx_timestamp).getTime();
    ageDays = Math.max(0, Math.floor(msAgo / 86_400_000));
  }

  return { txCount, ethBalance, ensName, isContract, ageDays };
}

// ── Scoring ────────────────────────────────────────────────────────────────

function computeScore(cert, toolCount, chain) {
  let score = 0;
  const signals = [];

  // AgentCheck cert (max 35)
  if (cert.isCertified) {
    score += 30;
    signals.push("AgentCheck certified (+30)");
    if (cert.certHash)    { score += 3; signals.push("cert hash verified (+3)"); }
    if (cert.batteryHash) { score += 2; signals.push("battery hash verified (+2)"); }
  } else {
    signals.push("not AgentCheck certified (0)");
  }

  // ERC-8257 tool footprint (max 25)
  if (toolCount > 0) {
    const pts = Math.min(toolCount * 8, 25);
    score += pts;
    signals.push(`${toolCount} ERC-8257 tool${toolCount > 1 ? "s" : ""} registered (+${pts})`);
  } else {
    signals.push("no ERC-8257 tools registered (0)");
  }

  // Tx activity (max 15)
  if (chain.txCount >= 1000)      { score += 15; signals.push(`${chain.txCount} txs — very active (+15)`); }
  else if (chain.txCount >= 100)  { score += 10; signals.push(`${chain.txCount} txs — active (+10)`); }
  else if (chain.txCount >= 10)   { score += 5;  signals.push(`${chain.txCount} txs (+5)`); }
  else                            { signals.push(`${chain.txCount} txs — low activity (0)`); }

  // Wallet age (max 15)
  if (chain.ageDays >= 365)       { score += 15; signals.push(`wallet age ${chain.ageDays}d — veteran (+15)`); }
  else if (chain.ageDays >= 90)   { score += 10; signals.push(`wallet age ${chain.ageDays}d (+10)`); }
  else if (chain.ageDays >= 30)   { score += 5;  signals.push(`wallet age ${chain.ageDays}d (+5)`); }
  else if (chain.ageDays > 0)     { signals.push(`wallet age ${chain.ageDays}d — very new (0)`); }
  else                            { signals.push("wallet age unknown (0)"); }

  // ETH balance (max 5)
  if (chain.ethBalance >= 0.1)    { score += 5;  signals.push(`${chain.ethBalance.toFixed(4)} ETH (+5)`); }
  else                            { signals.push(`${chain.ethBalance.toFixed(6)} ETH (0)`); }

  // ENS (max 5)
  if (chain.ensName)              { score += 5;  signals.push(`ENS: ${chain.ensName} (+5)`); }

  // Contract penalty
  if (chain.isContract)           { score = Math.max(0, score - 10); signals.push("address is a contract (-10)"); }

  score = Math.max(0, Math.min(100, score));

  let tier;
  if (score >= 80)      tier = "elite";
  else if (score >= 60) tier = "trusted";
  else if (score >= 40) tier = "established";
  else if (score >= 20) tier = "emerging";
  else                  tier = "unknown";

  return { score, tier, signals };
}

// ── Public export ──────────────────────────────────────────────────────────

export async function scoreAgent(address) {
  const addr = address.toLowerCase();
  const cached = _cache.get(addr);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  const defaultCert  = { isCertified: false, certHash: null, batteryHash: null };
  const defaultChain = { txCount: 0, ethBalance: 0, ensName: null, isContract: false, ageDays: 0 };

  const [cert, toolCount, chain] = await Promise.all([
    fetchCert(addr).catch(() => defaultCert),
    fetchToolCountForCreator(addr).catch(() => 0),
    fetchBlockscoutProfile(addr).catch(() => defaultChain),
  ]);

  const { score, tier, signals } = computeScore(
    cert  ?? defaultCert,
    typeof toolCount === "number" ? toolCount : 0,
    chain ?? defaultChain,
  );

  const result = {
    address: addr,
    score,
    tier,
    signals,
    dimensions: {
      certified:     cert?.isCertified ?? false,
      toolsOnChain:  toolCount ?? 0,
      txCount:       chain?.txCount ?? 0,
      ethBalance:    chain?.ethBalance ?? 0,
      ensName:       chain?.ensName ?? null,
      walletAgeDays: chain?.ageDays ?? 0,
    },
    certHash:    cert?.certHash ?? null,
    batteryHash: cert?.batteryHash ?? null,
    checkedAt:   new Date().toISOString(),
  };

  _cache.set(addr, { data: result, ts: Date.now() });
  return result;
}
