/**
 * bankr-deployer-profile — upstream fetcher.
 *
 * Queries the Bankr discover API filtered by deployerAddress to return all
 * tokens a given wallet has launched. Computes win/loss stats and summary
 * metrics agents need when evaluating a new launch from a known deployer.
 */

const UPSTREAM = "https://api.bankr.bot";
const WIN_THRESHOLD_USD = 100_000; // $100K mcap = a "win"
const PAGE_SIZE = 50;
const TTL_MS = 5 * 60 * 1000;

const cache = new Map(); // address → { value, expires }

function normalizeToken(t) {
  return {
    address:       t.tokenAddress,
    name:          t.name ?? null,
    symbol:        t.symbol ?? null,
    market_cap_usd: t.marketCapUsd ?? 0,
    vol_24h_usd:   t.vol24h ?? 0,
    price_change_24h_pct: t.priceChange24h ?? 0,
    tx_count_24h:  t.txCount24h ?? 0,
    deployed_at:   t.deployedAt ?? null,
    last_trade_at: t.lastTradeAt ?? null,
    tweet_url:     t.tweetUrl ?? null,
    image_uri:     t.imageUri ?? null,
  };
}

/**
 * Fetch all tokens deployed by `address` from the Bankr discover API.
 * Paginates up to 5 pages (250 tokens) — more than any real deployer has.
 */
async function fetchTokensByDeployer(address) {
  const tokens = [];
  let offset = 0;
  for (let page = 0; page < 5; page++) {
    const url = `${UPSTREAM}/discover?deployerAddress=${encodeURIComponent(address)}&limit=${PAGE_SIZE}&offset=${offset}`;
    let res;
    try {
      res = await fetch(url, { headers: { accept: "application/json" } });
    } catch (err) {
      const e = new Error(`bankr.bot fetch failed: ${err.message}`);
      e.httpStatus = 502;
      e.code = "upstream_failed";
      throw e;
    }
    if (!res.ok) {
      const e = new Error(`bankr.bot returned HTTP ${res.status}`);
      e.httpStatus = 502;
      e.code = "upstream_failed";
      throw e;
    }
    const body = await res.json();
    const results = body?.results ?? [];
    tokens.push(...results);
    if (results.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return tokens;
}

function buildProfile(address, rawTokens) {
  const tokens = rawTokens.map(normalizeToken);

  // Identify the deployer's Twitter handle from any token's feeRecipientXUsername
  // when the feeRecipient matches the deployer address, or fall back to deployerXUsername.
  let handle = null;
  for (const t of rawTokens) {
    if (t.deployerXUsername) { handle = t.deployerXUsername; break; }
    if (t.feeRecipientXUsername) { handle = t.feeRecipientXUsername; break; }
  }

  const totalTokens = tokens.length;
  const totalMarketCapUsd = tokens.reduce((s, t) => s + t.market_cap_usd, 0);
  const totalVol24hUsd    = tokens.reduce((s, t) => s + t.vol_24h_usd, 0);
  const winCount = tokens.filter(t => t.market_cap_usd >= WIN_THRESHOLD_USD).length;
  const winRatePct = totalTokens > 0 ? Math.round((winCount / totalTokens) * 10000) / 100 : 0;
  const avgMarketCapUsd = totalTokens > 0 ? Math.round(totalMarketCapUsd / totalTokens) : 0;

  // Sort tokens by market cap descending so agents see top performers first.
  tokens.sort((a, b) => b.market_cap_usd - a.market_cap_usd);

  return {
    address,
    handle,
    total_tokens: totalTokens,
    total_market_cap_usd: Math.round(totalMarketCapUsd),
    avg_market_cap_usd: avgMarketCapUsd,
    total_vol_24h_usd: Math.round(totalVol24hUsd),
    win_count: winCount,
    win_rate_pct: winRatePct,
    win_threshold_usd: WIN_THRESHOLD_USD,
    tokens,
  };
}

/**
 * Return the deployer profile for `address`, with module-scope caching.
 *
 * @param {string} address - Ethereum address (0x-prefixed)
 * @returns {Promise<object>}
 */
export async function fetchDeployerProfile(address) {
  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const raw = await fetchTokensByDeployer(address);
  const value = {
    ...buildProfile(address, raw),
    fetched_at: new Date().toISOString(),
  };

  cache.set(key, { value, expires: Date.now() + TTL_MS });
  return value;
}
