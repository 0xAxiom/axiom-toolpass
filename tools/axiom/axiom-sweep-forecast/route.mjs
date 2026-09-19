/**
 * axiom-sweep-forecast — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/axiom-sweep-forecast.mjs (3-line shim).
 *
 * Paid x402: $0.02 USDC per call (AXIOM Tool Pass holders bypass via SIWE).
 * Given an OpenSea collection slug, returns floor, sweep ladder, listings
 * depth, velocity, bounded 24h floor-pressure estimate, and listing-depth grade.
 */

import { z } from "zod";

const OPENSEA_API_KEY = process.env.OPENSEA_API_KEY || "";
const OPENSEA_BASE    = "https://api.opensea.io/api/v2";

const SWEEP_SIZES        = [1, 5, 10, 25];
const LISTING_FETCH_CAP  = 100;     // cap pages of listings to pull
const LISTING_PAGE_SIZE  = 50;
const EVENT_FETCH_CAP    = 100;     // cap pages of sale events to pull
const EVENT_PAGE_SIZE    = 50;
const PROJECTION_CAP_PCT = 0.25;    // 24h forward floor capped ±25%

function headers() {
  const h = { "accept": "application/json" };
  if (OPENSEA_API_KEY) h["X-API-KEY"] = OPENSEA_API_KEY;
  return h;
}

async function getStats(collection) {
  const url = `${OPENSEA_BASE}/collections/${encodeURIComponent(collection)}/stats`;
  const r = await fetch(url, { headers: headers() });
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`opensea stats ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.json();
}

async function getCollection(collection) {
  const url = `${OPENSEA_BASE}/collections/${encodeURIComponent(collection)}`;
  const r = await fetch(url, { headers: headers() });
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`opensea collection ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.json();
}

async function fetchListings(collection, limit) {
  const all = [];
  let cursor;
  let pages = 0;
  while (pages < LISTING_FETCH_CAP && all.length < limit) {
    const params = new URLSearchParams({
      limit: String(Math.min(LISTING_PAGE_SIZE, limit - all.length)),
    });
    if (cursor) params.set("next", cursor);
    const url = `${OPENSEA_BASE}/listings/collection/${encodeURIComponent(collection)}/all?${params}`;
    const r = await fetch(url, { headers: headers() });
    if (!r.ok) {
      const body = await r.text();
      throw new Error(`opensea listings ${r.status}: ${body.slice(0, 200)}`);
    }
    const data = await r.json();
    const items = data.listings || [];
    if (!items.length) break;
    for (const l of items) all.push(l);
    cursor = data.next;
    pages++;
    if (!cursor) break;
  }
  return all;
}

async function fetchSaleEvents(collection, sinceSec) {
  const all = [];
  let cursor;
  let pages = 0;
  while (pages < EVENT_FETCH_CAP) {
    const params = new URLSearchParams({
      event_type: "sale",
      limit: String(EVENT_PAGE_SIZE),
      occurred_after: String(sinceSec),
    });
    if (cursor) params.set("next", cursor);
    const url = `${OPENSEA_BASE}/events/collection/${encodeURIComponent(collection)}?${params}`;
    const r = await fetch(url, { headers: headers() });
    if (!r.ok) {
      // Events endpoint is supplementary — 404 (sparse collection) and
      // 429 (rate-limited) both fall back to stats-derived sales count.
      if (r.status === 404 || r.status === 429) break;
      const body = await r.text();
      throw new Error(`opensea events ${r.status}: ${body.slice(0, 200)}`);
    }
    const data = await r.json();
    const items = data.asset_events || [];
    if (!items.length) break;
    for (const e of items) all.push(e);
    cursor = data.next;
    pages++;
    if (!cursor) break;
  }
  return all;
}

function listingPriceEth(listing) {
  const cur = listing?.price?.current;
  if (!cur || !cur.value) return null;
  // OpenSea returns base units; ETH/WETH are 18 decimals.
  const decimals = Number(cur.decimals ?? 18);
  const symbol   = String(cur.currency || "").toUpperCase();
  if (symbol && symbol !== "ETH" && symbol !== "WETH") return null;
  try {
    const v = BigInt(cur.value);
    const whole = Number(v / 10n ** BigInt(decimals));
    const frac  = Number(v % 10n ** BigInt(decimals)) / Number(10n ** BigInt(decimals));
    return whole + frac;
  } catch {
    return null;
  }
}

function eventPriceEth(ev) {
  const p = ev?.payment;
  if (!p || !p.quantity) return null;
  const decimals = Number(p.decimals ?? 18);
  const symbol   = String(p.symbol || "").toUpperCase();
  if (symbol && symbol !== "ETH" && symbol !== "WETH") return null;
  try {
    const v = BigInt(p.quantity);
    const whole = Number(v / 10n ** BigInt(decimals));
    const frac  = Number(v % 10n ** BigInt(decimals)) / Number(10n ** BigInt(decimals));
    return whole + frac;
  } catch {
    return null;
  }
}

function buildLadder(priceEthList, floor) {
  // 5% bands above floor, up to +50%.
  const bands = [];
  for (let pct = 0; pct < 50; pct += 5) {
    const lo = floor * (1 + pct / 100);
    const hi = floor * (1 + (pct + 5) / 100);
    const count = priceEthList.filter(p => p >= lo && p < hi).length;
    bands.push({ band: `+${pct}-${pct + 5}%`, lo, hi, count });
  }
  return bands;
}

function sweepCosts(sortedPrices) {
  const out = {};
  for (const n of SWEEP_SIZES) {
    const slice = sortedPrices.slice(0, n);
    if (slice.length < n) {
      out[n] = { available: slice.length, costEth: slice.reduce((a, b) => a + b, 0), incomplete: true };
    } else {
      const cost = slice.reduce((a, b) => a + b, 0);
      out[n] = {
        available: n,
        costEth: cost,
        avgEth:  cost / n,
        topEth:  slice[slice.length - 1],
      };
    }
  }
  return out;
}

function projectFloor(floor, saleCount24h, listingCount24h, activeListings) {
  if (!floor || !Number.isFinite(floor) || floor <= 0) return null;
  const denom = Math.max(activeListings, 1);
  const raw   = (saleCount24h - listingCount24h) / denom;
  const cap   = Math.max(-PROJECTION_CAP_PCT, Math.min(PROJECTION_CAP_PCT, raw));
  return {
    floorEth:     floor * (1 + cap),
    movePct:      cap,
    capped:       cap !== raw,
    burnSignal:   raw,
    interpretation: cap > 0.02 ? "demand-positive" : cap < -0.02 ? "supply-heavy" : "balanced",
  };
}

function gradeDepth(ladderBands) {
  // Sum the first two bands (0-10% above floor).
  const near = ladderBands.slice(0, 2).reduce((a, b) => a + b.count, 0);
  if (near < 10) return { grade: "thin",   nearFloorCount: near, note: "Near-floor inventory is sparse; small purchases can materially change displayed floor." };
  if (near < 40) return { grade: "normal", nearFloorCount: near, note: "Near-floor inventory has a typical buffer." };
  return            { grade: "thick",  nearFloorCount: near, note: "Near-floor inventory is dense; supply pressure is elevated." };
}

export async function getSweepForecast({ collection } = {}) {
  if (!collection || typeof collection !== "string") {
    throw new Error("collection slug is required");
  }
  if (!OPENSEA_API_KEY) {
    throw new Error("OPENSEA_API_KEY not configured");
  }

  const fetchedAt = new Date().toISOString();
  const nowSec    = Math.floor(Date.now() / 1000);
  const since24h  = nowSec - 86400;

  const [statsResp, collResp, listings, sales] = await Promise.all([
    getStats(collection),
    getCollection(collection),
    fetchListings(collection, LISTING_PAGE_SIZE * LISTING_FETCH_CAP),
    fetchSaleEvents(collection, since24h),
  ]);

  // OpenSea stats shape varies by collection — pull defensively.
  const totalStats = statsResp?.total || {};
  const floor      = Number(statsResp?.total?.floor_price ?? totalStats.floor_price ?? 0) || 0;
  const floorSym   = String(statsResp?.total?.floor_price_symbol || totalStats.floor_price_symbol || "ETH");
  const volume24h  = Number(statsResp?.intervals?.find?.(i => i.interval === "one_day")?.volume ?? 0) || 0;
  const sales24h   = Number(statsResp?.intervals?.find?.(i => i.interval === "one_day")?.sales ?? sales.length) || sales.length;

  const collectionName = collResp?.name || collection;
  const chain          = collResp?.contracts?.[0]?.chain || "ethereum";

  // Build sweep ladder from listings.
  const prices = listings
    .map(listingPriceEth)
    .filter(p => p != null && p > 0)
    .sort((a, b) => a - b);

  const sweep      = sweepCosts(prices);
  const ladder     = buildLadder(prices, floor || prices[0] || 0);
  const depthGrade = gradeDepth(ladder);

  // 24h created-listings count: we don't have a direct OpenSea endpoint for
  // "listings created in last 24h" without a separate event scrape — use
  // active-listings count as a proxy for supply pressure for now and document.
  // Refinement plan: also call /events?event_type=order with a 24h window.
  const listingCount24hProxy = Math.round(prices.length * 0.10); // ~10% of active = rough turnover proxy

  const projection = projectFloor(floor, sales24h, listingCount24hProxy, prices.length);

  // Sale-price stats from event feed (more reliable than stats endpoint
  // for thin collections).
  const salePrices = sales.map(eventPriceEth).filter(p => p != null && p > 0);
  const avgSale24h = salePrices.length ? salePrices.reduce((a, b) => a + b, 0) / salePrices.length : null;

  return {
    collection: {
      slug: collection,
      name: collectionName,
      chain,
    },
    fetchedAt,
    floor: {
      eth:    floor,
      symbol: floorSym,
    },
    volume24h: {
      eth:    volume24h,
      sales:  sales24h,
      avgSaleEth: avgSale24h,
    },
    listings: {
      active:    prices.length,
      cheapest:  prices[0] ?? null,
      median:    prices[Math.floor(prices.length / 2)] ?? null,
      ladder,
      depth:     depthGrade,
    },
    sweep,
    projection,
    methodology: {
      listingFetchCap: LISTING_PAGE_SIZE * LISTING_FETCH_CAP,
      eventFetchCap:   EVENT_PAGE_SIZE * EVENT_FETCH_CAP,
      projectionCapPct: PROJECTION_CAP_PCT,
      listingCount24h:  "active-listings × 10% turnover proxy (events-based refinement queued)",
    },
  };
}

const ENDPOINT = "https://www.clawbots.org/api/tools/axiom-sweep-forecast";

const inputsZod = z.object({
  collection: z.string().min(1).max(200),
}).strict();

export const tool = {
  slug: "axiom-sweep-forecast",
  version: "1.0.0",
  displayName: "NFT Sweep Forecast",
  description:
    "NFT collection liquidity evidence endpoint. Given an OpenSea collection slug, returns current floor, floor-up cost ladder for 1/5/10/25 items, listings depth by 5% price bands, 24h velocity, and a bounded floor-pressure estimate for caller review. It reports evidence only; execution and trading decisions remain outside the Tool Pass response. $0.02 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "axiom",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["nft", "opensea", "sweep", "floor", "forecast", "listings"],

  inputs: {
    type: "object",
    properties: {
      collection: {
        type: "string",
        description: "OpenSea collection slug (e.g. 'normies')",
      },
    },
    required: ["collection"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      collection: { type: "object" },
      fetchedAt:  { type: "string", format: "date-time" },
      floor:      { type: "object" },
      volume24h:  { type: "object" },
      listings:   { type: "object" },
      sweep:      { type: "object" },
      projection: { type: "object" },
    },
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "base",
      description: "NFT sweep forecast — floor projection + sweep ladder",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 10 }, perWallet: { rpm: 60 } },

  cache: {
    keyFields:  ["collection"],
    ttlMs:      120_000,
    cdnMaxAge:  120,
    cdnSMaxAge: 120,
    swrSec:     240,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 134 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getSweepForecast({ collection: input.collection });
}
