/**
 * bankr-leaderboard — upstream fetcher + normalizer.
 *
 * Wraps https://api.bankr.bot/leaderboard/rankings with a small module-scope
 * cache. Normalizes upstream trader objects into the flatter shape that the
 * tool route returns to agent consumers.
 *
 * Zero dependencies — pure fetch.
 */

const UPSTREAM = "https://api.bankr.bot";

/** @typedef {"24h"|"7d"|"30d"|"total"} Timeframe */
/** @typedef {"total"|"staking"|"bnkr"|"mindshare"|"earn"|"partner"|"pnl"|"nft"|"referral"} SortType */

export const TIMEFRAMES = ["24h", "7d", "30d", "total"];
export const SORTS = [
  "total", "staking", "bnkr", "mindshare", "earn", "partner", "pnl", "nft", "referral",
];

const TTL_MS = 10 * 60 * 1000; // 10 min — leaderboard moves slowly
const cache  = new Map();      // `${timeframe}:${sort}` → { value, expires }

function normalize(t) {
  return {
    rank:         t.rank,
    handle:       t.username,
    x_id:         t.accountId,
    pfp_url:      t.profileImageUrl,
    score:        t.totalScore,
    breakdown: {
      staking_usd: t.scores?.staking?.raw   ?? 0,
      bnkr_usd:    t.scores?.bnkr?.raw      ?? 0,
      booster_raw: t.scores?.partner?.raw   ?? 0,
      pnl_usd:     t.scores?.pnl?.raw       ?? 0,
      nft_count:   Math.round(t.scores?.nft?.raw ?? 0),
      mindshare:   t.scores?.mindshare?.raw ?? 0,
      earn_usd:    t.scores?.earn?.raw      ?? 0,
      referral:    t.scores?.referral?.raw  ?? 0,
    },
    profile_url:  `https://bankr.bot/leaderboard/profile/x/${t.accountId}`,
  };
}

/**
 * Fetch (or hit cache for) the upstream ranking for a (timeframe, sort) combo.
 * Throws an Error with `httpStatus=502` + `code="upstream_failed"` on failure
 * so createRoute can render the standard envelope.
 *
 * @param {Timeframe} timeframe
 * @param {SortType} sort
 * @returns {Promise<{ fetched_at: string, traders: Array<object> }>}
 */
export async function fetchRankings(timeframe, sort) {
  const key = `${timeframe}:${sort}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const url = `${UPSTREAM}/leaderboard/rankings?timeframe=${timeframe}&limit=20&type=${sort}`;
  let res;
  try {
    res = await fetch(url, { headers: { accept: "application/json" } });
  } catch (err) {
    const e = new Error(`upstream bankr.bot fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`upstream bankr.bot returned HTTP ${res.status}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }
  const body  = await res.json();
  const value = {
    fetched_at: new Date().toISOString(),
    traders: (body?.data ?? []).map(normalize),
  };
  cache.set(key, { value, expires: Date.now() + TTL_MS });
  return value;
}
