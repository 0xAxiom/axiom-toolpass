/**
 * portfolio-rebalance-advisor — pure library.
 *
 * Functions:
 *   fetchEthBalance(address)       — JSON-RPC eth_getBalance against Base.
 *   fetchTokenBalances(address)    — Blockscout v2 /addresses/.../token-balances.
 *   analyzePortfolio(eth, tokens)  — concentration / diversification scoring.
 *   advisePortfolio(address)       — composes the three.
 *
 * No req/res, no auth. The route wrapper handles transport + gating.
 */

const BASE_RPC   = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

// Known stablecoins on Base
const STABLECOINS = new Set([
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // USDC
  "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", // DAI
  "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", // USDbC
  "0x4200000000000000000000000000000000000006", // WETH (treated as core, not stable)
]);

const CORE_ASSETS = new Set([
  "0x4200000000000000000000000000000000000006", // WETH
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // USDC
]);

export async function fetchTokenBalances(address) {
  let r;
  try {
    r = await fetch(`${BLOCKSCOUT}/addresses/${address}/token-balances`, {
      headers: { accept: "application/json" },
    });
  } catch (e) {
    const err = new Error(`blockscout fetch failed: ${e.message}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  if (!r.ok) {
    // Blockscout returns 404 for addresses with no recorded token balances;
    // treat as empty rather than error.
    if (r.status === 404) return [];
    const err = new Error(`blockscout returned ${r.status}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  return r.json();
}

export async function fetchEthBalance(address) {
  let r;
  try {
    r = await fetch(BASE_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "eth_getBalance",
        params: [address, "latest"],
      }),
    });
  } catch (e) {
    const err = new Error(`base RPC fetch failed: ${e.message}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  if (!r.ok) {
    const err = new Error(`base RPC returned ${r.status}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  const j = await r.json();
  return j.result ? BigInt(j.result) : 0n;
}

export function analyzePortfolio(ethBalance, tokenBalances) {
  const holdings = [];
  const suggestions = [];
  const flags = [];

  // Add ETH
  const ethValue = Number(ethBalance) / 1e18;
  if (ethValue > 0) {
    holdings.push({
      symbol: "ETH",
      address: "native",
      balance: ethValue.toFixed(6),
      type: "core",
    });
  }

  // Process token balances
  for (const tb of tokenBalances) {
    if (!tb.token || !tb.value) continue;
    const addr = (tb.token.address || "").toLowerCase();
    const decimals = parseInt(tb.token.decimals || "18");
    const rawBal = BigInt(tb.value);
    const bal = Number(rawBal) / (10 ** decimals);
    if (bal <= 0) continue;

    const isStable = STABLECOINS.has(addr);
    const isCore = CORE_ASSETS.has(addr);

    holdings.push({
      symbol: tb.token.symbol || "???",
      address: addr,
      balance: bal.toFixed(Math.min(decimals, 6)),
      type: isStable ? "stablecoin" : isCore ? "core" : "altcoin",
      name: tb.token.name || null,
    });
  }

  if (holdings.length === 0) {
    return {
      holdings: [],
      suggestions: ["wallet has no holdings on Base to review"],
      flags: ["empty wallet"],
      notAdvice: "does not provide buy, sell, hold, entry, exit, or position-sizing instructions",
      metrics: {
        totalPositions: 0,
        stablecoinPositions: 0,
        corePositions: 0,
        altcoinPositions: 0,
      },
    };
  }

  // Concentration analysis
  const totalPositions = holdings.length;
  const stableCount = holdings.filter(h => h.type === "stablecoin").length;
  const altCount = holdings.filter(h => h.type === "altcoin").length;
  const coreCount = holdings.filter(h => h.type === "core").length;

  // Exposure review. Keep this neutral: field name is legacy, but values are
  // evidence notes for the caller's own analysis, not trade instructions.
  if (totalPositions === 1) {
    flags.push("100% concentrated in single asset");
    suggestions.push("single-asset exposure: maximum drawdown risk is concentrated in one token");
  } else if (altCount > 0 && stableCount === 0) {
    flags.push("no stablecoin position");
    suggestions.push("no stablecoin exposure detected; caller can compare this wallet against its own risk policy");
  }

  if (altCount > 10) {
    flags.push(`${altCount} altcoin positions (over-diversified)`);
    suggestions.push("many small altcoin positions can increase gas drag and tracking overhead");
  }

  if (ethValue < 0.001 && holdings.length > 1) {
    flags.push("very low ETH for gas");
    suggestions.push("gas readiness risk: current ETH balance may not cover future transaction fees");
  }

  // Position sizing
  if (altCount > 0 && stableCount > 0) {
    suggestions.push("portfolio includes both volatile and stablecoin assets; allocation percentages are available for external review");
  }

  if (coreCount === 0 && altCount > 0) {
    suggestions.push("no ETH/WETH core exposure detected among token positions");
  }

  return {
    holdings,
    suggestions,
    flags,
    notAdvice: "does not provide buy, sell, hold, entry, exit, or position-sizing instructions",
    metrics: {
      totalPositions,
      stablecoinPositions: stableCount,
      corePositions: coreCount,
      altcoinPositions: altCount,
    },
  };
}

export async function advisePortfolio(address) {
  const [ethBalance, tokenBalances] = await Promise.all([
    fetchEthBalance(address),
    fetchTokenBalances(address),
  ]);

  const analysis = analyzePortfolio(ethBalance, tokenBalances);

  return {
    address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    ...analysis,
  };
}
