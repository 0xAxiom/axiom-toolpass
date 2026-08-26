/**
 * launchpad-risk-scanner — composite risk analysis for launchpad tokens.
 *
 * Aggregates signals from Bankr discover API + Blockscout + DEXScreener
 * to produce a 0-100 risk score with per-signal breakdown. Higher = riskier.
 *
 * Signals:
 *   - Deployer history (win rate, total launches, avg mcap)
 *   - Token age and trading activity
 *   - Holder concentration (top holders via Blockscout)
 *   - Liquidity depth (DEXScreener pair data)
 *   - Social signal presence (tweet URL, image)
 */

const BANKR_API   = "https://api.bankr.bot";
const BLOCKSCOUT  = "https://base.blockscout.com/api/v2";
const DEXSCREENER = "https://api.dexscreener.com/latest/dex/tokens";
const TTL_MS      = 5 * 60 * 1000;

const cache = new Map();

async function safeFetch(url, label) {
  try {
    const r = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    return r.json();
  } catch {
    return null;
  }
}

async function fetchBankrToken(address) {
  const data = await safeFetch(
    `${BANKR_API}/discover?tokenAddress=${encodeURIComponent(address)}&limit=1`,
    "bankr-token",
  );
  return data?.results?.[0] ?? null;
}

async function fetchDeployerTokens(deployer) {
  const data = await safeFetch(
    `${BANKR_API}/discover?deployerAddress=${encodeURIComponent(deployer)}&limit=50`,
    "bankr-deployer",
  );
  return data?.results ?? [];
}

async function fetchTopHolders(address) {
  const data = await safeFetch(
    `${BLOCKSCOUT}/tokens/${address}/holders?limit=20`,
    "blockscout-holders",
  );
  return data?.items ?? [];
}

async function fetchTokenInfo(address) {
  const data = await safeFetch(
    `${BLOCKSCOUT}/tokens/${address}`,
    "blockscout-token",
  );
  return data;
}

async function fetchDexData(address) {
  const data = await safeFetch(
    `${DEXSCREENER}/${address}`,
    "dexscreener",
  );
  if (!data?.pairs?.length) return null;
  return data.pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
}

function scoreDeployer(deployerTokens, tokenAddress) {
  const score = { risk: 0, flags: [], positives: [], detail: {} };
  const otherTokens = deployerTokens.filter(
    t => t.tokenAddress?.toLowerCase() !== tokenAddress.toLowerCase(),
  );
  const total = otherTokens.length;

  score.detail.totalDeployerTokens = total + 1;
  score.detail.otherTokens = total;

  if (total === 0) {
    score.risk += 20;
    score.flags.push("first-time deployer (no prior tokens)");
    return score;
  }

  const wins = otherTokens.filter(t => (t.marketCapUsd ?? 0) >= 100_000).length;
  const winRate = wins / total;
  score.detail.deployerWinRate = Math.round(winRate * 100);
  score.detail.deployerWins = wins;

  if (winRate >= 0.3) {
    score.risk -= 15;
    score.positives.push(`deployer win rate ${Math.round(winRate * 100)}% (${wins}/${total})`);
  } else if (winRate === 0 && total >= 3) {
    score.risk += 25;
    score.flags.push(`deployer 0% win rate across ${total} tokens`);
  } else if (winRate < 0.1) {
    score.risk += 15;
    score.flags.push(`deployer low win rate: ${Math.round(winRate * 100)}%`);
  }

  const avgMcap = otherTokens.reduce((s, t) => s + (t.marketCapUsd ?? 0), 0) / total;
  score.detail.deployerAvgMcap = Math.round(avgMcap);

  if (avgMcap < 10_000) {
    score.risk += 10;
    score.flags.push(`deployer avg mcap $${Math.round(avgMcap).toLocaleString()} (very low)`);
  }

  if (total > 20) {
    score.risk += 10;
    score.flags.push(`deployer has ${total + 1} tokens (spray-and-pray pattern)`);
  }

  return score;
}

function scoreHolders(holders, totalSupply) {
  const score = { risk: 0, flags: [], positives: [], detail: {} };

  if (!holders.length) {
    score.risk += 10;
    score.flags.push("no holder data available");
    return score;
  }

  const supply = totalSupply ? BigInt(totalSupply) : null;
  const topN = holders.slice(0, 10);

  if (supply && supply > 0n) {
    let topPct = 0;
    for (const h of topN) {
      const bal = h.value ? BigInt(h.value) : 0n;
      topPct += Number((bal * 10000n) / supply) / 100;
    }
    score.detail.top10HolderPct = Math.round(topPct * 100) / 100;

    if (topPct > 80) {
      score.risk += 30;
      score.flags.push(`top 10 holders own ${topPct.toFixed(1)}% (extreme concentration)`);
    } else if (topPct > 60) {
      score.risk += 20;
      score.flags.push(`top 10 holders own ${topPct.toFixed(1)}% (high concentration)`);
    } else if (topPct > 40) {
      score.risk += 10;
      score.flags.push(`top 10 holders own ${topPct.toFixed(1)}%`);
    } else {
      score.positives.push(`top 10 holders own ${topPct.toFixed(1)}% (well distributed)`);
    }

    if (holders[0]) {
      const topBal = holders[0].value ? BigInt(holders[0].value) : 0n;
      const topHolderPct = Number((topBal * 10000n) / supply) / 100;
      score.detail.largestHolderPct = Math.round(topHolderPct * 100) / 100;
      if (topHolderPct > 30) {
        score.risk += 15;
        score.flags.push(`single wallet holds ${topHolderPct.toFixed(1)}%`);
      }
    }
  }

  score.detail.holderCount = holders.length >= 20 ? "20+" : holders.length;
  return score;
}

function scoreLiquidity(dex) {
  const score = { risk: 0, flags: [], positives: [], detail: {} };

  if (!dex) {
    score.risk += 15;
    score.flags.push("no DEX pair found");
    return score;
  }

  const liqUsd = dex.liquidity?.usd ?? 0;
  score.detail.liquidityUsd = Math.round(liqUsd);
  score.detail.dex = dex.dexId;
  score.detail.pairAddress = dex.pairAddress;

  if (liqUsd < 5_000) {
    score.risk += 25;
    score.flags.push(`liquidity $${Math.round(liqUsd).toLocaleString()} (critically low)`);
  } else if (liqUsd < 20_000) {
    score.risk += 15;
    score.flags.push(`liquidity $${Math.round(liqUsd).toLocaleString()} (low)`);
  } else if (liqUsd < 100_000) {
    score.risk += 5;
  } else {
    score.positives.push(`liquidity $${Math.round(liqUsd).toLocaleString()}`);
  }

  const vol24h = dex.volume?.h24 ?? 0;
  score.detail.volume24hUsd = Math.round(vol24h);
  if (vol24h > 0 && liqUsd > 0) {
    const volLiqRatio = vol24h / liqUsd;
    score.detail.volumeToLiquidityRatio = Math.round(volLiqRatio * 100) / 100;
    if (volLiqRatio > 10) {
      score.risk += 10;
      score.flags.push("volume/liquidity ratio >10x (possible wash trading)");
    }
  }

  const priceChange24h = dex.priceChange?.h24 ?? 0;
  score.detail.priceChange24hPct = priceChange24h;
  if (priceChange24h < -50) {
    score.risk += 15;
    score.flags.push(`price down ${Math.abs(priceChange24h).toFixed(0)}% in 24h`);
  }

  return score;
}

function scoreTokenMeta(bankrToken, tokenInfo) {
  const score = { risk: 0, flags: [], positives: [], detail: {} };

  if (bankrToken) {
    score.detail.name = bankrToken.name;
    score.detail.symbol = bankrToken.symbol;
    score.detail.mcapUsd = bankrToken.marketCapUsd ?? 0;

    if (!bankrToken.tweetUrl) {
      score.risk += 5;
      score.flags.push("no tweet URL (no social launch signal)");
    }
    if (!bankrToken.imageUri) {
      score.risk += 5;
      score.flags.push("no token image (low effort)");
    }
    if (bankrToken.tweetUrl) score.positives.push("has tweet URL");
    if (bankrToken.imageUri) score.positives.push("has token image");
  }

  if (tokenInfo) {
    score.detail.holdersCount = parseInt(tokenInfo.holders_count ?? "0");
    if (score.detail.holdersCount < 10) {
      score.risk += 15;
      score.flags.push(`only ${score.detail.holdersCount} holders`);
    } else if (score.detail.holdersCount < 50) {
      score.risk += 5;
    } else if (score.detail.holdersCount > 500) {
      score.positives.push(`${score.detail.holdersCount} holders`);
    }
  }

  return score;
}

export async function scanToken(address) {
  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const [bankrToken, tokenInfo, dex, holders] = await Promise.all([
    fetchBankrToken(address),
    fetchTokenInfo(address),
    fetchDexData(address),
    fetchTopHolders(address),
  ]);

  let deployerTokens = [];
  const deployer = bankrToken?.deployerAddress;
  if (deployer) {
    deployerTokens = await fetchDeployerTokens(deployer);
  }

  const deployerScore = deployer
    ? scoreDeployer(deployerTokens, address)
    : { risk: 15, flags: ["deployer unknown (not a Bankr launch)"], positives: [], detail: {} };
  const holderScore   = scoreHolders(holders, tokenInfo?.total_supply);
  const liqScore      = scoreLiquidity(dex);
  const metaScore     = scoreTokenMeta(bankrToken, tokenInfo);

  const rawRisk = 50
    + deployerScore.risk
    + holderScore.risk
    + liqScore.risk
    + metaScore.risk;

  const riskScore = Math.max(0, Math.min(100, rawRisk));

  let tier;
  if (riskScore >= 80) tier = "critical";
  else if (riskScore >= 60) tier = "high";
  else if (riskScore >= 40) tier = "moderate";
  else if (riskScore >= 20) tier = "low";
  else tier = "minimal";

  const allFlags = [
    ...deployerScore.flags,
    ...holderScore.flags,
    ...liqScore.flags,
    ...metaScore.flags,
  ];
  const allPositives = [
    ...deployerScore.positives,
    ...holderScore.positives,
    ...liqScore.positives,
    ...metaScore.positives,
  ];

  const result = {
    address: key,
    name: metaScore.detail.name ?? tokenInfo?.name ?? null,
    symbol: metaScore.detail.symbol ?? tokenInfo?.symbol ?? null,
    riskScore,
    riskTier: tier,
    flags: allFlags,
    positives: allPositives,
    signals: {
      deployer: {
        address: deployer ?? null,
        ...deployerScore.detail,
      },
      holders: holderScore.detail,
      liquidity: liqScore.detail,
      token: metaScore.detail,
    },
    adviceBoundary: {
      kind: "risk-evidence-only",
      allowedUse: "inspect launchpad-token risk signals and route findings for human or policy review",
      notAdvice: "does not provide buy, sell, hold, entry, exit, or position-sizing instructions",
    },
    fetchedAt: new Date().toISOString(),
  };

  cache.set(key, { value: result, expires: Date.now() + TTL_MS });
  return result;
}
