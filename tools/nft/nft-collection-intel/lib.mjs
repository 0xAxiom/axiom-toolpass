/**
 * nft-collection-intel — pure library.
 *
 * Fetches OpenSea v2 collection metadata, stats, and best listings,
 * then derives heuristic flags + signals + sweep probability.
 *
 * No req/res, no auth. Route wrapper handles HTTP concerns.
 */

const OPENSEA_API = "https://api.opensea.io/api/v2";
const OPENSEA_KEY = process.env.OPENSEA_API_KEY || "";

function osHeaders() {
  const h = { accept: "application/json" };
  if (OPENSEA_KEY) h["x-api-key"] = OPENSEA_KEY;
  return h;
}

async function fetchCollection(slug) {
  const r = await fetch(`${OPENSEA_API}/collections/${slug}`, { headers: osHeaders() });
  if (!r.ok) return null;
  return r.json();
}

async function fetchCollectionStats(slug) {
  const r = await fetch(`${OPENSEA_API}/collections/${slug}/stats`, { headers: osHeaders() });
  if (!r.ok) return null;
  return r.json();
}

async function fetchListings(slug) {
  const r = await fetch(`${OPENSEA_API}/listings/collection/${slug}/best?limit=20`, { headers: osHeaders() });
  if (!r.ok) return [];
  const j = await r.json();
  return j.listings || [];
}

function analyzeCollection(info, stats, listings) {
  const flags = [];
  const signals = [];
  const total = stats?.total || {};

  const floor = total.floor_price ?? null;
  const floorCurrency = total.floor_price_symbol ?? "ETH";

  const interval1d  = stats?.intervals?.find(i => i.interval === "one_day")    || {};
  const interval7d  = stats?.intervals?.find(i => i.interval === "seven_day")  || {};
  const interval30d = stats?.intervals?.find(i => i.interval === "thirty_day") || {};

  const vol24h  = interval1d.volume  ?? 0;
  const vol7d   = interval7d.volume  ?? 0;
  const vol30d  = interval30d.volume ?? 0;

  const sales24h = interval1d.sales ?? 0;
  const avgPrice = interval1d.average_price ?? interval7d.average_price ?? 0;

  const numOwners = total.num_owners ?? 0;
  const totalSupply = total.count ?? info?.total_supply ?? 0;
  const ownershipRatio = totalSupply > 0 ? (numOwners / totalSupply) : 0;

  if (ownershipRatio > 0.7) signals.push(`${(ownershipRatio * 100).toFixed(0)}% unique ownership (widely held)`);
  else if (ownershipRatio < 0.2) flags.push(`only ${(ownershipRatio * 100).toFixed(0)}% unique ownership (concentrated)`);

  const listingCount = listings.length;
  if (listingCount < 3 && totalSupply > 100) signals.push("thin listings (potential supply squeeze)");
  if (listingCount > 15) flags.push("deep sell wall");

  if (floor && avgPrice && floor > 0) {
    const ratio = avgPrice / floor;
    if (ratio > 5) flags.push(`avg price ${ratio.toFixed(1)}x floor (possible wash trading)`);
  }

  let sweepProbability = "low";
  if (listingCount === 0) {
    sweepProbability = "none";
  } else if (listingCount < 5 && floor > 0 && vol24h > floor * 10) {
    sweepProbability = "high";
  } else if (listingCount < 10 && floor > 0 && vol24h > floor * 5) {
    sweepProbability = "medium";
  }

  return {
    floor: floor ? { price: floor, currency: floorCurrency } : null,
    volume: { last24h: vol24h, last7d: vol7d, last30d: vol30d },
    sales: { last24h: sales24h, averagePrice: avgPrice },
    holders: { uniqueOwners: numOwners, totalSupply, ownershipRatio: Math.round(ownershipRatio * 100) + "%" },
    listings: { count: listingCount, sweepProbability },
    flags,
    signals,
  };
}

export async function getCollectionIntel(slug, chain) {
  const [info, stats, listings] = await Promise.all([
    fetchCollection(slug),
    fetchCollectionStats(slug),
    fetchListings(slug),
  ]);

  if (!info && !stats) {
    const err = new Error(`collection "${slug}" not found on OpenSea`);
    err.httpStatus = 502;
    err.code = "upstream_rejected";
    throw err;
  }

  const analysis = analyzeCollection(info, stats, listings);

  return {
    collection: slug,
    chain: chain || info?.collection || "ethereum",
    fetchedAt: new Date().toISOString(),
    name: info?.name || slug,
    description: info?.description?.slice(0, 200) || null,
    imageUrl: info?.image_url || null,
    ...analysis,
    topListings: listings.slice(0, 5).map(l => ({
      tokenId: l.protocol_data?.parameters?.offer?.[0]?.identifierOrCriteria || null,
      price: l.price?.current?.value ? (Number(l.price.current.value) / 1e18).toFixed(4) : null,
      currency: l.price?.current?.currency || "ETH",
    })),
  };
}
