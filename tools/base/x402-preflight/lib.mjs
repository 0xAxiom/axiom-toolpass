/**
 * x402-preflight — pure library.
 *
 * Safely probes a public HTTPS endpoint and summarizes the x402 payment
 * envelope an autonomous agent would see before spending. No credentials,
 * custom headers, private hosts, or side effects beyond the caller-selected
 * GET/POST probe.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { createHash } from "node:crypto";
import { isIP } from "node:net";

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_TIMEOUT_MS = 12_000;
const MAX_BODY_BYTES = 262_144;
const MAX_REQUEST_BODY_BYTES = 16_384;
const MAX_REQUEST_BODY_KEYS = 128;
const MAX_REQUEST_BODY_DEPTH = 8;
const PRIVATE_HOST_RE = /(^localhost$|\.local$|^127\.|^10\.|^0\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[0-1])\.|^\[?::1\]?$)/i;
const IP_LITERAL_RE = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[[0-9a-f:]+\]$/i;
const BASE_NETWORK_ALIASES = new Set(["base", "eip155:8453", "8453"]);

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
      || (a === 192 && b === 0 && parts[2] === 2)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && parts[2] === 100)
      || (a === 203 && b === 0 && parts[2] === 113)
      || (a === 100 && b >= 64 && b <= 127)
      || a >= 224;
  }
  if (version === 6) {
    if (value.startsWith("::ffff:")) return isUnsafeResolvedAddress(value.slice(7));
    return value === "::1"
      || value === "::"
      || value.startsWith("fc")
      || value.startsWith("fd")
      || value.startsWith("fe80:")
      || value.startsWith("2001:db8:")
      || value.startsWith("2001:0000:")
      || value.startsWith("ff")
      || value.startsWith("::ffff:10.")
      || value.startsWith("::ffff:127.")
      || value.startsWith("::ffff:169.254.")
      || value.startsWith("::ffff:192.168.")
      || /^::ffff:172\.(1[6-9]|2\d|3[0-1])\./.test(value);
  }
  return true;
}

export { isUnsafeResolvedAddress, normalizeRequirement, evaluateCallerExpectations };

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

  if (url.username || url.password) {
    failSafeUrl("URL credentials are not allowed; use an HTTPS URL without userinfo", "url_credentials_not_allowed");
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

function parseJsonOrBase64Json(text) {
  if (!text || typeof text !== "string") return null;
  const trimmed = text.trim();
  const dataUrlMatch = trimmed.match(/^data:[^,]*;base64,(.+)$/i);
  const candidates = [dataUrlMatch?.[1], trimmed].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const decoded = Buffer.from(candidate, "base64").toString("utf8");
      const parsed = parseJsonSafe(decoded);
      if (parsed) return parsed;
    } catch {}
    try {
      const decoded = Buffer.from(candidate, "base64url").toString("utf8");
      const parsed = parseJsonSafe(decoded);
      if (parsed) return parsed;
    } catch {}
  }
  try {
    return parseJsonSafe(trimmed);
  } catch {
    return null;
  }
}

function parsePaymentResponse(headers) {
  const raw = pickHeader(headers, "payment-response") || pickHeader(headers, "x-payment-response");
  if (!raw) return { present: false, parseable: false, raw: null, payload: null };
  const payload = parseJsonOrBase64Json(raw);
  return {
    present: true,
    parseable: Boolean(payload),
    raw: null,
    payload: payload && typeof payload === "object" ? {
      success: payload.success ?? (payload.status === "settled" ? true : null),
      status: payload.status ?? null,
      transaction: payload.transaction ?? payload.txHash ?? payload.tx_hash ?? null,
      network: normalizeNetwork(payload.network),
      error: payload.error ?? null,
      rawKeys: Object.keys(payload).sort(),
    } : null,
  };
}

function isRawJsonHeaderPayload(value) {
  return typeof value === "string" && /^[\s]*[{[]/.test(value) && Boolean(parseJsonSafe(value));
}

function pickIntegrityField(raw, value, camel, headerName = camel) {
  return raw?.[camel]
    ?? raw?.[headerName]
    ?? value?.[camel]
    ?? value?.[headerName]
    ?? null;
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(v => String(v)).filter(Boolean);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function normalizeNetwork(value) {
  if (value == null || value === "") return null;
  const s = String(value).trim().toLowerCase();
  if (BASE_NETWORK_ALIASES.has(s)) return "eip155:8453";
  if (/^0x[0-9a-f]+$/.test(s)) return `eip155:${Number.parseInt(s, 16)}`;
  if (/^\d+$/.test(s)) return `eip155:${s}`;
  return s;
}

function findResponseIntegrityMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidates = [
    value.responseIntegrity,
    value.response_integrity,
    value.responseIntegrityMetadata,
    value.response_integrity_metadata,
    value.extensions?.responseIntegrity,
    value.extensions?.["response-integrity"],
    value.extensions?.["http-message-signatures"],
    value.x402?.responseIntegrity,
    value.x402?.responseIntegrityMetadata,
    value.x402?.extensions?.["http-message-signatures"],
  ].filter(Boolean);
  const integrityFields = ["registrationUrl", "signatureSchemes", "signatureInput", "signature", "contentDigest", "web-bot-auth", "agent-browser-auth", "tags"];
  const directFields = integrityFields.filter(field => Object.prototype.hasOwnProperty.call(value, field));
  const raw = candidates.find(candidate => candidate && typeof candidate === "object")
    ?? (directFields.length ? value : null);
  if (!raw) return null;
  const standard = String(raw.standard ?? raw.type ?? raw.name ?? "HTTP Message Signatures");
  const signatureInput = pickIntegrityField(raw, value, "signatureInput", "signature-input");
  const signature = pickIntegrityField(raw, value, "signature");
  const contentDigest = pickIntegrityField(raw, value, "contentDigest", "content-digest");
  const webBotAuth = pickIntegrityField(raw, value, "web-bot-auth", "webBotAuth");
  const agentBrowserAuth = pickIntegrityField(raw, value, "agent-browser-auth", "agentBrowserAuth");
  const missingProofFields = [];
  if (!signatureInput) missingProofFields.push("signatureInput");
  if (!signature) missingProofFields.push("signature");
  if (!contentDigest) missingProofFields.push("contentDigest");
  return {
    present: true,
    standard,
    fields: integrityFields.filter(field => Object.prototype.hasOwnProperty.call(raw, field) || Object.prototype.hasOwnProperty.call(value, field)),
    registrationUrl: raw.registrationUrl ?? value.registrationUrl ?? null,
    signatureSchemes: stringList(raw.signatureSchemes ?? value.signatureSchemes),
    tags: stringList(raw.tags ?? value.tags),
    proof: {
      signatureInput: signatureInput == null ? null : String(signatureInput),
      signature: signature == null ? null : String(signature),
      contentDigest: contentDigest == null ? null : String(contentDigest),
    },
    webBotAuth: webBotAuth == null ? null : String(webBotAuth),
    agentBrowserAuth: agentBrowserAuth == null ? null : String(agentBrowserAuth),
    hasSignatureInput: Boolean(signatureInput),
    hasSignature: Boolean(signature),
    hasContentDigest: Boolean(contentDigest),
    hasWebBotAuth: Boolean(webBotAuth),
    hasAgentBrowserAuth: Boolean(agentBrowserAuth),
    missingProofFields,
  };
}

function findResponseIntegrityInRequirements(requirements) {
  if (!Array.isArray(requirements)) return null;
  for (const requirement of requirements) {
    const metadata = findResponseIntegrityMetadata(requirement);
    if (metadata?.present) return metadata;
  }
  return null;
}

function extractPaymentEnvelope(status, headers, json) {
  const headerPayload = pickHeader(headers, "payment-required")
    || pickHeader(headers, "x-payment-required")
    || pickHeader(headers, "x-402-payment-required");
  const headerJson = parseJsonOrBase64Json(headerPayload);

  const candidates = [
    json?.paymentRequirements,
    json?.accepts,
    json?.requirements,
    json?.x402?.paymentRequirements,
    headerJson?.paymentRequirements,
    headerJson?.accepts,
    headerJson?.requirements,
    headerJson?.x402?.paymentRequirements,
    headerJson,
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return { requirements: candidate, responseIntegrity: findResponseIntegrityMetadata(json) ?? findResponseIntegrityMetadata(headerJson) ?? findResponseIntegrityInRequirements(candidate) };
    if (candidate && typeof candidate === "object" && Array.isArray(candidate.accepts)) return { requirements: candidate.accepts, responseIntegrity: findResponseIntegrityMetadata(candidate) ?? findResponseIntegrityMetadata(json) ?? findResponseIntegrityMetadata(headerJson) ?? findResponseIntegrityInRequirements(candidate.accepts) };
  }

  return { requirements: status === 402 ? [] : null, responseIntegrity: findResponseIntegrityMetadata(json) ?? findResponseIntegrityMetadata(headerJson) };
}

function canonicalPaymentRequirements(value) {
  if (!value || typeof value !== "object") return null;
  const requirements = Array.isArray(value.accepts)
    ? value.accepts
    : Array.isArray(value.paymentRequirements)
      ? value.paymentRequirements
      : Array.isArray(value.requirements)
        ? value.requirements
        : Array.isArray(value.x402?.paymentRequirements)
          ? value.x402.paymentRequirements
          : Array.isArray(value)
            ? value
            : null;
  if (!requirements) return null;
  return JSON.stringify(requirements.map(req => ({
    scheme: req?.scheme ?? req?.type ?? null,
    network: normalizeNetwork(req?.network ?? req?.chain ?? req?.chainId ?? req?.chain_id ?? null),
    asset: req?.asset ?? req?.token ?? null,
    payTo: req?.payTo ?? req?.recipient ?? null,
    amount: req?.maxAmountRequired ?? req?.amount ?? req?.price ?? req?.maxAmount ?? null,
    resource: req?.resource ?? null,
    expiresAt: req?.expiresAt ?? req?.expires_at ?? req?.expiry ?? req?.deadline ?? req?.validUntil ?? req?.extra?.expiresAt ?? req?.extra?.expiry ?? null,
    validAfter: req?.validAfter ?? req?.valid_after ?? req?.notBefore ?? req?.not_before ?? req?.extra?.validAfter ?? req?.extra?.valid_after ?? null,
  })));
}

function challengeVersionFromPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value.x402Version ?? value.version ?? value.x402?.version ?? null;
}

function paymentChallengeConsistency(headers, json) {
  const headerPayloads = [
    ["payment-required", pickHeader(headers, "payment-required")],
    ["x-payment-required", pickHeader(headers, "x-payment-required")],
    ["x-402-payment-required", pickHeader(headers, "x-402-payment-required")],
  ].filter(([, value]) => value);
  const parsedHeaderPayloads = headerPayloads.map(([name, value]) => [name, parseJsonOrBase64Json(value)]);
  const rawJsonHeaderNames = headerPayloads
    .filter(([, value]) => isRawJsonHeaderPayload(value))
    .map(([name]) => name);
  const fingerprints = parsedHeaderPayloads
    .map(([name, value]) => [name, canonicalPaymentRequirements(value)])
    .filter(([, fp]) => fp);
  const bodyFingerprint = canonicalPaymentRequirements(json);
  const payloadVersions = [
    ...parsedHeaderPayloads.map(([, value]) => challengeVersionFromPayload(value)),
    challengeVersionFromPayload(json),
  ].filter(value => value != null && value !== "").map(String);
  const uniquePayloadVersions = [...new Set(payloadVersions)];
  const uniqueFingerprints = new Set(fingerprints.map(([, fp]) => fp));
  const mismatches = [];
  const headerNames = headerPayloads.map(([name]) => name);
  const primaryHeaderPresent = headerNames.includes("payment-required");
  const legacyMirrorPresent = headerNames.includes("x-payment-required") || headerNames.includes("x-402-payment-required");
  const versionHeader = pickHeader(headers, "x-402-version");
  const versionHeaderPresent = Boolean(versionHeader);
  if (rawJsonHeaderNames.length > 0) mismatches.push("payment challenge header is raw JSON; expected base64 JSON");
  if (uniqueFingerprints.size > 1) mismatches.push("payment challenge header mirrors disagree");
  if (versionHeader != null && String(versionHeader).trim() !== "2") mismatches.push("x-402-version header is not 2");
  if (bodyFingerprint && uniqueFingerprints.size > 0 && !uniqueFingerprints.has(bodyFingerprint)) {
    mismatches.push("payment challenge body disagrees with header challenge");
  }
  if (versionHeader != null && uniquePayloadVersions.some(version => version.trim() !== String(versionHeader).trim())) {
    mismatches.push("payment challenge payload version disagrees with x-402-version header");
  }
  if (uniquePayloadVersions.length > 1) {
    mismatches.push("payment challenge payload versions disagree");
  }
  return {
    primaryHeader: headerPayloads[0]?.[0] ?? null,
    headerNames,
    rawJsonHeaderNames,
    headerMirrorCount: headerPayloads.length,
    primaryHeaderPresent,
    legacyMirrorPresent,
    versionHeaderPresent,
    versionHeader: versionHeader == null ? null : String(versionHeader),
    payloadVersions: uniquePayloadVersions,
    bodyMirrorPresent: Boolean(bodyFingerprint),
    consistent: mismatches.length === 0,
    mismatches,
  };
}

function resourceObjectFromPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value.resource && typeof value.resource === "object" && !Array.isArray(value.resource) ? value.resource : null;
}

function evaluateChallengeResource(label, resource, endpointUrl, probeMethod) {
  const failures = [];
  const expectedUrl = endpointUrl.toString();
  const expectedMethod = String(probeMethod || "GET").toUpperCase();
  if (!resource) {
    failures.push(`${label} missing top-level x402 v2 resource object`);
    return { label, present: false, failures };
  }
  const method = typeof resource.method === "string" ? resource.method.toUpperCase() : null;
  if (resource.type !== "http") failures.push(`${label} resource.type is not http`);
  if (resource.url !== expectedUrl) failures.push(`${label} resource.url does not match probed endpoint`);
  if (!method) failures.push(`${label} resource.method is missing`);
  else if (method !== expectedMethod) failures.push(`${label} resource.method does not match probed method`);
  return {
    label,
    present: true,
    type: resource.type ?? null,
    url: resource.url ?? null,
    method: method ?? null,
    failures,
  };
}

function evaluateX402V2Protocol({ status, json, headers, requirements, normalized, challengeConsistency, endpointUrl, probeMethod }) {
  const failures = [];
  const warnings = [];
  const versionHeader = pickHeader(headers, "x-402-version");
  const primaryHeaderPayload = pickHeader(headers, "payment-required");
  const primaryHeaderJson = parseJsonOrBase64Json(primaryHeaderPayload);
  const payloadVersion = challengeVersionFromPayload(json);
  const accepts = Array.isArray(json?.accepts) ? json.accepts : null;
  const resourceChecks = [
    evaluateChallengeResource("payment-required header", resourceObjectFromPayload(primaryHeaderJson), endpointUrl, probeMethod),
    evaluateChallengeResource("402 body", resourceObjectFromPayload(json), endpointUrl, probeMethod),
  ];

  if (status !== 402) warnings.push("response status is not 402; strict x402 payment negotiation may not apply");
  if (!challengeConsistency.primaryHeaderPresent) failures.push("missing payment-required header");
  if (!challengeConsistency.legacyMirrorPresent) warnings.push("missing x-payment-required legacy mirror");
  if (versionHeader == null) failures.push("missing x-402-version header");
  else if (String(versionHeader).trim() !== "2") failures.push("x-402-version header is not 2");
  if (payloadVersion == null) failures.push("body is missing top-level x402Version");
  else if (Number(payloadVersion) !== 2) failures.push("body top-level x402Version is not 2");
  if (!Array.isArray(accepts) || accepts.length === 0) failures.push("body is missing non-empty accepts[]");
  if (!Array.isArray(requirements) || requirements.length === 0) failures.push("no payment requirements parsed from header/body");
  if (!challengeConsistency.consistent) failures.push(...challengeConsistency.mismatches.map(m => `challenge consistency: ${m}`));
  for (const check of resourceChecks) failures.push(...check.failures);

  normalized.forEach((req, index) => {
    if (req.scheme !== "exact") failures.push(`accepts[${index}].scheme is not exact`);
    if (!req.network || !/^eip155:\d+$/.test(req.network)) failures.push(`accepts[${index}].network is not CAIP-2 eip155:<id>`);
    if (!req.asset || !/^0x[0-9a-fA-F]{40}$/.test(String(req.asset))) failures.push(`accepts[${index}].asset is not an EVM address`);
    if (!req.payTo || !/^0x[0-9a-fA-F]{40}$/.test(String(req.payTo))) failures.push(`accepts[${index}].payTo is not an EVM address`);
    if (!req.maxAmountRequired || /^\d+$/.test(String(req.maxAmountRequired)) === false) failures.push(`accepts[${index}].maxAmountRequired is not an atomic integer string`);
    if (req.amountAliasMismatch === true) failures.push(`accepts[${index}].amount does not match maxAmountRequired`);
    if (!req.resource || protocolFromResource(req.resource) !== "https:") failures.push(`accepts[${index}].resource is not an HTTPS URL`);
    if (req.expired === true) failures.push(`accepts[${index}] is expired`);
    if (req.notYetValid === true) failures.push(`accepts[${index}] is not valid yet`);
    if (req.invalidTimingWindow === true) failures.push(`accepts[${index}] has invalid validAfter/expiresAt order`);
  });

  if (Array.isArray(accepts)) {
    accepts.forEach((raw, index) => {
      if (raw && typeof raw === "object" && !("amount" in raw)) {
        warnings.push(`accepts[${index}] omits atomic amount field; maxAmountRequired is present for x402 compatibility but strict v2 callers may expect amount`);
      }
      if (raw && typeof raw === "object" && !("maxTimeoutSeconds" in raw)) {
        warnings.push(`accepts[${index}] omits maxTimeoutSeconds`);
      }
    });
  }

  const verdict = failures.length > 0 ? "fail" : warnings.length > 0 ? "review" : "pass";
  return {
    verdict,
    strictV2: verdict !== "fail",
    mayRetryWithPaymentSignature: verdict === "pass",
    failures: [...new Set(failures)],
    warnings: [...new Set(warnings)],
    requiredHeaders: {
      paymentRequired: challengeConsistency.primaryHeaderPresent,
      xPaymentRequired: challengeConsistency.legacyMirrorPresent,
      x402Version: challengeConsistency.versionHeaderPresent,
    },
    requiredBody: {
      topLevelX402Version: payloadVersion == null ? null : Number(payloadVersion),
      acceptsArray: Array.isArray(accepts),
      acceptsCount: Array.isArray(accepts) ? accepts.length : 0,
    },
    requiredResource: {
      expectedUrl: endpointUrl.toString(),
      expectedMethod: String(probeMethod || "GET").toUpperCase(),
      header: resourceChecks[0],
      body: resourceChecks[1],
    },
    note: verdict === "pass"
      ? "strict x402 v2 wire checks passed; still bind signer caps, recipient, resource, network, and asset before retry"
      : "do_not_invoke_signer_until_protocol_checks_pass_or_are_explicitly_accepted_by_policy",
  };
}

function parseTimeMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value > 10_000_000_000 ? value : value * 1000;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n > 10_000_000_000 ? n : n * 1000;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeRequirement(req) {
  if (!req || typeof req !== "object") return null;
  const amountRaw = req.maxAmountRequired ?? req.amount ?? req.price ?? req.maxAmount ?? null;
  const amountMismatch = amountAliasMismatch(req);
  const expiresAt = req.expiresAt ?? req.expires_at ?? req.expiry ?? req.deadline ?? req.validUntil ?? req.extra?.expiresAt ?? req.extra?.expiry ?? null;
  const validAfter = req.validAfter ?? req.valid_after ?? req.notBefore ?? req.not_before ?? req.extra?.validAfter ?? req.extra?.valid_after ?? null;
  const expiresAtMs = parseTimeMs(expiresAt);
  const validAfterMs = parseTimeMs(validAfter);
  const nowMs = Date.now();
  return {
    scheme: req.scheme ?? req.type ?? null,
    network: normalizeNetwork(req.network ?? req.chain ?? req.chainId ?? req.chain_id ?? null),
    asset: req.asset ?? req.token ?? null,
    payTo: req.payTo ?? req.recipient ?? null,
    maxAmountRequired: amountRaw == null ? null : String(amountRaw),
    amount: req.amount == null ? null : String(req.amount),
    amountAliasMismatch: amountMismatch,
    resource: req.resource ?? null,
    method: req.method ?? req.httpMethod ?? req.requestMethod ?? req.extra?.method ?? req.extra?.httpMethod ?? null,
    resourceProtocol: protocolFromResource(req.resource),
    resourceCredentials: (() => {
      if (!req.resource) return false;
      try {
        const resourceUrl = new URL(String(req.resource));
        return Boolean(resourceUrl.username || resourceUrl.password);
      } catch {
        return false;
      }
    })(),
    description: req.description ?? null,
    expiresAt: expiresAt == null ? null : String(expiresAt),
    expiresAtMs,
    validAfter: validAfter == null ? null : String(validAfter),
    validAfterMs,
    expired: expiresAtMs == null ? null : expiresAtMs <= nowMs,
    notYetValid: validAfterMs == null ? null : validAfterMs > nowMs,
    invalidTimingWindow: expiresAtMs != null && validAfterMs != null && validAfterMs >= expiresAtMs,
    mimeType: req.mimeType ?? null,
    outputSchema: req.outputSchema ? true : false,
    rawKeys: Object.keys(req).sort(),
  };
}

function hostnameFromResource(value) {
  if (value == null || value === "") return null;
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function pathFromResource(value) {
  if (value == null || value === "") return null;
  try {
    const url = new URL(String(value));
    return `${url.pathname || "/"}${url.search || ""}`;
  } catch {
    return null;
  }
}

function protocolFromResource(value) {
  if (value == null || value === "") return null;
  try {
    return new URL(String(value)).protocol.toLowerCase();
  } catch {
    return null;
  }
}

function redirectEvidence(location, probedUrl) {
  if (!location) return null;
  const raw = String(location);
  let target;
  try {
    target = new URL(raw, probedUrl);
  } catch {
    return {
      location: raw,
      valid: false,
      safeToFollow: false,
      warning: "redirect location could not be parsed",
    };
  }

  const hostname = target.hostname.toLowerCase();
  const protocol = target.protocol.toLowerCase();
  const sameHost = hostname === probedUrl.hostname.toLowerCase();
  const credentials = Boolean(target.username || target.password);
  const unsafeHost = !hostname || PRIVATE_HOST_RE.test(hostname) || IP_LITERAL_RE.test(hostname);
  // A redirect is evidence, not permission to follow. Even a public HTTPS
  // cross-host target needs its own DNS-aware preflight before any retry.
  const safeToFollow = protocol === "https:" && !unsafeHost && !credentials && sameHost;
  return {
    location: raw,
    url: target.toString(),
    protocol,
    hostname,
    sameHost,
    credentials,
    valid: true,
    safeToFollow,
    requiresRepreflight: !sameHost,
    warning: unsafeHost
      ? "redirect target is not a public HTTPS DNS hostname"
      : (credentials
        ? "redirect target contains URL credentials; do not follow userinfo-bearing redirects"
        : (sameHost ? null : "redirect target host differs from probed endpoint host; re-preflight before following")),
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

function normalizeAtomicAmount(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return null;
  try {
    return BigInt(s).toString();
  } catch {
    return null;
  }
}

function amountAliasMismatch(req) {
  const max = normalizeAtomicAmount(req.maxAmountRequired);
  const amount = normalizeAtomicAmount(req.amount);
  return max != null && amount != null && max !== amount;
}

function normalizeExpectedAddress(value) {
  if (value == null || value === "") return null;
  return String(value).trim().toLowerCase();
}

function normalizeExpectedResource(value) {
  if (value == null || value === "") return null;
  try {
    return new URL(String(value)).toString();
  } catch {
    return String(value).trim();
  }
}

function normalizeExpectedResourceHost(value) {
  if (value == null || value === "") return null;
  const raw = String(value).trim();
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function normalizeExpectedResourcePath(value) {
  if (value == null || value === "") return null;
  const raw = String(value).trim();
  try {
    const url = new URL(raw.includes("://") ? raw : `https://example.invalid${raw.startsWith("/") ? raw : `/${raw}`}`);
    return `${url.pathname || "/"}${url.search || ""}`;
  } catch {
    return raw;
  }
}

function evaluateCallerExpectations(expected = {}, normalized = [], probedUrl) {
  const maxUsdc = expected.maxUsdc == null ? null : Number(expected.maxUsdc);
  const expectedNetwork = normalizeNetwork(expected.network ?? null);
  const expectedPayTo = normalizeExpectedAddress(expected.payTo);
  const expectedResource = normalizeExpectedResource(expected.resource);
  const callerExpectedResourceHost = normalizeExpectedResourceHost(expected.resourceHost ?? hostnameFromResource(expected.resource));
  const expectedResourceHost = normalizeExpectedResourceHost(callerExpectedResourceHost ?? probedUrl.hostname);
  const expectedResourcePath = normalizeExpectedResourcePath(expected.resourcePath ?? (expected.resource ? pathFromResource(expected.resource) : `${probedUrl.pathname || "/"}${probedUrl.search || ""}`));
  const failures = [];
  const warnings = [];
  const matchingRequirementIndexes = [];
  const explicitExpectationKeys = [
    expected.maxUsdc == null ? null : "maxUsdc",
    expected.network == null || expected.network === "" ? null : "network",
    expected.payTo == null || expected.payTo === "" ? null : "payTo",
    expected.resource == null || expected.resource === "" ? null : "resource",
    expected.resourceHost == null || expected.resourceHost === "" ? null : "resourceHost",
    expected.resourcePath == null || expected.resourcePath === "" ? null : "resourcePath",
  ].filter(Boolean);
  const explicitResourceBinding = explicitExpectationKeys.includes("resource")
    || (explicitExpectationKeys.includes("resourceHost") && explicitExpectationKeys.includes("resourcePath"));

  if (expected.maxUsdc != null && (!Number.isFinite(maxUsdc) || maxUsdc < 0)) {
    failures.push("expected.maxUsdc must be a non-negative number");
  }
  if (maxUsdc == null || !Number.isFinite(maxUsdc)) {
    warnings.push("expected.maxUsdc is required before any signer path is allowed");
  }
  if (!expectedPayTo) warnings.push("expected.payTo is required before any signer path is allowed");
  if (!explicitResourceBinding) warnings.push("expected.resource or both expected.resourceHost and expected.resourcePath are required before any signer path is allowed; defaults from the probed URL are evidence only");
  if (!expectedResourceHost) warnings.push("expected.resourceHost or expected.resource is required before any signer path is allowed");
  if (!expectedResourcePath) warnings.push("expected.resourcePath or expected.resource is required before any signer path is allowed");
  if (explicitExpectationKeys.length === 0) {
    warnings.push("caller supplied no explicit signer expectations; do not invoke signer until maxUsdc plus payTo/resource/network expectations are approved");
  }

  normalized.forEach((requirement, index) => {
    const amountUsdc = amountToUsdc(requirement.maxAmountRequired);
    const resourceHost = hostnameFromResource(requirement.resource);
    const resourcePath = pathFromResource(requirement.resource);
    const resourceProtocol = protocolFromResource(requirement.resource);
    let matches = true;

    if (requirement.scheme && requirement.scheme !== "exact") {
      failures.push(`requirement[${index}] scheme ${requirement.scheme} is unsupported; only exact x402 requirements are safe before signing`);
      matches = false;
    }

    if (maxUsdc != null && Number.isFinite(maxUsdc) && amountUsdc != null && amountUsdc > maxUsdc) {
      failures.push(`requirement[${index}] amount ${amountUsdc} USDC exceeds expected.maxUsdc ${maxUsdc}`);
      matches = false;
    }
    if (maxUsdc != null && Number.isFinite(maxUsdc) && amountUsdc == null) {
      warnings.push(`requirement[${index}] maxAmountRequired is not an atomic USDC integer; caller must not sign until amount is understood`);
      matches = false;
    }
    if (expectedNetwork && requirement.network !== expectedNetwork) {
      failures.push(`requirement[${index}] network ${requirement.network || "<missing>"} does not match expected.network ${expectedNetwork}`);
      matches = false;
    }
    if (expectedPayTo && normalizeExpectedAddress(requirement.payTo) !== expectedPayTo) {
      failures.push(`requirement[${index}] payTo ${requirement.payTo || "<missing>"} does not match expected.payTo ${expectedPayTo}`);
      matches = false;
    }
    if (expectedResource && normalizeExpectedResource(requirement.resource) !== expectedResource) {
      failures.push(`requirement[${index}] resource ${requirement.resource || "<missing>"} does not match expected.resource ${expectedResource}`);
      matches = false;
    }
    if (expectedResourceHost && resourceHost !== expectedResourceHost) {
      failures.push(`requirement[${index}] resource host ${resourceHost || "<missing>"} does not match expected.resourceHost ${expectedResourceHost}`);
      matches = false;
    }
    if (expectedResourcePath && resourcePath !== expectedResourcePath) {
      failures.push(`requirement[${index}] resource path ${resourcePath || "<missing>"} does not match expected.resourcePath ${expectedResourcePath}`);
      matches = false;
    }
    if (requirement.resource && resourceProtocol !== "https:") {
      failures.push(`requirement[${index}] resource protocol ${resourceProtocol || "<missing>"} is not https:`);
      matches = false;
    }
    if (requirement.resourceCredentials) {
      failures.push(`requirement[${index}] resource contains URL credentials; do not invoke signer for userinfo-bearing resources`);
      matches = false;
    }
    if (requirement.expired === true || requirement.notYetValid === true || requirement.invalidTimingWindow === true) {
      matches = false;
    }
    if (matches) matchingRequirementIndexes.push(index);
  });

  if (normalized.length === 0) warnings.push("no payment requirements were available to compare against caller expectations");
  if ((expectedNetwork || expectedPayTo || expectedResource || expectedResourceHost || maxUsdc != null) && normalized.length > 0 && matchingRequirementIndexes.length === 0) {
    warnings.push("no payment requirement matched every caller expectation; do not invoke signer until the mismatch is resolved");
  }

  const verdict = failures.length > 0 ? "fail" : warnings.length > 0 ? "review" : "pass";
  return {
    verdict,
    mayInvokeSigner: verdict === "pass" && explicitResourceBinding,
    expected: {
      maxUsdc: maxUsdc == null || !Number.isFinite(maxUsdc) ? null : maxUsdc,
      network: expectedNetwork,
      payTo: expectedPayTo,
      resource: expectedResource,
      resourceHost: expectedResourceHost,
      resourcePath: expectedResourcePath,
    },
    matchingRequirementIndexes,
    failures,
    warnings,
    note: verdict === "pass"
      ? "caller expectations match at least one live payment requirement; bind the exact requirement fields into the payment-signature retry"
      : "do_not_invoke_signer_until_verdict_changes",
  };
}

async function readBodyWithCap(res, maxBytes = MAX_BODY_BYTES) {
  if (!res.body?.getReader) {
    const fallback = await res.text();
    return {
      text: fallback.slice(0, maxBytes),
      truncated: fallback.length > maxBytes,
      bytesRead: Math.min(fallback.length, maxBytes),
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let bytesRead = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const nextBytes = value?.byteLength ?? 0;
      if (bytesRead + nextBytes > maxBytes) {
        const allowed = Math.max(0, maxBytes - bytesRead);
        if (allowed > 0) chunks.push(value.slice(0, allowed));
        bytesRead = maxBytes;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      bytesRead += nextBytes;
    }
  } finally {
    reader.releaseLock?.();
  }

  return {
    text: chunks.map(chunk => decoder.decode(chunk, { stream: true })).join("") + decoder.decode(),
    truncated,
    bytesRead,
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function signingBoundRequirementFields(req) {
  const amount = req.maxAmountRequired ?? req.amount ?? req.price ?? req.maxAmount ?? null;
  return {
    scheme: req.scheme ?? null,
    network: normalizeNetwork(req.network ?? req.chain ?? req.chainId ?? req.chain_id ?? null),
    asset: req.asset == null ? null : String(req.asset).toLowerCase(),
    payTo: req.payTo == null ? null : String(req.payTo).toLowerCase(),
    maxAmountRequired: amount,
    resource: req.resource ?? null,
    expiresAt: req.expiresAt ?? null,
    validAfter: req.validAfter ?? null,
  };
}

function fingerprintRequirement(req) {
  return Buffer.from(canonicalJson(signingBoundRequirementFields(req))).toString("base64url");
}

function hashRequirement(req) {
  return createHash("sha256").update(canonicalJson(signingBoundRequirementFields(req))).digest("hex");
}

function normalizeProbeMethod(method) {
  const normalized = String(method || "POST").trim().toUpperCase();
  if (!["GET", "POST"].includes(normalized)) {
    const e = new Error("method must be GET or POST");
    e.httpStatus = 400;
    e.code = "unsupported_method";
    throw e;
  }
  return normalized;
}

function normalizeTimeoutMs(timeoutMs) {
  const value = timeoutMs == null ? DEFAULT_TIMEOUT_MS : Number(timeoutMs);
  if (!Number.isInteger(value) || value < 1_000 || value > MAX_TIMEOUT_MS) {
    const e = new Error(`timeoutMs must be an integer between 1000 and ${MAX_TIMEOUT_MS}`);
    e.httpStatus = 400;
    e.code = "invalid_timeout";
    throw e;
  }
  return value;
}

function inspectRequestBodyShape(value, depth = 0, state = { keys: 0 }) {
  if (value == null || typeof value !== "object") return state;
  if (depth > MAX_REQUEST_BODY_DEPTH) {
    const e = new Error(`body exceeds the ${MAX_REQUEST_BODY_DEPTH}-level preflight nesting cap`);
    e.httpStatus = 400;
    e.code = "body_too_deep";
    throw e;
  }
  const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
  for (const [key, child] of entries) {
    state.keys += 1;
    if (state.keys > MAX_REQUEST_BODY_KEYS) {
      const e = new Error(`body exceeds the ${MAX_REQUEST_BODY_KEYS}-field preflight shape cap`);
      e.httpStatus = 400;
      e.code = "body_too_many_fields";
      throw e;
    }
    inspectRequestBodyShape(child, depth + 1, state);
  }
  return state;
}

function serializeProbeBody(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    const e = new Error("body must be a JSON object");
    e.httpStatus = 400;
    e.code = "invalid_body_shape";
    throw e;
  }
  inspectRequestBodyShape(body ?? {});
  let serialized;
  try {
    serialized = JSON.stringify(body ?? {});
  } catch {
    const e = new Error("body must be JSON-serializable");
    e.httpStatus = 400;
    e.code = "invalid_body";
    throw e;
  }
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > MAX_REQUEST_BODY_BYTES) {
    const e = new Error(`body exceeds the ${MAX_REQUEST_BODY_BYTES}-byte preflight request cap`);
    e.httpStatus = 400;
    e.code = "body_too_large";
    throw e;
  }
  return { serialized, bytes };
}

export async function preflightX402({ url: rawUrl, method = "POST", body = {}, timeoutMs = DEFAULT_TIMEOUT_MS, expected = {} }) {
  const url = await assertSafeUrl(rawUrl);
  const probeMethod = normalizeProbeMethod(method);
  const probeTimeoutMs = normalizeTimeoutMs(timeoutMs);
  const serializedBody = probeMethod === "POST" ? serializeProbeBody(body) : { serialized: null, bytes: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
  const started = Date.now();

  let res;
  let text = "";
  let bodyTruncated = false;
  let bodyBytesRead = 0;
  try {
    res = await fetch(url, {
      method: probeMethod,
      signal: controller.signal,
      redirect: "manual",
      headers: probeMethod === "POST" ? { accept: "application/json", "content-type": "application/json" } : { accept: "application/json" },
      body: probeMethod === "POST" ? serializedBody.serialized : undefined,
    });
    const bodyResult = await readBodyWithCap(res);
    text = bodyResult.text;
    bodyTruncated = bodyResult.truncated;
    bodyBytesRead = bodyResult.bytesRead;
  } catch (err) {
    const e = new Error(err.name === "AbortError" ? "preflight timed out" : `preflight failed: ${err.message}`);
    e.httpStatus = err.name === "AbortError" ? 504 : 502;
    e.code = err.name === "AbortError" ? "upstream_timeout" : "upstream_failed";
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const json = parseJsonSafe(text);
  const redirect = redirectEvidence(pickHeader(res.headers, "location"), url);
  const { requirements, responseIntegrity } = extractPaymentEnvelope(res.status, res.headers, json);
  const paymentResponse = parsePaymentResponse(res.headers);
  const challengeConsistency = paymentChallengeConsistency(res.headers, json);
  const normalized = Array.isArray(requirements) ? requirements.map(normalizeRequirement).filter(Boolean) : [];
  const usdcAmounts = normalized.map(r => amountToUsdc(r.maxAmountRequired)).filter(v => v != null);
  const requirementResourceHosts = [...new Set(normalized.map(r => hostnameFromResource(r.resource)).filter(Boolean))];
  const requirementResourcePaths = [...new Set(normalized.map(r => pathFromResource(r.resource)).filter(Boolean))];
  const requirementResourceProtocols = [...new Set(normalized.map(r => protocolFromResource(r.resource)).filter(Boolean))];
  const resourceHostMismatches = requirementResourceHosts.filter(host => host !== url.hostname.toLowerCase());
  const resourcePathMismatches = requirementResourcePaths.filter(path => path !== `${url.pathname || "/"}${url.search || ""}`);
  const missingResourceBindings = normalized.filter(r => !r.resource).length;
  const unparsableResourceBindings = normalized.filter(r => r.resource && hostnameFromResource(r.resource) == null).length;
  const insecureResourceBindings = normalized.filter(r => r.resource && protocolFromResource(r.resource) !== "https:").length;
  const requirementMethodMismatches = normalized
    .map((requirement, index) => ({ index, method: requirement.method == null ? null : String(requirement.method).toUpperCase() }))
    .filter(row => row.method != null && row.method !== probeMethod);
  const requirementFingerprints = normalized.map(fingerprintRequirement);
  const requirementHashesSha256 = normalized.map(hashRequirement);
  const callerChecks = evaluateCallerExpectations(expected, normalized, url);
  const protocolChecks = evaluateX402V2Protocol({
    status: res.status,
    json,
    headers: res.headers,
    requirements,
    normalized,
    challengeConsistency,
    endpointUrl: url,
    probeMethod,
  });
  const warnings = [];
  if (normalized.some(r => r.scheme && r.scheme !== "exact")) warnings.push("one or more payment requirements use an unsupported scheme; only exact x402 requirements are safe before signing");
  if (normalized.some(r => !r.network)) warnings.push("one or more payment requirements omit network");
  if (normalized.some(r => !r.asset)) warnings.push("one or more payment requirements omit payment asset");
  if (normalized.some(r => !r.payTo)) warnings.push("one or more payment requirements omit payTo recipient");
  if (normalized.some(r => r.amountAliasMismatch)) warnings.push("one or more payment requirements have conflicting amount and maxAmountRequired fields");
  if (missingResourceBindings > 0) warnings.push("one or more payment requirements omit resource binding");
  if (unparsableResourceBindings > 0) warnings.push("one or more payment requirement resource URLs could not be parsed");
  if (insecureResourceBindings > 0) warnings.push("one or more payment requirement resource bindings are not HTTPS; do not invoke a signer for non-HTTPS resources");
  if (requirementMethodMismatches.length > 0) warnings.push("one or more payment requirement methods differ from the probed method; bind the exact callable method before signing");
  if (normalized.some(r => r.resourceCredentials)) warnings.push("one or more payment requirement resource bindings contain URL credentials; do not invoke a signer for userinfo-bearing resources");
  if (requirementResourceHosts.length > 1) warnings.push("multiple payment requirement resource hosts present; caller must bind one explicit endpoint host before signing");
  if (requirementResourcePaths.length > 1) warnings.push("multiple payment requirement resource paths present; caller must bind one explicit endpoint path before signing");
  if (normalized.some(r => r.expired === true)) warnings.push("one or more payment requirements are expired");
  if (normalized.some(r => r.expiresAt != null && r.expiresAtMs == null)) warnings.push("one or more payment requirement expiry values could not be parsed");
  if (normalized.some(r => r.notYetValid === true)) warnings.push("one or more payment requirements are not valid yet");
  if (normalized.some(r => r.validAfter != null && r.validAfterMs == null)) warnings.push("one or more payment requirement validAfter values could not be parsed");
  if (normalized.some(r => r.invalidTimingWindow === true)) warnings.push("one or more payment requirements have validAfter greater than or equal to expiresAt");
  if (res.status === 402 && !challengeConsistency.primaryHeaderPresent) warnings.push("402 response omits header-native payment-required challenge");
  if (res.status === 402 && !challengeConsistency.legacyMirrorPresent) warnings.push("402 response omits legacy x-payment-required mirror");
  if (res.status === 402 && !challengeConsistency.versionHeaderPresent) warnings.push("402 response omits x-402-version header");
  if (bodyTruncated) warnings.push("response body exceeded safe preflight read cap and was truncated");
  if (resourceHostMismatches.length > 0) warnings.push("one or more payment requirement resource hosts differ from the probed endpoint host");
  if (resourcePathMismatches.length > 0) warnings.push("one or more payment requirement resource paths differ from the probed endpoint path");
  if (redirect?.warning) warnings.push(redirect.warning);
  warnings.push(...challengeConsistency.mismatches);

  return {
    url: url.toString(),
    method: probeMethod,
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
    warnings,
    protocolChecks,
    callerChecks,
    latencyMs: Date.now() - started,
    fetchedAt: new Date().toISOString(),
    evidence: {
      responseStatus: res.status,
      headersSeen: [
        "content-type",
        "payment-required",
        "x-payment-required",
        "x-402-payment-required",
        "x-402-version",
        "www-authenticate",
      ].filter(h => pickHeader(res.headers, h)),
      bodyBytes: Buffer.byteLength(text, "utf8"),
      requestBodyBytes: serializedBody.bytes,
      bodyBytesRead,
      bodyTruncated,
      maxBodyBytes: MAX_BODY_BYTES,
      bodyJson: Boolean(json),
      redirect: redirect ?? { present: false },
      challengeConsistency,
      probedResourceHost: url.hostname.toLowerCase(),
      requirementResourceHosts,
      requirementResourcePaths,
      requirementResourceProtocols,
      resourceHostMismatches,
      resourcePathMismatches,
      missingResourceBindings,
      unparsableResourceBindings,
      insecureResourceBindings,
      invalidTimingWindowCount: normalized.filter(r => r.invalidTimingWindow === true).length,
      requirementFingerprints,
      requirementHashesSha256,
      requirementFingerprintAlgorithm: "canonical-json signing-bound-fields + sha256",
      responseIntegrity: responseIntegrity ?? { present: false },
      paymentResponse,
    },
  };
}
