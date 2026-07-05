/**
 * x402-preflight — pure library.
 *
 * Safely probes a public HTTPS endpoint and summarizes the x402 payment
 * envelope an autonomous agent would see before spending. No credentials,
 * custom headers, private hosts, or side effects beyond the caller-selected
 * GET/POST probe.
 */

const DEFAULT_TIMEOUT_MS = 8_000;
const PRIVATE_HOST_RE = /(^localhost$|\.local$|^127\.|^10\.|^0\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[0-1])\.|^\[?::1\]?$)/i;
const IP_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-f:]+\]$/i;

function assertSafeUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    const e = new Error("url must be an absolute HTTPS URL");
    e.httpStatus = 400;
    e.code = "invalid_url";
    throw e;
  }

  if (url.protocol !== "https:") {
    const e = new Error("url must use https://");
    e.httpStatus = 400;
    e.code = "https_required";
    throw e;
  }

  const host = url.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host)) {
    const e = new Error("private, localhost, and link-local hosts are not allowed");
    e.httpStatus = 400;
    e.code = "unsafe_host";
    throw e;
  }

  // Numeric public IP literals are blocked too. This keeps the probe on named
  // public services and avoids easy SSRF pivots through obscure address forms.
  if (IP_LITERAL_RE.test(host)) {
    const e = new Error("IP literal hosts are not allowed; use a public DNS name");
    e.httpStatus = 400;
    e.code = "ip_literal_not_allowed";
    throw e;
  }

  url.username = "";
  url.password = "";
  return url;
}

function pickHeader(headers, name) {
  return headers.get(name) || headers.get(name.toLowerCase()) || null;
}

function parseJsonSafe(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function extractPaymentRequirements(status, headers, json) {
  const headerPayload = pickHeader(headers, "x-payment-required") || pickHeader(headers, "x-402-payment-required");
  const headerJson = parseJsonSafe(headerPayload);

  const candidates = [
    json?.paymentRequirements,
    json?.accepts,
    json?.requirements,
    json?.x402?.paymentRequirements,
    headerJson?.paymentRequirements,
    headerJson?.accepts,
    headerJson,
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === "object" && Array.isArray(candidate.accepts)) return candidate.accepts;
  }

  return status === 402 ? [] : null;
}

function normalizeRequirement(req) {
  if (!req || typeof req !== "object") return null;
  const amountRaw = req.maxAmountRequired ?? req.amount ?? req.price ?? req.maxAmount ?? null;
  return {
    scheme: req.scheme ?? req.type ?? null,
    network: req.network ?? req.chain ?? null,
    asset: req.asset ?? req.token ?? null,
    payTo: req.payTo ?? req.recipient ?? null,
    maxAmountRequired: amountRaw == null ? null : String(amountRaw),
    resource: req.resource ?? null,
    description: req.description ?? null,
    mimeType: req.mimeType ?? null,
    outputSchema: req.outputSchema ? true : false,
    rawKeys: Object.keys(req).sort(),
  };
}

function inferToolPass(json, headers) {
  const text = JSON.stringify(json || {}).toLowerCase();
  const auth = pickHeader(headers, "www-authenticate") || "";
  return /tool pass|tool-pass|x-pass-holder|eip-3009|siwe|erc721ownerpredicate/.test(`${text} ${auth}`.toLowerCase());
}

function amountToUsdc(amount) {
  if (amount == null) return null;
  const s = String(amount);
  if (!/^\d+$/.test(s)) return null;
  try {
    const n = Number(BigInt(s)) / 1_000_000;
    return Number.isFinite(n) ? Number(n.toFixed(6)) : null;
  } catch {
    return null;
  }
}

export async function preflightX402({ url: rawUrl, method = "POST", body = {}, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = assertSafeUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  let res;
  let text = "";
  try {
    res = await fetch(url, {
      method,
      signal: controller.signal,
      redirect: "manual",
      headers: method === "POST" ? { accept: "application/json", "content-type": "application/json" } : { accept: "application/json" },
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
    text = await res.text();
  } catch (err) {
    const e = new Error(err.name === "AbortError" ? "preflight timed out" : `preflight failed: ${err.message}`);
    e.httpStatus = err.name === "AbortError" ? 504 : 502;
    e.code = err.name === "AbortError" ? "upstream_timeout" : "upstream_failed";
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const json = parseJsonSafe(text);
  const requirements = extractPaymentRequirements(res.status, res.headers, json);
  const normalized = Array.isArray(requirements) ? requirements.map(normalizeRequirement).filter(Boolean) : [];
  const usdcAmounts = normalized.map(r => amountToUsdc(r.maxAmountRequired)).filter(v => v != null);

  return {
    url: url.toString(),
    method,
    status: res.status,
    ok: res.ok,
    paymentRequired: res.status === 402 || normalized.length > 0,
    contentType: pickHeader(res.headers, "content-type"),
    x402Version: pickHeader(res.headers, "x-402-version") || json?.x402Version || json?.version || null,
    acceptsToolPassAuth: inferToolPass(json, res.headers),
    requirementCount: normalized.length,
    requirements: normalized,
    cheapestUsdc: usdcAmounts.length ? Math.min(...usdcAmounts) : null,
    networks: [...new Set(normalized.map(r => r.network).filter(Boolean))],
    schemes: [...new Set(normalized.map(r => r.scheme).filter(Boolean))],
    payTo: [...new Set(normalized.map(r => r.payTo).filter(Boolean))],
    retryable: res.status === 402 || res.status === 429 || res.status >= 500,
    latencyMs: Date.now() - started,
    fetchedAt: new Date().toISOString(),
    evidence: {
      responseStatus: res.status,
      headersSeen: ["content-type", "x-402-version", "www-authenticate"].filter(h => pickHeader(res.headers, h)),
      bodyBytes: text.length,
      bodyJson: Boolean(json),
    },
  };
}
