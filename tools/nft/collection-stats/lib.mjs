/**
 * collection-stats — pure library.
 *
 * Pulls OpenSea collection + stats + best-offers and folds them into a
 * single collection health snapshot. No req/res, no auth.
 *
 * The route wrapper handles input validation, gating, caching, and HTTP.
 */

const BASE = "https://api.opensea.io/api/v2";
const OPENSEA_KEY = process.env.OPENSEA_API_KEY || "";

const OPENSEA_FEE_ADDR = "0x0000a26b00c1f0df003000390027140000faa719";

function osHeaders() {
  const h = { accept: "application/json" };
  if (OPENSEA_KEY) h["x-api-key"] = OPENSEA_KEY;
  return h;
}

async function osGet(path) {
  const res = await fetch(`${BASE}${path}`, { headers: osHeaders() });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 120)}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  return res.json();
}

export async function fetchStats(slug) {
  const [col, stats, offers] = await Promise.all([
    osGet(`/collections/${slug}`),
    osGet(`/collections/${slug}/stats`),
    osGet(`/offers/collection/${slug}/best?limit=5`).catch(() => ({ offers: [] })),
  ]);

  const s = stats.total || {};
  const d1 = stats.intervals?.find((i) => i.interval === "one_day") || {};

  const creatorRoyaltyPct =
    col.fees
      ?.filter((f) => f.required && f.recipient?.toLowerCase() !== OPENSEA_FEE_ADDR)
      .reduce((sum, f) => sum + (f.fee || 0), 0) ?? 0;
  const protocolFeePct =
    col.fees
      ?.filter((f) => f.required && f.recipient?.toLowerCase() === OPENSEA_FEE_ADDR)
      .reduce((sum, f) => sum + (f.fee || 0), 0) ?? 0;

  const topBids = (offers.offers || []).map((o) => {
    const priceWei = o.price?.value || o.current_price || "0";
    return Number(BigInt(priceWei)) / 1e18;
  });

  const totalSupply = col.total_supply ?? null;
  const owners = s.num_owners ?? null;
  const ownershipPct = totalSupply && owners ? Math.round((owners / totalSupply) * 100) : null;

  return {
    slug,
    name: col.name || slug,
    chain: col.contracts?.[0]?.chain || "ethereum",
    contract: col.contracts?.[0]?.address || null,
    totalSupply,
    owners,
    ownershipPct,
    floorEth: d1.floor_price ?? s.floor_price ?? null,
    floorUsd: d1.floor_price_usd ?? s.floor_price_usd ?? null,
    volume24hEth: d1.volume ?? null,
    volumeUsd24h: d1.volume_usd ?? null,
    sales24h: d1.sales ?? null,
    avgPrice24hEth: d1.average_price ?? null,
    allTimeVolumeEth: s.volume ?? null,
    creatorRoyaltyPct,
    protocolFeePct,
    topBidsEth: topBids,
    bidFloorEth: topBids[0] ?? null,
    fetchedAt: new Date().toISOString(),
  };
}
