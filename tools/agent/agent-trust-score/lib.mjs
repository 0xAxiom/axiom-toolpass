/**
 * agent-trust-score — pure library.
 *
 * Aggregates three independent signal sources into a 0-100 trust score:
 *   1. AgentCheck cert  (0x803A8988E40CBb54897e5782A6A589d907A5B03A on Base)
 *   2. ERC-8257 tool registry (0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1 on Base)
 *   3. Blockscout onchain profile (tx count, ETH balance, ENS, wallet age)
 *
 * No side effects. No req/res. Cache is module-scoped (Map, 5-min TTL).
 */

const BASE_RPC      = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const BLOCKSCOUT    = "https://base.blockscout.com/api/v2";
const CERT_REGISTRY = "0x803A8988E40CBb54897e5782A6A589d907A5B03A";
const TOOL_REGISTRY = "0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1";
const CACHE_TTL     = 300_000; // 5 min

const _cache = new Map();

// ── RPC helpers ────────────────────────────────────────────────────────────

async function ethCall(to, data) {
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

function encodeAddress(addr) {
  return "0x" + addr.slice(2).toLowerCase().padStart(64, "0");
}

function encodeUint256(n) {
  return "0x" + BigInt(n).toString(16).padStart(64, "0");
}

function decodeBytes32(hex) {
  return hex?.length >= 66 ? hex.slice(0, 66) : null;
}

function decodeBool(hex) {
  return BigInt(hex || "0x0") !== 0n;
}

function decodeUint256(hex) {
  return hex && hex !== "0x" ? Number(BigInt(hex)) : 0;
}

// ── AgentCheck ────────────────────────────────────────────────────────────

const CERT_SELECTORS = {
  isCertified:   "0x7d9a474b", // isCertified(address)
  getCertHash:   "0x8da05b72", // getCertHash(address)
  getBatteryHash:"0x24da2afd", // getBatteryHash(address)
};

const ZERO_HASH = "0x" + "0".repeat(64);

async function fetchCert(addr) {
  const padded = encodeAddress(addr);
  const [certRaw, certHashRaw, batteryRaw] = await Promise.allSettled([
    ethCall(CERT_REGISTRY, CERT_SELECTORS.isCertified   + padded.slice(2)),
    ethCall(CERT_REGISTRY, CERT_SELECTORS.getCertHash   + padded.slice(2)),
    ethCall(CERT_REGISTRY, CERT_SELECTORS.getBatteryHash + padded.slice(2)),
  ]);

  const isCertified  = certRaw.status === "fulfilled"    ? decodeBool(certRaw.value)        : false;
  const certHash     = certHashRaw.status === "fulfilled" ? decodeBytes32(certHashRaw.value) : null;
  const batteryHash  = batteryRaw.status === "fulfilled"  ? decodeBytes32(batteryRaw.value)  : null;

  return {
    isCertified,
    certHash:    certHash    !== ZERO_HASH ? certHash    : null,
    batteryHash: batteryHash !== ZERO_HASH ? batteryHash : null,
  };
}

// ── ERC-8257 tool count ────────────────────────────────────────────────────
// getToolCount() → uint256  (selector 0xa4342e0b — computed from sig)
// getToolConfig(uint256) → (string, bytes32, address)

const SEL_TOOL_COUNT  = "0xa4342e0b";
const SEL_TOOL_CONFIG = "0x9b0d6e10";

async function fetchToolCountForCreator(addr) {
  const totalRaw = await ethCall(TOOL_REGISTRY, SEL_TOOL_COUNT).catch(() => "0x0");
  const total = decodeUint256(totalRaw);
  if (total === 0) return 0;

  const lowerAddr = addr.toLowerCase();
  let count = 0;

  // Walk registry — sequential to avoid rate-limiting on public RPC
  for (let i = 1; i <= total; i++) {
    try {
      const calldata = SEL_TOOL_CONFIG + encodeUint256(i).slice(2);
      const raw = await ethCall(TOOL_REGISTRY, calldata);
      if (!raw || raw === "0x") continue;
      // ABI decode: (string metadataURI, bytes32 metadataHash, address owner)
      // address is the last 20 bytes of the third 32-byte slot
      const ownerHex = "0x" + raw.slice(-40);
      if (ownerHex.toLowerCase() === lowerAddr) count++;
    } catch {
      // skip bad entry
    }
  }
  return count;
}

// ── Blockscout onchain profile ─────────────────────────────────────────────

async function fetchBlockscoutProfile(addr) {
  const [infoRes, countersRes] = await Promise.allSettled([
    fetch(`${BLOCKSCOUT}/addresses/${addr}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
    fetch(`${BLOCKSCOUT}/addresses/${addr}/counters`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }),
  ]);

  const info     = infoRes.status === "fulfilled"     && infoRes.value.ok     ? await infoRes.value.json()     : null;
  const counters = countersRes.status === "fulfilled" && countersRes.value.ok ? await countersRes.value.json() : null;

  const txCount   = counters?.transactions_count ? parseInt(counters.transactions_count, 10) : 0;
  const tokenTxs  = counters?.token_transfers_count ? parseInt(counters.token_transfers_count, 10) : 0;
  const balanceWei = info?.coin_balance || "0";
  const ethBalance = Number(BigInt(balanceWei || "0")) / 1e18;
  const ensName    = info?.ens_domain_name || null;
  const isContract = info?.is_contract || false;

  // Approximate age from Blockscout "first_tx_timestamp" if present in address info
  let ageDays = 0;
  if (info?.creation_tx_hash || info?.first_tx_timestamp) {
    const ts = info.creation_tx_hash ? null : info.first_tx_timestamp;
    if (ts) {
      const msAgo = Date.now() - new Date(ts).getTime();
      ageDays = Math.floor(msAgo / 86_400_000);
    }
  }

  return { txCount, tokenTxs, ethBalance, ensName, isContract, ageDays };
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
  if (chain.txCount >= 1000) { score += 15; signals.push(`${chain.txCount} txs — very active (+15)`); }
  else if (chain.txCount >= 100) { score += 10; signals.push(`${chain.txCount} txs — active (+10)`); }
  else if (chain.txCount >= 10) { score += 5; signals.push(`${chain.txCount} txs (+5)`); }
  else { signals.push(`${chain.txCount} txs — low activity (0)`); }

  // Wallet age (max 15)
  if (chain.ageDays >= 365) { score += 15; signals.push(`wallet age ${chain.ageDays}d — veteran (+15)`); }
  else if (chain.ageDays >= 90) { score += 10; signals.push(`wallet age ${chain.ageDays}d (+10)`); }
  else if (chain.ageDays >= 30) { score += 5; signals.push(`wallet age ${chain.ageDays}d (+5)`); }
  else if (chain.ageDays > 0) { signals.push(`wallet age ${chain.ageDays}d — very new (0)`); }
  else { signals.push("wallet age unknown (0)"); }

  // ETH balance (max 5)
  if (chain.ethBalance >= 0.1) { score += 5; signals.push(`${chain.ethBalance.toFixed(4)} ETH balance (+5)`); }
  else { signals.push(`${chain.ethBalance.toFixed(4)} ETH balance (0)`); }

  // ENS (max 5)
  if (chain.ensName) { score += 5; signals.push(`ENS: ${chain.ensName} (+5)`); }

  // Contract penalty
  if (chain.isContract) { score = Math.max(0, score - 10); signals.push("address is a contract (-10)"); }

  score = Math.max(0, Math.min(100, score));

  let tier;
  if (score >= 80) tier = "elite";
  else if (score >= 60) tier = "trusted";
  else if (score >= 40) tier = "established";
  else if (score >= 20) tier = "emerging";
  else tier = "unknown";

  return { score, tier, signals };
}

// ── Public export ──────────────────────────────────────────────────────────

export async function scoreAgent(address) {
  const addr = address.toLowerCase();
  const cached = _cache.get(addr);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  // Fan out: cert + tool count + chain profile in parallel
  const [cert, toolCount, chain] = await Promise.all([
    fetchCert(addr).catch(() => ({ isCertified: false, certHash: null, batteryHash: null })),
    fetchToolCountForCreator(addr).catch(() => 0),
    fetchBlockscoutProfile(addr).catch(() => ({ txCount: 0, tokenTxs: 0, ethBalance: 0, ensName: null, isContract: false, ageDays: 0 })),
  ]);

  const { score, tier, signals } = computeScore(cert, toolCount, chain);

  const result = {
    address: addr,
    score,
    tier,
    signals,
    dimensions: {
      certified:     cert.isCertified,
      toolsOnChain:  toolCount,
      txCount:       chain.txCount,
      ethBalance:    chain.ethBalance,
      ensName:       chain.ensName,
      walletAgeDays: chain.ageDays,
    },
    certHash:    cert.certHash,
    batteryHash: cert.batteryHash,
    checkedAt:   new Date().toISOString(),
  };

  _cache.set(addr, { data: result, ts: Date.now() });
  return result;
}
