/**
 * wallet-holdings — pure API logic. Called by route.mjs handler.
 *
 * Original CLI source: 0xAxiom/opensea-tools/tools/wallet-holdings.mjs.
 * Adapter changes:
 *   - API key from process.env.OPENSEA_API_KEY.
 *   - Returns structured data only; no terminal rendering.
 *   - ETH_USD hard-coded fallback removed — caller resolves USD if needed.
 *   - Bounded by maxPages (request param) to avoid runaway billing on whales.
 */

const BASE = "https://api.opensea.io/api/v2";

function requireKey() {
  const k = process.env.OPENSEA_API_KEY;
  if (!k) throw new Error("OPENSEA_API_KEY env var not set");
  return k;
}

async function osGet(path, apiKey) {
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    headers: { "x-api-key": apiKey, accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 120)}`);
  }
  return res.json();
}

async function fetchAllNfts(address, chain, apiKey, maxPages) {
  const nfts = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const qs = `limit=200${cursor ? `&next=${encodeURIComponent(cursor)}` : ""}`;
    const data = await osGet(`/chain/${chain}/account/${address}/nfts?${qs}`, apiKey);
    if (data.nfts) nfts.push(...data.nfts);
    if (!data.next) break;
    cursor = data.next;
  }
  return nfts;
}

async function fetchFloor(slug, apiKey) {
  try {
    const data = await osGet(`/collections/${slug}/stats`, apiKey);
    return {
      floor: data.total?.floor_price ?? null,
      symbol: data.total?.floor_price_symbol ?? "ETH",
    };
  } catch {
    return { floor: null, symbol: "ETH" };
  }
}

export async function fetchWalletHoldings({ address, chain = "ethereum", limit, maxPages = 5 }) {
  const apiKey = requireKey();

  const nfts = await fetchAllNfts(address, chain, apiKey, maxPages);

  if (nfts.length === 0) {
    return {
      address,
      chain,
      totalNfts: 0,
      totalCollections: 0,
      estimatedTotalEth: null,
      nftsWithoutFloor: 0,
      collections: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  const bySlug = new Map();
  for (const nft of nfts) {
    const slug = nft.collection || "unknown";
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(nft);
  }

  // Floor lookups batched to respect rate limits.
  const slugs = [...bySlug.keys()];
  const floors = new Map();
  const BATCH = 10;
  for (let i = 0; i < slugs.length; i += BATCH) {
    const batch = slugs.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((s) => fetchFloor(s, apiKey)));
    for (let j = 0; j < batch.length; j++) floors.set(batch[j], results[j]);
  }

  const rows = [];
  let totalEth = 0;
  let totalFloorless = 0;

  for (const [slug, items] of bySlug) {
    const { floor, symbol } = floors.get(slug) || { floor: null, symbol: "ETH" };
    const count = items.length;
    const valueEth = floor != null && symbol === "ETH" ? floor * count : null;
    if (valueEth != null) totalEth += valueEth;
    else totalFloorless += count;

    rows.push({
      collection: slug,
      count,
      floorEth: symbol === "ETH" ? floor : null,
      floorRaw: floor,
      floorSymbol: symbol,
      estimatedValueEth: valueEth,
      tokens: items.map((n) => ({
        id: n.identifier,
        name: n.name ?? null,
        url: n.opensea_url ?? null,
      })),
    });
  }

  rows.sort((a, b) => (b.estimatedValueEth ?? -1) - (a.estimatedValueEth ?? -1));

  const displayRows = limit ? rows.slice(0, limit) : rows;

  return {
    address,
    chain,
    totalNfts: nfts.length,
    totalCollections: rows.length,
    estimatedTotalEth: Math.round(totalEth * 10000) / 10000,
    nftsWithoutFloor: totalFloorless,
    collections: displayRows,
    truncated: limit != null && rows.length > limit,
    fetchedAt: new Date().toISOString(),
  };
}
