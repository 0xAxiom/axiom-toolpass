/**
 * erc20-approval-audit — pure Base RPC approval scanner.
 *
 * Scans recent ERC-20 Approval(owner, spender, value) logs for an owner,
 * collapses to token+spender pairs, then reads current allowance() to avoid
 * treating overwritten approvals as live risk. No req/res, no auth.
 */

const APPROVAL_TOPIC = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const ALLOWANCE_SELECTOR = "0xdd62ed3e";
const SYMBOL_SELECTOR = "0x95d89b41";
const NAME_SELECTOR = "0x06fdde03";
const DECIMALS_SELECTOR = "0x313ce567";
const MAX_UINT256 = (1n << 256n) - 1n;
const INFINITE_THRESHOLD = (1n << 255n);
// Approval auditing needs eth_getLogs over an archive range, which most free
// Base RPCs refuse: mainnet.base.org answers -32011 "request limit reached",
// publicnode wants "a personal endpoint" for archive requests, 1rpc prunes
// history, and meowrpc does not implement eth_getLogs at all. Verified
// 2026-11-14: drpc and Tenderly's public gateway both return full logs with
// no key, so they lead the list.
const DEFAULT_RPCS = [
  "https://base.drpc.org",
  "https://gateway.tenderly.co/public/base",
  "https://mainnet.base.org",
  "https://base.publicnode.com",
];

function rpcUrls() {
  // Merge BOTH env vars rather than letting BASE_RPC_URL shadow the fallback
  // list: BASE_RPC_URL is a single shared endpoint used elsewhere for plain
  // eth_call, so on its own it cannot serve an archive eth_getLogs.
  const env = [process.env.BASE_RPC_URL, process.env.BASE_RPC_FALLBACKS]
    .filter(Boolean).join(",");
  const urls = env.split(",").map(s => s.trim()).filter(Boolean);
  return [...new Set([...urls, ...DEFAULT_RPCS])];
}

/**
 * Provenance without the credential.
 *
 * `evidence.rpcUrls` is returned to the caller, and a provider URL can embed
 * an API key in its path (e.g. Infura's /v3/<key>). Echoing the raw URL would
 * hand that key to every paying caller. The host is the part that actually
 * evidences provenance, so that is all we publish.
 */
function redactRpcUrl(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "unknown-rpc";
  }
}

function normalizeAddress(value, field = "address") {
  const s = String(value || "").trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(s)) {
    const e = new Error(`${field} must be a 0x-prefixed 40-byte hex address`);
    e.httpStatus = 400;
    e.code = "invalid_address";
    throw e;
  }
  return s;
}

function padAddressTopic(address) {
  return `0x${"0".repeat(24)}${address.slice(2)}`;
}

function strip0x(hex) {
  return String(hex || "").startsWith("0x") ? String(hex).slice(2) : String(hex || "");
}

function hexToBigInt(hex) {
  const h = strip0x(hex);
  return h ? BigInt(`0x${h}`) : 0n;
}

function toHexBlock(n) {
  return `0x${BigInt(n).toString(16)}`;
}

function topicToAddress(topic) {
  const h = strip0x(topic).padStart(64, "0");
  return `0x${h.slice(24).toLowerCase()}`;
}

function encodeAllowanceCall(owner, spender) {
  return `${ALLOWANCE_SELECTOR}${padAddressTopic(owner).slice(2)}${padAddressTopic(spender).slice(2)}`;
}

async function rpcCall(method, params, timeoutMs = 9000) {
  // Collect EVERY endpoint's failure, not just the last one. Reporting only
  // the last error made this undiagnosable: the message showed whatever the
  // final RPC in the list said and said nothing about why the preferred
  // archive endpoints were rejected.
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
      if (!res.ok || json?.error) {
        throw new Error(json?.error?.message || `rpc ${res.status}`);
      }
      clearTimeout(timer);
      return { result: json.result, rpcUrl: url };
    } catch (err) {
      clearTimeout(timer);
      let host = url;
      try { host = new URL(url).host; } catch { /* keep the raw string */ }
      failures.push(`${host}: ${err?.message || "unknown"}`);
    }
  }
  const e = new Error(
    `all Base RPCs failed for ${method} -> ${failures.join("; ")}`);
  e.httpStatus = 502;
  e.code = "rpc_failed";
  throw e;
}

async function ethCall(to, data, blockTag = "latest") {
  const { result } = await rpcCall("eth_call", [{ to, data }, blockTag], 7000);
  return result || "0x";
}

function decodeStringResult(hex) {
  const h = strip0x(hex);
  if (!h || h === "0".repeat(h.length)) return null;
  try {
    // ABI string: offset(32) + length(32) + bytes
    if (h.length >= 128) {
      const len = Number(BigInt(`0x${h.slice(64, 128)}`));
      const bytes = h.slice(128, 128 + len * 2);
      return Buffer.from(bytes, "hex").toString("utf8").replace(/\0+$/g, "") || null;
    }
    // bytes32 fallback used by some older tokens
    return Buffer.from(h.slice(0, 64), "hex").toString("utf8").replace(/\0+$/g, "") || null;
  } catch {
    return null;
  }
}

async function tokenMeta(token) {
  const [symbolRaw, nameRaw, decimalsRaw] = await Promise.all([
    ethCall(token, SYMBOL_SELECTOR).catch(() => "0x"),
    ethCall(token, NAME_SELECTOR).catch(() => "0x"),
    ethCall(token, DECIMALS_SELECTOR).catch(() => "0x"),
  ]);
  const decimalsBI = hexToBigInt(decimalsRaw);
  return {
    symbol: decodeStringResult(symbolRaw),
    name: decodeStringResult(nameRaw),
    decimals: decimalsBI <= 255n ? Number(decimalsBI) : null,
  };
}

function classifyAllowance(value) {
  if (value === 0n) return { risk: "none", infinite: false };
  if (value >= INFINITE_THRESHOLD || value === MAX_UINT256) return { risk: "high", infinite: true };
  return { risk: "medium", infinite: false };
}

function chunkRanges(from, to, chunkSize) {
  const ranges = [];
  for (let start = from; start <= to; start += chunkSize) {
    ranges.push([start, Math.min(to, start + chunkSize - 1)]);
  }
  return ranges;
}

export async function auditErc20Approvals({ owner, lookbackBlocks = 50_000, maxApprovals = 40, includeRevoked = false }) {
  owner = normalizeAddress(owner, "owner");
  const latestResp = await rpcCall("eth_blockNumber", [], 6000);
  const latestBlock = Number(hexToBigInt(latestResp.result));
  const fromBlock = Math.max(0, latestBlock - Number(lookbackBlocks));
  // 10,000 blocks is the universal free-tier eth_getLogs ceiling: Infura
  // rejects a 19,999-block window with "range 19999 exceeds limit of 10000"
  // and drpc with "ranges over 10000 blocks are not supported on free plan".
  // A 20_000 chunk is 19,999 inclusive, so every provider refused every
  // request and the tool could never return. Verified 2026-11-14.
  const ranges = chunkRanges(fromBlock, latestBlock, 10_000);
  const logs = [];
  const rpcEvidence = new Set([latestResp.rpcUrl]);

  for (const [from, to] of ranges) {
    const { result, rpcUrl } = await rpcCall("eth_getLogs", [{
      fromBlock: toHexBlock(from),
      toBlock: toHexBlock(to),
      topics: [APPROVAL_TOPIC, padAddressTopic(owner)],
    }], 12_000);
    rpcEvidence.add(rpcUrl);
    if (Array.isArray(result)) logs.push(...result);
  }

  logs.sort((a, b) => {
    const bn = Number(hexToBigInt(b.blockNumber)) - Number(hexToBigInt(a.blockNumber));
    if (bn) return bn;
    return Number(hexToBigInt(b.logIndex)) - Number(hexToBigInt(a.logIndex));
  });

  const latestByPair = new Map();
  for (const log of logs) {
    const token = normalizeAddress(log.address, "token");
    const spender = topicToAddress(log.topics?.[2] || "0x");
    const key = `${token}:${spender}`;
    if (!latestByPair.has(key)) latestByPair.set(key, { token, spender, log });
  }

  const candidates = [...latestByPair.values()].slice(0, Math.min(Number(maxApprovals), 100));
  const metaCache = new Map();
  const approvals = [];

  for (const item of candidates) {
    const current = hexToBigInt(await ethCall(item.token, encodeAllowanceCall(owner, item.spender)).catch(() => "0x0"));
    if (current === 0n && !includeRevoked) continue;
    if (!metaCache.has(item.token)) metaCache.set(item.token, await tokenMeta(item.token));
    const meta = metaCache.get(item.token);
    const cls = classifyAllowance(current);
    approvals.push({
      token: item.token,
      tokenSymbol: meta.symbol,
      tokenName: meta.name,
      decimals: meta.decimals,
      spender: item.spender,
      currentAllowanceRaw: current.toString(),
      infinite: cls.infinite,
      risk: cls.risk,
      lastApprovalRaw: hexToBigInt(item.log.data).toString(),
      lastApprovalBlock: Number(hexToBigInt(item.log.blockNumber)),
      lastApprovalTx: item.log.transactionHash || null,
    });
  }

  approvals.sort((a, b) => {
    const rank = { high: 0, medium: 1, none: 2 };
    return (rank[a.risk] ?? 9) - (rank[b.risk] ?? 9) || b.lastApprovalBlock - a.lastApprovalBlock;
  });

  const activeApprovals = approvals.filter(a => a.currentAllowanceRaw !== "0").length;
  const infiniteApprovals = approvals.filter(a => a.infinite).length;
  const riskScore = Math.min(100, infiniteApprovals * 35 + Math.max(0, activeApprovals - infiniteApprovals) * 10);
  const summary = infiniteApprovals > 0
    ? `${infiniteApprovals} infinite approval${infiniteApprovals === 1 ? "" : "s"} found in recent Base history`
    : activeApprovals > 0
      ? `${activeApprovals} active finite approval${activeApprovals === 1 ? "" : "s"} found in recent Base history`
      : "no active ERC-20 approvals found in scanned recent Base history";

  return {
    owner,
    chain: "base",
    latestBlock,
    fromBlock,
    lookbackBlocks: latestBlock - fromBlock,
    approvalLogsScanned: logs.length,
    distinctTokenSpendersSeen: latestByPair.size,
    activeApprovals,
    infiniteApprovals,
    riskScore,
    summary,
    approvals,
    fetchedAt: new Date().toISOString(),
    evidence: {
      rpcUrls: [...rpcEvidence].map(redactRpcUrl),
      approvalTopic: APPROVAL_TOPIC,
      scannedRanges: ranges.map(([from, to]) => ({ fromBlock: from, toBlock: to })),
      note: "Only approvals with an Approval event inside the scanned block window can be discovered; current allowance() is read live for discovered token/spender pairs.",
    },
  };
}
