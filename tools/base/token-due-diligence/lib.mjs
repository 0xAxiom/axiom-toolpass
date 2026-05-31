/**
 * token-due-diligence — pure library.
 *
 * Fetches token info, top holders, and counter stats from Blockscout,
 * then computes a 0-100 safety score with flags + positives.
 *
 * No req/res, no auth. The route wrapper handles all HTTP concerns.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

async function fetchTokenInfo(token) {
  const r = await fetch(`${BLOCKSCOUT}/tokens/${token}`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return null;
  return r.json();
}

async function fetchTopHolders(token) {
  const r = await fetch(`${BLOCKSCOUT}/tokens/${token}/holders?limit=20`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return [];
  const j = await r.json();
  return j.items || [];
}

async function fetchTokenCounters(token) {
  const r = await fetch(`${BLOCKSCOUT}/tokens/${token}/counters`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return null;
  return r.json();
}

function analyzeToken(info, holders, counters) {
  let score = 50;
  const flags = [];
  const positives = [];

  // Verification
  if (info?.is_verified_via_admin_panel || info?.is_verified) {
    score += 10;
    positives.push("contract verified on Blockscout");
  } else {
    score -= 15;
    flags.push("contract NOT verified");
  }

  // Holder count
  const holderCount = counters?.token_holders_count ? parseInt(counters.token_holders_count) : 0;
  if (holderCount > 1000) { score += 15; positives.push(`${holderCount} holders (healthy distribution)`); }
  else if (holderCount > 100) { score += 5; positives.push(`${holderCount} holders`); }
  else if (holderCount < 20) { score -= 15; flags.push(`only ${holderCount} holders (concentration risk)`); }

  // Top holder concentration
  if (holders.length > 0) {
    const totalSupply = info?.total_supply ? BigInt(info.total_supply) : 0n;
    if (totalSupply > 0n) {
      const topHolderPct = holders[0]?.value
        ? (Number(BigInt(holders[0].value) * 10000n / totalSupply) / 100)
        : 0;
      if (topHolderPct > 50) { score -= 20; flags.push(`top holder owns ${topHolderPct.toFixed(1)}% (rug risk)`); }
      else if (topHolderPct > 20) { score -= 10; flags.push(`top holder owns ${topHolderPct.toFixed(1)}%`); }
      else { score += 5; positives.push(`top holder owns ${topHolderPct.toFixed(1)}% (distributed)`); }

      // Top 10 concentration
      const top10Value = holders.slice(0, 10).reduce((sum, h) => sum + BigInt(h.value || 0), 0n);
      const top10Pct = Number(top10Value * 10000n / totalSupply) / 100;
      if (top10Pct > 80) { score -= 15; flags.push(`top 10 hold ${top10Pct.toFixed(1)}%`); }
      else if (top10Pct < 50) { score += 5; positives.push(`top 10 hold ${top10Pct.toFixed(1)}% (well distributed)`); }
    }
  }

  // Transfer count (proxy for liquidity/activity)
  const txCount = counters?.transfers_count ? parseInt(counters.transfers_count) : 0;
  if (txCount > 10000) { score += 10; positives.push(`${txCount} transfers (active market)`); }
  else if (txCount > 1000) { score += 5; }
  else if (txCount < 100) { score -= 10; flags.push(`only ${txCount} transfers (thin market)`); }

  // Token type
  if (info?.type === "ERC-20") { positives.push("standard ERC-20"); }

  score = Math.max(0, Math.min(100, score));

  let verdict;
  if (score >= 75) verdict = "likely_safe";
  else if (score >= 50) verdict = "moderate_risk";
  else if (score >= 25) verdict = "high_risk";
  else verdict = "avoid";

  return { score, verdict, flags, positives };
}

export async function runDueDiligence(token) {
  let info, holders, counters;
  try {
    [info, holders, counters] = await Promise.all([
      fetchTokenInfo(token),
      fetchTopHolders(token),
      fetchTokenCounters(token),
    ]);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  if (!info) {
    const e = new Error("token not found on Base");
    e.httpStatus = 404;
    e.code = "not_found";
    throw e;
  }

  const analysis = analyzeToken(info, holders, counters);

  return {
    token,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    name: info.name || null,
    symbol: info.symbol || null,
    decimals: info.decimals ? parseInt(info.decimals) : null,
    safetyScore: analysis.score,
    verdict: analysis.verdict,
    flags: analysis.flags,
    positives: analysis.positives,
    details: {
      holderCount: counters?.token_holders_count || "0",
      transferCount: counters?.transfers_count || "0",
      isVerified: !!(info.is_verified_via_admin_panel || info.is_verified),
      totalSupply: info.total_supply || null,
      type: info.type || null,
    },
    topHolders: holders.slice(0, 10).map(h => ({
      address: h.address?.hash || null,
      label: h.address?.name || h.address?.ens_domain_name || null,
      value: h.value || "0",
    })),
  };
}
