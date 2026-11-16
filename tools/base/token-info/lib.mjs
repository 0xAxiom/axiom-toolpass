/**
 * token-info — pure library.
 *
 * Fetches raw ERC-20 token facts from Base via Blockscout /api/v2:
 * name, symbol, decimals, total supply, holder count, transfer count,
 * exchange rate, 24h volume, circulating market cap, and top-10 holders
 * with percentage share.
 *
 * No API key required. The route wrapper handles caching and gating.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

async function fetchJSON(url) {
  const r = await fetch(url, { headers: { accept: "application/json" } });
  // 404 is the ONLY status that means "this token does not exist". Collapsing
  // every non-OK status to null reported an upstream 403 (Blockscout is behind
  // a Cloudflare challenge) as "token not found on Base" — a false claim about
  // the chain that sent debugging at the token instead of the provider.
  if (r.status === 404) return null;
  if (!r.ok) {
    let path = url;
    try { path = new URL(url).pathname; } catch { /* keep the raw url */ }
    const e = new Error(`Blockscout ${r.status} on ${path}`);
    e.upstreamStatus = r.status;
    throw e;
  }
  return r.json();
}

export async function getTokenInfo(address) {
  let meta, holdersData;

  try {
    [meta, holdersData] = await Promise.all([
      fetchJSON(`${BLOCKSCOUT}/tokens/${address}`),
      fetchJSON(`${BLOCKSCOUT}/tokens/${address}/holders`),
    ]);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  if (!meta) {
    const e = new Error("token not found on Base");
    e.httpStatus = 404;
    e.code = "token_not_found";
    throw e;
  }

  const decimals = meta.decimals != null ? parseInt(meta.decimals, 10) : null;
  const totalSupplyRaw = meta.total_supply || null;

  // Parse top-10 holders with share calculation
  const items = (holdersData?.items ?? []).slice(0, 10);
  const topHolders = items.map(h => {
    const rawBalance = h.value || "0";
    let share = null;
    if (totalSupplyRaw && totalSupplyRaw !== "0") {
      try {
        // Use floating point — precision is fine for display purposes
        share = Number(
          (BigInt(rawBalance) * 10000n) / BigInt(totalSupplyRaw),
        ) / 100;
      } catch {
        // non-numeric supply — skip share
      }
    }
    return {
      address: h.address?.hash || null,
      ens: h.address?.ens_domain_name || null,
      rawBalance,
      share,
    };
  });

  const priceUsd = meta.exchange_rate ? parseFloat(meta.exchange_rate) : null;
  const volume24hUsd = meta.volume_24h ? parseFloat(meta.volume_24h) : null;
  const circulatingMarketCapUsd = meta.circulating_market_cap
    ? parseFloat(meta.circulating_market_cap)
    : null;

  return {
    token: address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    name: meta.name || null,
    symbol: meta.symbol || null,
    decimals,
    type: meta.type || "ERC-20",
    totalSupply: totalSupplyRaw,
    holderCount: meta.holders != null ? parseInt(meta.holders, 10) : null,
    transferCount: meta.transfers != null ? parseInt(meta.transfers, 10) : null,
    priceUsd,
    volume24hUsd,
    circulatingMarketCapUsd,
    topHolders,
  };
}
