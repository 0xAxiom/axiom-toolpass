/**
 * normie-identity — pure library.
 *
 * Two upstream fetches against api.normies.art:
 *   getIdentity(tokenId) — name, type, traits. Free-tier.
 *   getInfo(tokenId)     — agentId, chainId, backstory, greeting,
 *                          personalityTraits, communicationStyle, quirks.
 *                          Premium-tier.
 *
 * Both responses cached in module-scope Maps for 5 min to respect the
 * upstream 60 req/min rate limit. No req/res, no auth. The route wrapper
 * decides whether to call getInfo.
 */

const NORMIES_API = "https://api.normies.art";
const CACHE_TTL_MS = 300_000; // 5 min — respect 60 req/min rate limit
const MAX_CACHE_ENTRIES = 256; // bound module-scope memory under broad token scans

const identityCache = new Map();
const infoCache = new Map();
const identityInflight = new Map();
const infoInflight = new Map();

async function fetchJson(url) {
  let r;
  try {
    r = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    const err = new Error(`normies api unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
    err.httpStatus = 504;
    err.code = "upstream_unavailable";
    err.cause = cause;
    throw err;
  }
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    const err = new Error(`normies api ${r.status}: ${body.slice(0, 200)}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  return r.json();
}

function cached(cache, inflight, key, ttl, fetcher) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.ts < ttl) {
    // Refresh insertion order so frequently used identities survive bounded eviction.
    cache.delete(key);
    cache.set(key, hit);
    return Promise.resolve(hit.data);
  }
  const pending = inflight.get(key);
  if (pending) return pending;

  const request = fetcher().then((data) => {
    cache.set(key, { data, ts: Date.now() });
    while (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    return data;
  }).catch((error) => {
    // Keep the last verified upstream payload available during a transient
    // outage. Never invent a value: this only returns data previously fetched
    // successfully for the same tokenId.
    if (hit) return hit.data;
    throw error;
  }).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, request);
  return request;
}

export async function getIdentity(tokenId) {
  return cached(identityCache, identityInflight, tokenId, CACHE_TTL_MS, () =>
    fetchJson(`${NORMIES_API}/agents/identity/${tokenId}`),
  );
}

export async function getInfo(tokenId) {
  return cached(infoCache, infoInflight, tokenId, CACHE_TTL_MS, () =>
    fetchJson(`${NORMIES_API}/agents/info/${tokenId}`),
  );
}
