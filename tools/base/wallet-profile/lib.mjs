/**
 * wallet-profile — pure library.
 *
 * Fetches a comprehensive profile for a Base wallet address:
 * ENS name, ETH balance, top-10 ERC-20 token balances, NFT collection count,
 * transaction count, token transfer count, and wallet age (first-seen date).
 *
 * Data sources: Blockscout /api/v2 (free, no key required).
 * No req/res, no auth. The route wrapper handles caching and gating.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const FETCH_TIMEOUT_MS = 8_000;

async function fetchJSON(url) {
  const r = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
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

async function fetchAddressInfo(address) {
  return fetchJSON(`${BLOCKSCOUT}/addresses/${address}`);
}

async function fetchCounters(address) {
  return fetchJSON(`${BLOCKSCOUT}/addresses/${address}/counters`);
}

async function fetchTokenBalances(address) {
  return fetchJSON(`${BLOCKSCOUT}/addresses/${address}/token-balances`);
}

async function fetchOldestTx(address) {
  return fetchJSON(
    `${BLOCKSCOUT}/addresses/${address}/transactions?limit=1&sort=asc&filter=from`,
  );
}

export async function getWalletProfile(address) {
  let info, counters, tokenBalancesRaw, oldestTxData;

  try {
    [info, counters, tokenBalancesRaw, oldestTxData] = await Promise.all([
      fetchAddressInfo(address),
      fetchCounters(address),
      fetchTokenBalances(address),
      fetchOldestTx(address),
    ]);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  if (!info) {
    const e = new Error("wallet address not found on Base");
    e.httpStatus = 404;
    e.code = "address_not_found";
    throw e;
  }

  // ETH balance from coin_balance (string in wei)
  const weiStr = info?.coin_balance || "0";
  const ethBalance =
    weiStr === "0"
      ? "0.000000"
      : (Number(BigInt(weiStr)) / 1e18).toFixed(6);

  const txCount = parseInt(counters?.transactions_count || "0");
  const tokenTransferCount = parseInt(counters?.token_transfers_count || "0");

  // Process token balances
  const tokens = Array.isArray(tokenBalancesRaw) ? tokenBalancesRaw : [];

  // Top 10 ERC-20 holdings (Blockscout order)
  const topTokens = tokens
    .filter(t => t.token?.type === "ERC-20")
    .slice(0, 10)
    .map(t => ({
      address:    t.token?.address  || null,
      symbol:     t.token?.symbol   || null,
      name:       t.token?.name     || null,
      decimals:   t.token?.decimals != null ? parseInt(t.token.decimals) : null,
      rawBalance: t.value || "0",
    }));

  // NFT collection count (distinct ERC-721 / ERC-1155 entries)
  const nftCollectionCount = tokens.filter(
    t => t.token?.type === "ERC-721" || t.token?.type === "ERC-1155",
  ).length;

  // Wallet age: oldest outgoing tx timestamp
  const items = oldestTxData?.items;
  let walletFirstSeenAt = null;
  let walletAgeDays = null;
  if (Array.isArray(items) && items.length > 0 && items[0].timestamp) {
    const ts = new Date(items[0].timestamp);
    walletFirstSeenAt = ts.toISOString();
    walletAgeDays = Math.floor((Date.now() - ts.getTime()) / 86_400_000);
  }

  return {
    address,
    chain:              "base",
    fetchedAt:          new Date().toISOString(),
    ens:                info?.ens_domain_name || null,
    label:              info?.name            || null,
    isContract:         info?.is_contract     || false,
    ethBalance,
    txCount,
    tokenTransferCount,
    nftCollectionCount,
    topTokens,
    walletFirstSeenAt,
    walletAgeDays,
  };
}
