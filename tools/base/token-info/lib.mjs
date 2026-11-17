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

/**
 * RPC fallback for token identity.
 *
 * Blockscout is an indexer; Infura is a node. A node can answer what the
 * CONTRACT knows — name, symbol, decimals, totalSupply via eth_call — but it
 * has no holder list, no transfer count and no market data, because none of
 * that exists on chain in queryable form. So this fallback is deliberately
 * partial, and the response says which fields it could not populate rather
 * than passing nulls off as real values.
 */
const RPC_URL = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const ERC20_SELECTORS = {
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
};

async function ethCall(to, data) {
  const r = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to, data }, "latest"],
    }),
  });
  if (!r.ok) throw new Error(`rpc ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

/** ERC-20 string getters return an ABI-encoded string OR a raw bytes32. */
function decodeAbiString(hex) {
  if (!hex || hex === "0x") return null;
  const body = hex.slice(2);
  if (body.length === 64) {
    const s = Buffer.from(body, "hex").toString("utf8").replace(/\0+$/, "").trim();
    return s || null;
  }
  if (body.length >= 128) {
    const len = parseInt(body.slice(64, 128), 16);
    if (!Number.isFinite(len) || len <= 0) return null;
    const s = Buffer.from(body.slice(128, 128 + len * 2), "hex")
      .toString("utf8").replace(/\0+$/, "").trim();
    return s || null;
  }
  return null;
}

async function fetchRpcTokenMeta(address) {
  const [name, symbol, decimals, totalSupply] = await Promise.all([
    ethCall(address, ERC20_SELECTORS.name).then(decodeAbiString).catch(() => null),
    ethCall(address, ERC20_SELECTORS.symbol).then(decodeAbiString).catch(() => null),
    ethCall(address, ERC20_SELECTORS.decimals).then(h => parseInt(h, 16)).catch(() => null),
    ethCall(address, ERC20_SELECTORS.totalSupply).then(h => BigInt(h).toString()).catch(() => null),
  ]);
  // Nothing answered: this address is not a readable ERC-20.
  if (name == null && symbol == null && decimals == null && totalSupply == null) return null;
  return {
    _provider: "rpc",
    name, symbol,
    decimals: Number.isFinite(decimals) ? decimals : null,
    total_supply: totalSupply,
  };
}

export async function getTokenInfo(address) {
  let meta, holdersData;

  try {
    [meta, holdersData] = await Promise.all([
      fetchJSON(`${BLOCKSCOUT}/tokens/${address}`),
      fetchJSON(`${BLOCKSCOUT}/tokens/${address}/holders`),
    ]);
  } catch (err) {
    // Blockscout unreachable (currently a Cloudflare 403). Fall back to the
    // node for the fields a node can actually answer.
    meta = await fetchRpcTokenMeta(address).catch(() => null);
    holdersData = null;
    if (!meta) {
      const e = new Error(`upstream fetch failed: ${err.message}`);
      e.httpStatus = 502;
      e.code = "upstream_failed";
      throw e;
    }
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

  // A paying caller must be able to tell "zero holders" from "this source
  // cannot count holders". Name the gaps explicitly instead of shipping nulls
  // that look like measurements.
  const viaRpc = meta._provider === "rpc";
  const unavailableFields = viaRpc
    ? ["holderCount", "transferCount", "topHolders", "priceUsd",
       "volume24hUsd", "circulatingMarketCapUsd"]
    : [];

  return {
    token: address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    provider: viaRpc ? "base-rpc" : "blockscout",
    partial: viaRpc,
    unavailableFields,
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
