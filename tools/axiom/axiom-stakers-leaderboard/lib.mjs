/**
 * axiom-stakers-leaderboard — pure library.
 *
 * Top N xAXIOM (StakedAxiom ERC-4626) holders ranked by share balance.
 * Sources:
 *   - Blockscout getTokenHolders  → ranked holder list
 *   - Base RPC ERC-4626 reads     → totalSupply, totalAssets, pricePerShare
 *
 * No req/res, no auth. The route wrapper handles caching/CORS/gating.
 */

const VAULT      = "0x91DA9FAb0b371CAAFd211FE68ab956F774d8ddE8"; // xAXIOM / StakedAxiom
const TOKEN      = "0xf3Ce5dDAAb6C133F9875a4a46C55cf0b58111B07"; // AXIOM
const BLOCKSCOUT = "https://base.blockscout.com/api";
const BASE_RPC   = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const D          = 10n ** 18n;

// ERC-20 / ERC-4626 selectors (4-byte, no args unless noted)
const SEL_TOTAL_SUPPLY  = "0x18160ddd";
const SEL_TOTAL_ASSETS  = "0x01e1d114";
// convertToAssets(uint256) — pass 1e18 to get price-per-share in AXIOM atoms
const SEL_CONVERT_ASSETS = "0x07a2d13a";
const ONE_E18_HEX        = D.toString(16).padStart(64, "0");

// ─── formatters ───────────────────────────────────────────────────────────────

/**
 * Format a raw 18-decimal BigInt to a human-readable string.
 * - For values ≥ 1:  "1,234,567.0000"
 * - For values < 1:  "0.0000044259" (10 decimal places)
 */
function fmt18(rawBigInt) {
  const r = BigInt(rawBigInt);
  const whole  = r / D;
  const fracBn = r % D;
  const fracStr = fracBn.toString().padStart(18, "0");
  if (whole === 0n) {
    return "0." + fracStr.slice(0, 10);
  }
  return whole.toLocaleString("en-US") + "." + fracStr.slice(0, 4);
}

// ─── RPC helpers ──────────────────────────────────────────────────────────────

async function ethCall(data) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to: VAULT, data }, "latest"],
    }),
  });
  if (!r.ok) {
    const err = new Error(`base rpc returned ${r.status}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  const j = await r.json();
  return j.result ? BigInt(j.result) : 0n;
}

async function getVaultStats() {
  const [totalSupplyRaw, totalAssetsRaw, pricePerShareRaw] = await Promise.all([
    ethCall(SEL_TOTAL_SUPPLY),
    ethCall(SEL_TOTAL_ASSETS),
    ethCall(SEL_CONVERT_ASSETS + ONE_E18_HEX),
  ]);
  return { totalSupplyRaw, totalAssetsRaw, pricePerShareRaw };
}

// ─── Blockscout holders ───────────────────────────────────────────────────────

/**
 * Fetch up to `maxFetch` top holders from Blockscout (sorted descending by balance).
 * Uses page-based pagination; stops when a page returns empty or we have enough.
 */
async function getHolders(maxFetch = 50) {
  const PAGE_SIZE = 50;
  const pages = Math.ceil(maxFetch / PAGE_SIZE);
  let all = [];

  for (let page = 1; page <= pages; page++) {
    const params = new URLSearchParams({
      module: "token", action: "getTokenHolders",
      contractaddress: VAULT,
      page: String(page),
      offset: String(PAGE_SIZE),
    });
    const r = await fetch(`${BLOCKSCOUT}?${params}`);
    if (!r.ok) {
      const err = new Error(`blockscout returned ${r.status}`);
      err.httpStatus = 502;
      err.code = "upstream_failed";
      throw err;
    }
    const data = await r.json();
    if (data.status !== "1" || !Array.isArray(data.result) || data.result.length === 0) break;
    all = all.concat(data.result);
    if (all.length >= maxFetch) break;
  }

  return all.slice(0, maxFetch);
}

// ─── public API ───────────────────────────────────────────────────────────────

/**
 * Fetch the xAXIOM stakers leaderboard.
 * @param {number} limit - how many entries to return (1-50)
 */
export async function fetchLeaderboard(limit = 20) {
  const [holders, stats] = await Promise.all([
    getHolders(50),
    getVaultStats(),
  ]);

  const { totalSupplyRaw, totalAssetsRaw, pricePerShareRaw } = stats;

  const leaderboard = holders.map((h, i) => {
    const sharesRaw = BigInt(h.value);
    const pct = totalSupplyRaw > 0n
      ? ((Number(sharesRaw) / Number(totalSupplyRaw)) * 100).toFixed(2) + "%"
      : "0.00%";
    return {
      rank:           i + 1,
      address:        h.address,
      sharesRaw:      sharesRaw.toString(),
      shares:         fmt18(sharesRaw),
      percentOfTotal: pct,
    };
  });

  return {
    vault:            VAULT,
    token:            TOKEN,
    fetchedAt:        new Date().toISOString(),
    totalStakers:     holders.length,
    totalSupplyRaw:   totalSupplyRaw.toString(),
    totalSupply:      fmt18(totalSupplyRaw),
    totalAssetsRaw:   totalAssetsRaw.toString(),
    totalAssets:      fmt18(totalAssetsRaw),
    pricePerShareRaw: pricePerShareRaw.toString(),
    pricePerShare:    fmt18(pricePerShareRaw),
    leaderboard:      leaderboard.slice(0, limit),
  };
}
