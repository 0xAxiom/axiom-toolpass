/**
 * gas-oracle — pure library.
 *
 * Wraps three Base RPC reads (eth_gasPrice, eth_getBlockByNumber, eth_feeHistory),
 * scores them against a rolling in-process history, and emits a structured
 * oracle reading: current gas/baseFee, slow/normal/fast suggestions, trend,
 * timing recommendation.
 *
 * No req/res, no auth. The route wrapper decides caching / gating.
 */

const BASE_RPC    = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const MAX_HISTORY = 100;

// Rolling in-process gas history for trend analysis.
const gasHistory = []; // { ts, gasPrice, baseFee }

async function rpcCall(method, params) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  return j.result;
}

function gweiFromHex(hex) {
  if (!hex) return 0;
  return Number(BigInt(hex)) / 1e9;
}

function analyzeGas(gasPrice, block, feeHistory) {
  const currentGwei     = gweiFromHex(gasPrice);
  const baseFee         = block?.baseFeePerGas ? gweiFromHex(block.baseFeePerGas) : null;
  const blockNumber     = block?.number      ? parseInt(block.number, 16)      : null;
  const blockTimestamp  = block?.timestamp   ? parseInt(block.timestamp, 16)   : null;
  const gasUsed         = block?.gasUsed     ? parseInt(block.gasUsed, 16)     : null;
  const gasLimit        = block?.gasLimit    ? parseInt(block.gasLimit, 16)    : null;
  const utilization     = gasUsed && gasLimit ? (gasUsed / gasLimit * 100) : null;

  // Record history.
  gasHistory.push({ ts: Date.now(), gasPrice: currentGwei, baseFee });
  if (gasHistory.length > MAX_HISTORY) gasHistory.shift();

  // Fee-history aggregates (recent block base fees).
  let avgBaseFee = null;
  let minBaseFee = null;
  let maxBaseFee = null;
  if (feeHistory?.baseFeePerGas) {
    const fees  = feeHistory.baseFeePerGas.map(f => gweiFromHex(f));
    avgBaseFee  = fees.reduce((a, b) => a + b, 0) / fees.length;
    minBaseFee  = Math.min(...fees);
    maxBaseFee  = Math.max(...fees);
  }

  // Priority fee suggestions (Base L2 is cheap).
  const slowPriority   = 0.001;
  const normalPriority = 0.01;
  const fastPriority   = 0.05;

  // Trend from rolling history.
  let trend = "stable";
  if (gasHistory.length >= 5) {
    const recent5 = gasHistory.slice(-5);
    const first   = recent5[0].gasPrice;
    const last    = recent5[recent5.length - 1].gasPrice;
    if (last > first * 1.2)      trend = "rising";
    else if (last < first * 0.8) trend = "falling";
  }

  // Timing recommendation.
  let timing = "good";
  if (baseFee && avgBaseFee) {
    if (baseFee > avgBaseFee * 1.5)      timing = "wait";
    else if (baseFee < avgBaseFee * 0.7) timing = "excellent";
  }
  if (utilization && utilization > 90)   timing = "congested";

  // L1 data fee estimate (rough; real value depends on blob gas).
  const l1DataFeeEstimate = "~0.001 USD for a standard transfer";

  return {
    chain: "base",
    fetchedAt: new Date().toISOString(),
    blockNumber,
    blockTimestamp: blockTimestamp ? new Date(blockTimestamp * 1000).toISOString() : null,
    current: {
      gasPriceGwei:     Math.round(currentGwei * 1000) / 1000,
      baseFeeGwei:      baseFee ? Math.round(baseFee * 1000) / 1000 : null,
      blockUtilization: utilization ? Math.round(utilization * 10) / 10 + "%" : null,
    },
    suggestions: {
      slow:   { maxFeeGwei: (baseFee || currentGwei) + slowPriority,   label: "~30s" },
      normal: { maxFeeGwei: (baseFee || currentGwei) + normalPriority, label: "~10s" },
      fast:   { maxFeeGwei: (baseFee || currentGwei) + fastPriority,   label: "~2s"  },
    },
    recentBlocks: avgBaseFee ? {
      avgBaseFeeGwei: Math.round(avgBaseFee * 1000) / 1000,
      minBaseFeeGwei: Math.round(minBaseFee * 1000) / 1000,
      maxBaseFeeGwei: Math.round(maxBaseFee * 1000) / 1000,
    } : null,
    trend,
    timing,
    timingExplanation:
      timing === "excellent" ? "gas is below average — good time to transact" :
      timing === "wait"      ? "gas is elevated — consider waiting for lower fees" :
      timing === "congested" ? "network congestion — expect delays and higher fees" :
                               "gas is normal",
    l1DataFeeEstimate,
  };
}

export async function getGasOracle() {
  try {
    const [gasPrice, block, feeHistory] = await Promise.all([
      rpcCall("eth_gasPrice", []),
      rpcCall("eth_getBlockByNumber", ["latest", false]),
      rpcCall("eth_feeHistory", ["0x14", "latest", [25, 50, 75]]),
    ]);
    return analyzeGas(gasPrice, block, feeHistory);
  } catch (err) {
    const e = new Error(`gas oracle upstream failed: ${err?.message || err}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }
}
