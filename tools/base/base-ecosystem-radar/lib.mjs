/**
 * base-ecosystem-radar — pure library.
 *
 * Scans Base for ecosystem activity: new verified contracts, trending tokens
 * (by holder growth), network stats, and recent high-value transactions.
 *
 * Data via Blockscout /api/v2 — no API key required.
 * The route wrapper handles caching and gating.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const FETCH_TIMEOUT = 8_000;

async function fetchJSON(url) {
  const r = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!r.ok) return null;
  return r.json();
}

/**
 * Network-level stats: total blocks, txs, gas prices, market cap.
 */
async function getNetworkStats() {
  const data = await fetchJSON(`${BLOCKSCOUT}/stats`);
  if (!data) return null;
  return {
    totalBlocks: data.total_blocks ? parseInt(data.total_blocks, 10) : null,
    totalTransactions: data.total_transactions ? parseInt(data.total_transactions, 10) : null,
    totalAddresses: data.total_addresses ? parseInt(data.total_addresses, 10) : null,
    avgBlockTimeMs: data.average_block_time ? parseFloat(data.average_block_time) : null,
    gasUsedToday: data.gas_used_today || null,
    gasPricesGwei: data.gas_prices ? {
      slow: data.gas_prices.slow ? parseFloat(data.gas_prices.slow) : null,
      average: data.gas_prices.average ? parseFloat(data.gas_prices.average) : null,
      fast: data.gas_prices.fast ? parseFloat(data.gas_prices.fast) : null,
    } : null,
    marketCap: data.market_cap || null,
    tvl: data.tvl || null,
  };
}

/**
 * Recently verified smart contracts — proxy for new deployments worth watching.
 */
async function getNewContracts(limit = 10) {
  // Blockscout v2: unfiltered returns verified contracts by default (sorted newest first)
  const data = await fetchJSON(`${BLOCKSCOUT}/smart-contracts`);
  if (!data?.items) return [];
  return data.items.slice(0, limit).map(c => ({
    address: c.address?.hash || null,
    name: c.address?.name || null,
    compilerVersion: c.compiler_version || null,
    optimizationEnabled: c.optimization_enabled ?? null,
    txCount: c.transactions_count != null ? parseInt(c.transactions_count, 10) : null,
    verifiedAt: c.verified_at || null,
    isProxy: c.address?.proxy_type ? true : false,
    implementationAddress: c.address?.implementations?.[0]?.address || null,
  }));
}

/**
 * Top tokens by holder count — signals what's gaining organic traction.
 */
async function getTrendingTokens(limit = 15) {
  // Default sort is by holder count desc — adding sort= param breaks the endpoint
  const data = await fetchJSON(`${BLOCKSCOUT}/tokens?type=ERC-20`);
  if (!data?.items) return [];
  return data.items.slice(0, limit).map(t => ({
    address: t.address_hash || t.address || null,
    name: t.name || null,
    symbol: t.symbol || null,
    holderCount: t.holders_count != null ? parseInt(t.holders_count, 10) : null,
    transferCount: t.transfers_count != null ? parseInt(t.transfers_count, 10) : null,
    priceUsd: t.exchange_rate ? parseFloat(t.exchange_rate) : null,
    volume24hUsd: t.volume_24h ? parseFloat(t.volume_24h) : null,
    circulatingMarketCapUsd: t.circulating_market_cap ? parseFloat(t.circulating_market_cap) : null,
    type: t.type || "ERC-20",
  }));
}

/**
 * Daily transaction chart — last 14 days of tx volume.
 */
async function getTxChart() {
  const data = await fetchJSON(`${BLOCKSCOUT}/stats/charts/transactions`);
  if (!data?.chart_data) return [];
  // Return last 14 entries
  return data.chart_data.slice(-14).map(d => ({
    date: d.date || null,
    txCount: d.tx_count != null ? parseInt(d.tx_count, 10) : null,
  }));
}

/**
 * Main radar scan — assembles all signals into one response.
 */
export async function scanEcosystem() {
  const [networkStats, newContracts, trendingTokens, txChart] = await Promise.all([
    getNetworkStats().catch(() => null),
    getNewContracts(10).catch(() => []),
    getTrendingTokens(15).catch(() => []),
    getTxChart().catch(() => []),
  ]);

  if (!networkStats && newContracts.length === 0 && trendingTokens.length === 0) {
    const e = new Error("Blockscout upstream unavailable");
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  return {
    chain: "base",
    fetchedAt: new Date().toISOString(),
    network: networkStats,
    newContracts,
    trendingTokens,
    txTrend14d: txChart,
  };
}
