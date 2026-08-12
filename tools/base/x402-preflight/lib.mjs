/**
 * x402-preflight — pure library.
 *
 * Safely probes a public HTTPS endpoint and summarizes the x402 payment
 * envelope an autonomous agent would see before spending. No credentials,
 * custom headers, private hosts, or side effects beyond the caller-selected
 * GET/POST probe.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

const DEFAULT_TIMEOUT_MS = 8_000;
const PRIVATE_HOST_RE = /(^localhost$|\.local$|^127\.|^10\.|^0\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[0-1])\.|^\[?::1\]?$)/i;
const IP_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-f:]+\]$/i;

function failSafeUrl(message, code) {
  const e = new Error(message);
  e.httpStatus = 400;
  e.code = code;
  throw e;
}

function stripIpv6Brackets(address) {
  return String(address || "").replace(/^\[|\]$/g, "").toLowerCase();
}

function isUnsafeResolvedAddress(address) {
  const value = stripIpv6Brackets(address);
  const version = isIP(value);
  if (version === 4) {
    const parts = value.split(".").map(Number);
    const [a, b] = parts;
    return a === 0
      || a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
      || a >= 224;
  }
  if (version === 6) {
    return value === "::1"
      || value === "::"
      || value.startsWith("fc")
      || value.startsWith("fd")
      || value.startsWith("fe80:")
      || value.startsWith("ff")
      || value.startsWith("::ffff:10.")
      || value.startsWith("::ffff:127.")
      || value.startsWith("::ffff:169.254.")
      || value.startsWith("::ffff:192.168.")
      || /^::ffff:172\.(1[6-9]|2\d|3[0-1])\./.test(value);
  }
  return true;
}

async function assertSafeUrl(rawUrl) {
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
    failSafeUrl("url must use https://", "https_required");
  }

  const host = url.hostname.toLowerCase();
  if (!host || PRIVATE_HOST_RE.test(host)) {
    failSafeUrl("private, localhost, and link-local hosts are not allowed", "unsafe_host");
  }

  // Numeric public IP literals are blocked too. This keeps the probe on named
  // public services and avoids easy SSRF pivots through obscure address forms.
  if (IP_LITERAL_RE.test(host)) {
    failSafeUrl("IP literal hosts are not allowed; use a public DNS name", "ip_literal_not_allowed");
  }

  let records;
  try {
    records = await dnsLookup(host, { all: true, verbatim: false });
  } catch (err) {
    const e = new Error(`DNS lookup failed for host: ${err.message}`);
    e.httpStatus = 400;
    e.code = "dns_lookup_failed";
    throw e;
  }
  const unsafe = records.find(record => isUnsafeResolvedAddress(record.address));
  if (unsafe) {
    failSafeUrl("host resolves to a private, loopback, link-local, multicast, or reserved address", "unsafe_resolved_host");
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
  // Only current auth surfaces count as Tool Pass evidence. Deprecated holder
  // shortcut headers should not make a target look holder-bypass compatible.
  return /tool pass|tool-pass|eip-3009|siwe|erc721ownerpredicate/.test(`${text} ${auth}`.toLowerCase());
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
  const url = await assertSafeUrl(rawUrl);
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
