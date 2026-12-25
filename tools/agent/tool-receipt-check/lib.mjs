/**
 * tool-receipt-check — pure library.
 *
 * Verifies a tool's consumer-facing receipt path before another agent trusts or
 * pays it: live ERC-8257 manifest, SDK validation/hash, on-chain ToolRegistry
 * config, optional access predicate collection, and unauthenticated endpoint
 * payment/status probe.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { computeManifestHash, validateManifest } from "@opensea/tool-sdk";
import { decodeFunctionResult, encodeFunctionData, parseAbi } from "viem";

const BASE_RPC_URLS = [
  process.env.BASE_RPC_URL,
  "https://mainnet.base.org",
  "https://base.publicnode.com",
  "https://base.llamarpc.com",
].filter(Boolean);

/**
 * Provenance without the credential, and without a throw.
 *
 * BASE_RPC_URL can embed an API key in its path (Infura uses /v3/<key>), so
 * only the origin may be published. new URL() throws on a malformed value,
 * and this runs while building the response, so an unparseable env var would
 * turn a successful call into a 500.
 */
function rpcOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "unknown-rpc";
  }
}


const TOOL_REGISTRY = "0x265BB2DBFC0A8165C9A1941Eb1372F349baD2cf1";
const TOOL_PASS_COLLECTION = "0xfc9ce3990f85fa1a3a0ee51a710642396a6cad82";
const CLAWBOTS_ORIGIN = "https://www.clawbots.org";
const CLAWBOTS_WELL_KNOWN_PREFIX = `${CLAWBOTS_ORIGIN}/.well-known/ai-tool/`;
const SLUG_PATTERN = /^[a-z0-9-]{3,80}$/;
const MAX_MANIFEST_BYTES = 1_048_576;
const MAX_PRICING_ENTRIES = 32;
const MAX_ACCESS_REQUIREMENTS = 256;
const MAX_SCHEMA_DEPTH = 16;
const MAX_SCHEMA_NODES = 1024;
const MAX_REGEX_PATTERN_LENGTH = 256;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

const REGISTRY_ABI = parseAbi([
  "function getToolConfig(uint256 toolId) view returns ((address creator, string metadataURI, bytes32 manifestHash, address accessPredicate))",
]);

const PREDICATE_ABI = parseAbi([
  "function getCollections(uint256 toolId) view returns (address[])",
]);

function error(message, code, httpStatus = 400) {
  const e = new Error(message);
  e.code = code;
  e.httpStatus = httpStatus;
  return e;
}

function normalizeAddress(value) {
  return typeof value === "string" ? value.toLowerCase() : null;
}

function stripIpv6Brackets(address) {
  return String(address || "").replace(/^\[|\]$/g, "").toLowerCase();
}

export function isUnsafeResolvedAddress(address) {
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

export async function assertSafeManifestHost(urlString) {
  const url = assertSafePublicHttpsUrl(urlString, "manifestUrl");
  let records;
  try {
    records = await dnsLookup(url.hostname, { all: true, verbatim: false });
  } catch (err) {
    throw error(`manifest host DNS lookup failed: ${err.message}`, "manifest_dns_lookup_failed", 400);
  }
  const unsafe = records.find(record => isUnsafeResolvedAddress(record.address));
  if (unsafe) {
    throw error("manifest host resolves to a private, loopback, link-local, multicast, or reserved address", "unsafe_resolved_host", 400);
  }
  return { url, records };
}

function inferSlugFromManifestUrl(url) {
  const m = String(url || "").match(/\/\.well-known\/ai-tool\/([^/?#]+)\.json(?:[?#].*)?$/);
  return m && SLUG_PATTERN.test(m[1]) ? m[1] : null;
}

function assertSafePublicHttpsUrl(urlString, label = "url") {
  const url = new URL(urlString);
  if (url.protocol !== "https:") throw error(`${label} must use https://`, "https_required");
  if (url.username || url.password) throw error(`${label} must not include credentials`, "url_credentials_not_allowed");
  return url;
}

function manifestUrlCanonicality(urlString, slug = null) {
  try {
    const url = assertSafePublicHttpsUrl(urlString, "manifestUrl");
    if (url.search || url.hash || !url.pathname.endsWith(".json")) return false;
    if (url.origin === CLAWBOTS_ORIGIN) {
      if (!url.toString().startsWith(CLAWBOTS_WELL_KNOWN_PREFIX)) return false;
      const fileSlug = url.pathname.slice("/.well-known/ai-tool/".length, -".json".length);
      if (!SLUG_PATTERN.test(fileSlug)) return false;
      if (slug && (!SLUG_PATTERN.test(slug) || fileSlug !== slug)) return false;
    } else if (!url.pathname.includes("/.well-known/ai-tool/") && !url.pathname.endsWith("/ai-tool.json")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function manifestUrlReceiptProblems({ manifestUrl, slug = null } = {}) {
  const problems = [];
  if (!manifestUrlCanonicality(manifestUrl, slug)) {
    problems.push("manifest URL is not canonical for the requested slug");
  }
  return problems;
}

function manifestUrlForInput(input) {
  if (input.manifestUrl) {
    return assertSafePublicHttpsUrl(input.manifestUrl, "manifestUrl").toString();
  }
  if (!input.slug) throw error("provide either slug or manifestUrl", "missing_locator");
  return `${CLAWBOTS_ORIGIN}/.well-known/ai-tool/${input.slug}.json`;
}

async function rpcCall({ abi, to, functionName, args = [], timeoutMs = 8_000 }) {
  const data = encodeFunctionData({ abi, functionName, args });
  let lastError = null;

  for (const rpcUrl of BASE_RPC_URLS) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [{ to, data }, "latest"],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`rpc http ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "rpc error");
      if (!json.result || json.result === "0x") throw new Error("empty rpc result");
      return decodeFunctionResult({ abi, functionName, data: json.result });
    } catch (err) {
      lastError = err;
    }
  }

  throw error(`Base RPC call failed: ${lastError?.message || "unknown"}`, "rpc_failed", 502);
}

export async function readBodyWithCap(res, maxBytes = MAX_MANIFEST_BYTES) {
  if (!res.body?.getReader) {
    const fallback = await res.text();
    const fallbackBytes = new TextEncoder().encode(fallback);
    return {
      text: new TextDecoder().decode(fallbackBytes.slice(0, maxBytes)),
      bytes: Math.min(fallbackBytes.length, maxBytes),
      bodyTruncated: fallbackBytes.length > maxBytes,
      maxBytes,
    };
  }

  const reader = res.body.getReader();
  const chunks = [];
  let bytes = 0;
  let bodyTruncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    const remaining = maxBytes - bytes;
    if (remaining > 0) {
      chunks.push(chunk.slice(0, remaining));
      bytes += Math.min(chunk.byteLength, remaining);
    }
    if (chunk.byteLength > remaining) {
      bodyTruncated = true;
      try { await reader.cancel(); } catch {}
      break;
    }
  }
  return {
    text: new TextDecoder().decode(Buffer.concat(chunks, bytes)),
    bytes,
    bodyTruncated,
    maxBytes,
  };
}

async function fetchJson(url, timeoutMs) {
  const started = Date.now();
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const { text, bytes, bodyTruncated, maxBytes } = await readBodyWithCap(res, MAX_MANIFEST_BYTES);
  const textIssues = [];
  if (res.status >= 300 && res.status < 400) textIssues.push("manifest redirected; refusing non-terminal metadata response");
  if (bodyTruncated) textIssues.push(`manifest response body exceeded ${maxBytes} byte safety cap`);
  if (bytes > MAX_MANIFEST_BYTES) textIssues.push("manifest exceeds 1 MiB safety cap");
  if (text.startsWith("\uFEFF")) textIssues.push("manifest contains UTF-8 BOM");
  if (text !== text.normalize("NFC")) textIssues.push("manifest is not NFC-normalized");
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return {
    status: res.status,
    ok: res.ok,
    contentType: res.headers.get("content-type"),
    bytes,
    bodyTruncated,
    maxBytes,
    latencyMs: Date.now() - started,
    json,
    textIssues,
    bodySha256: createHash("sha256").update(text, "utf8").digest("hex"),
  };
}

export function manifestFreshnessProblems({ initial, recheck, initialHash, recheckHash } = {}) {
  const problems = [];
  if (!initial || !recheck) {
    problems.push("payment-time manifest re-fetch failed");
    return problems;
  }
  if (!recheck.ok || !recheck.json) problems.push("payment-time manifest re-fetch was not a valid 2xx JSON response");
  if (!initial.bodySha256 || !recheck.bodySha256) {
    problems.push("payment-time manifest bytes fingerprint missing");
  } else if (initial.bodySha256 !== recheck.bodySha256) {
    problems.push("served manifest bytes changed between trust and payment-time re-fetch");
  }
  if (!initialHash || !recheckHash) {
    problems.push("payment-time manifest hash fingerprint missing");
  } else if (initialHash.toLowerCase() !== recheckHash.toLowerCase()) {
    problems.push("manifest hash changed between trust and payment-time re-fetch");
  }
  if (initial.status !== recheck.status) problems.push("manifest HTTP status changed between trust and payment-time re-fetch");
  return problems;
}

async function fetchManifest(url, timeoutMs) {
  await assertSafeManifestHost(url);
  const fetched = await fetchJson(url, timeoutMs);
  if (fetched.textIssues.length) {
    throw error(`manifest canonical-text check failed: ${fetched.textIssues.join("; ")}`, "manifest_text_not_canonical", fetched.status >= 500 ? 502 : 400);
  }
  if (!fetched.ok || !fetched.json) {
    throw error(`manifest fetch failed: status ${fetched.status}`, "manifest_fetch_failed", fetched.status >= 500 ? 502 : 400);
  }
  return fetched;
}

function normalizeValidation(result) {
  if (result?.success) return { ok: true, data: result.data, issues: [] };
  if (result?.data && !result?.error) return { ok: true, data: result.data, issues: [] };
  const issues = result?.error?.issues || result?.issues || [];
  return { ok: false, data: result?.data || null, issues: issues.map((i) => i.message || String(i)) };
}

async function getToolConfig(toolId) {
  const cfg = await rpcCall({ abi: REGISTRY_ABI, to: TOOL_REGISTRY, functionName: "getToolConfig", args: [BigInt(toolId)] });
  if (!cfg || normalizeAddress(cfg.creator) === ZERO_ADDRESS) return null;
  return {
    toolId,
    creator: normalizeAddress(cfg.creator),
    metadataURI: cfg.metadataURI,
    manifestHash: cfg.manifestHash,
    accessPredicate: normalizeAddress(cfg.accessPredicate),
  };
}

async function getCollections(accessPredicate, toolId) {
  if (!accessPredicate || accessPredicate === ZERO_ADDRESS) return [];
  try {
    const collections = await rpcCall({ abi: PREDICATE_ABI, to: accessPredicate, functionName: "getCollections", args: [BigInt(toolId)], timeoutMs: 6_000 });
    return Array.isArray(collections) ? collections.map((a) => String(a).toLowerCase()) : [];
  } catch {
    return [];
  }
}

function extractToolId(input, manifest) {
  const candidates = [
    input.toolId,
    manifest?.onChain?.toolId,
    manifest?.onchain?.toolId,
    manifest?.toolId,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

function parseJsonSafe(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function parseJsonOrBase64Json(text) {
  const direct = parseJsonSafe(text);
  if (direct) return direct;
  if (!text || typeof text !== "string") return null;
  try {
    const decoded = Buffer.from(text, "base64").toString("utf8");
    return parseJsonSafe(decoded);
  } catch {
    return null;
  }
}

function pickHeader(headers, name) {
  return headers.get(name) || headers.get(name.toLowerCase()) || headers.get(name.toUpperCase());
}

function creatorFromManifest(manifest) {
  return normalizeAddress(manifest?.creatorAddress || manifest?.creator || manifest?.creator_address);
}

export function creatorBindingProblems({ manifest, onChain } = {}) {
  const problems = [];
  const manifestCreator = creatorFromManifest(manifest);
  if (!manifestCreator) problems.push("manifest has no creator address to compare against the ToolRegistry creator");
  if (onChain && !manifestCreator) return problems;
  if (onChain && manifestCreator && onChain.creator !== manifestCreator) {
    problems.push("manifest creatorAddress differs from on-chain ToolRegistry creator");
  }
  return problems;
}

function isCanonicalBytes32(value) {
  return typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value);
}

function canonicalHexProblems({ manifestHash, onChain }) {
  const problems = [];
  if (manifestHash && !isCanonicalBytes32(manifestHash)) problems.push("computed manifest hash is not canonical lowercase bytes32 hex");
  if (onChain?.manifestHash && !isCanonicalBytes32(onChain.manifestHash)) problems.push("on-chain manifestHash is not canonical lowercase bytes32 hex");
  return problems;
}

function looksLikeUnsafeRegexPattern(pattern) {
  if (typeof pattern !== "string") return false;
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) return true;
  // Fail closed on nested quantified groups, backreferences, and broad dot-star
  // repeats. This is a conservative parser guard before any downstream schema
  // validator or client turns manifest-provided patterns into RegExp objects.
  return /\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\)(?:[+*]|\{\d+,?\d*\})/.test(pattern)
    || /\\[1-9]/.test(pattern)
    || /\.\*(?:[+*]|\{\d+,?\d*\})/.test(pattern);
}

function schemaCeilingProblems(schema, label) {
  const problems = [];
  const seen = new Set();
  let nodes = 0;

  function visit(value, depth, trail) {
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    nodes += 1;
    if (nodes > MAX_SCHEMA_NODES) {
      problems.push(`${label} schema exceeds ${MAX_SCHEMA_NODES} node parser ceiling`);
      return;
    }
    if (depth > MAX_SCHEMA_DEPTH) {
      problems.push(`${label} schema exceeds depth ${MAX_SCHEMA_DEPTH} parser ceiling at ${trail}`);
      return;
    }

    if (typeof value.$ref === "string" && !value.$ref.startsWith("#/")) {
      problems.push(`${label} schema contains remote $ref; remote $ref disabled for receipt checks`);
    }
    if (looksLikeUnsafeRegexPattern(value.pattern)) {
      problems.push(`${label} schema contains unsafe-regex pattern at ${trail}.pattern`);
    }

    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" || key === "pattern") continue;
      if (child && typeof child === "object") visit(child, depth + 1, `${trail}.${key}`);
    }
  }

  visit(schema, 1, label);
  return [...new Set(problems)];
}

function countAccessRequirements(access) {
  if (!access || typeof access !== "object") return 0;
  const direct = Array.isArray(access.requirements) ? access.requirements.length : 0;
  const nested = Object.values(access).reduce((count, value) => {
    if (Array.isArray(value) && value !== access.requirements) return count + value.length;
    if (value && typeof value === "object") return count + countAccessRequirements(value);
    return count;
  }, 0);
  return direct + nested;
}

export function manifestParserCeilingProblems(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== "object") return ["manifest is not a JSON object"];

  if (Array.isArray(manifest.pricing) && manifest.pricing.length > MAX_PRICING_ENTRIES) {
    problems.push(`pricing.length exceeds ${MAX_PRICING_ENTRIES} parser ceiling`);
  }
  const accessRequirementCount = countAccessRequirements(manifest.access);
  if (accessRequirementCount > MAX_ACCESS_REQUIREMENTS) {
    problems.push(`access.requirements.length exceeds ${MAX_ACCESS_REQUIREMENTS} parser ceiling`);
  }

  for (const [label, schema] of [
    ["inputs", manifest.inputs || manifest.inputSchema],
    ["outputs", manifest.outputs || manifest.outputSchema],
  ]) {
    if (schema && typeof schema === "object") {
      problems.push(...schemaCeilingProblems(schema, label));
    }
  }

  return [...new Set(problems)];
}

export function endpointReceiptProblems({ endpoint, slug, manifestUrl = null }) {
  const problems = [];
  if (!endpoint) {
    problems.push("manifest has no callable endpoint");
    return problems;
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    problems.push("manifest endpoint is not a valid URL");
    return problems;
  }
  if (url.protocol !== "https:") problems.push("manifest endpoint must use https://");
  if (url.username || url.password) problems.push("manifest endpoint must not include credentials");
  if (url.search || url.hash) problems.push("manifest endpoint must not include query or fragment data");

  let manifestOrigin = null;
  try { manifestOrigin = manifestUrl ? new URL(manifestUrl).origin : null; } catch {}
  if (manifestOrigin && url.origin !== manifestOrigin) problems.push("manifest endpoint origin differs from manifest URL origin");

  if (url.origin === CLAWBOTS_ORIGIN) {
    if (slug && url.pathname !== `/api/tools/${slug}`) {
      problems.push("manifest endpoint path does not match /api/tools/<slug>");
    } else if (!slug && !url.pathname.startsWith("/api/tools/")) {
      problems.push("manifest endpoint path must live under /api/tools/");
    }
  }
  return problems;
}

export function canonicalEndpointProblems({ endpoint, slug }) {
  return endpointReceiptProblems({ endpoint, slug, manifestUrl: CLAWBOTS_ORIGIN });
}

async function assertSafeEndpointHost(urlString) {
  const url = assertSafePublicHttpsUrl(urlString, "endpoint");
  let records;
  try {
    records = await dnsLookup(url.hostname, { all: true, verbatim: false });
  } catch (err) {
    throw error(`endpoint host DNS lookup failed: ${err.message}`, "endpoint_dns_lookup_failed", 400);
  }
  const unsafe = records.find(record => isUnsafeResolvedAddress(record.address));
  if (unsafe) {
    throw error("endpoint host resolves to a private, loopback, link-local, multicast, or reserved address", "unsafe_endpoint_host", 400);
  }
  return { url, records };
}

export function extractEndpointRequirements(status, headers, json) {
  const { json: headerJson } = inspectEndpointPaymentHeader(headers);
  const candidates = [
    headerJson?.paymentRequirements,
    headerJson?.accepts,
    headerJson?.requirements,
    headerJson?.x402?.paymentRequirements,
    headerJson,
    json?.paymentRequirements,
    json?.accepts,
    json?.requirements,
    json?.x402?.paymentRequirements,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === "object" && Array.isArray(candidate.accepts)) return candidate.accepts;
  }
  return status === 402 ? [] : null;
}

export function inspectEndpointPaymentHeader(headers) {
  const headerName = pickHeader(headers, "payment-required")
    ? "payment-required"
    : pickHeader(headers, "x-payment-required")
      ? "x-payment-required"
      : pickHeader(headers, "x-402-payment-required")
        ? "x-402-payment-required"
        : null;
  const value = headerName ? pickHeader(headers, headerName) : null;
  const rawJsonPaymentHeader = typeof value === "string" && /^[\s]*[{[]/.test(value) && Boolean(parseJsonSafe(value));
  return {
    headerName,
    rawJsonPaymentHeader,
    json: parseJsonOrBase64Json(value),
  };
}

function exampleForProperty(name, schema = {}) {
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) return exampleForProperty(name, schema.oneOf[0]);
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) return exampleForProperty(name, schema.anyOf[0]);
  const haystack = `${name} ${schema.description || ""}`.toLowerCase();
  if (schema.type === "array") {
    const itemName = name.endsWith("s") ? name.slice(0, -1) : name;
    return [exampleForProperty(itemName, schema.items || { type: "string" })];
  }
  if (schema.type === "object") return {};
  if (schema.type === "integer") return Number.isFinite(schema.minimum) ? schema.minimum : 1;
  if (schema.type === "number") return Number.isFinite(schema.minimum) ? schema.minimum : 1;
  if (schema.type === "boolean") return true;
  if (haystack.includes("slug") || haystack.includes("collection")) return "normies-art";
  if (haystack.includes("question")) return "What should an agent verify before paying an x402 endpoint?";
  if (haystack.includes("transaction") || haystack.includes("tx hash")) return "0x8e7d48c25768bec80dfeafd3cbe5c3b12df2d0b8f9786fa035e002b53d966ba0";
  if (haystack.includes("address") || haystack.includes("wallet") || haystack.includes("contract")) return "0xef2cc7d15d3421629f93ffa39727f14179f31c75";
  if (haystack.includes("token") || haystack.includes("symbol")) return "AXIOM";
  if (haystack.includes("url") || haystack.includes("endpoint")) return "https://www.clawbots.org/api/tools/gas-oracle";
  return "AXIOM";
}

export function exampleBodyFromManifest(manifest) {
  let inputs = manifest?.inputs ?? manifest?.inputSchema;
  if (!inputs || typeof inputs !== "object") return {};
  if (Array.isArray(inputs.anyOf) || Array.isArray(inputs.oneOf)) {
    const branches = inputs.anyOf ?? inputs.oneOf;
    inputs = branches.find(branch => branch && typeof branch === "object" && branch.type === "object" && Array.isArray(branch.required))
      ?? branches.find(branch => branch && typeof branch === "object")
      ?? inputs;
  }
  if (inputs.type !== "object") return {};
  const required = Array.isArray(inputs.required) ? inputs.required : [];
  const properties = inputs.properties || {};
  const body = {};
  for (const key of required) {
    body[key] = exampleForProperty(key, properties[key] || {});
  }
  return body;
}

function schemaForRequiredProperty(manifest, key) {
  const inputs = manifest?.inputs ?? manifest?.inputSchema;
  if (!inputs || typeof inputs !== "object") return {};
  const properties = inputs.properties || {};
  return properties[key] || {};
}

function hasPostPreferredInput(manifest, body) {
  const inputs = manifest?.inputs ?? manifest?.inputSchema;
  const required = Array.isArray(inputs?.required) ? inputs.required : Object.keys(body);
  return required.some((key) => {
    const schema = schemaForRequiredProperty(manifest, key);
    return ["array", "object", "integer", "number", "boolean"].includes(schema.type);
  });
}

function queryValue(value) {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function requestPlansFromManifest(endpoint, manifest) {
  const body = exampleBodyFromManifest(manifest);
  const declaredMethods = [manifest?.method, ...(Array.isArray(manifest?.methods) ? manifest.methods : [])]
    .filter((method) => typeof method === "string")
    .map((method) => method.toUpperCase());
  const query = new URL(endpoint);
  for (const [key, value] of Object.entries(body)) query.searchParams.set(key, queryValue(value));
  const getPlan = { method: "GET", url: query.toString(), body: null };
  const postPlan = { method: "POST", url: endpoint, body };
  if (declaredMethods.includes("POST") && !declaredMethods.includes("GET")) return [postPlan];
  if (declaredMethods.includes("GET") && !declaredMethods.includes("POST")) return [getPlan];
  if (hasPostPreferredInput(manifest, body)) return [postPlan, getPlan];
  return [getPlan, postPlan];
}

async function probeEndpoint(endpoint, timeoutMs, manifest = null) {
  if (!endpoint || !/^https:\/\//i.test(endpoint)) {
    return { attempted: false, status: null, paymentRequired: false, requirementCount: 0, networks: [], payTo: [], latencyMs: null, error: "missing_https_endpoint" };
  }
  await assertSafeEndpointHost(endpoint);
  const plans = requestPlansFromManifest(endpoint, manifest);
  let lastResult = null;
  for (const plan of plans) {
    const started = Date.now();
    try {
      const headers = { accept: "application/json" };
      if (plan.method === "POST") headers["content-type"] = "application/json";
      const res = await fetch(plan.url, {
        method: plan.method,
        headers,
        ...(plan.method === "POST" ? { body: JSON.stringify(plan.body) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      const json = parseJsonSafe(text);
      const paymentHeader = inspectEndpointPaymentHeader(res.headers);
      const requirements = extractEndpointRequirements(res.status, res.headers, json) || [];
      lastResult = {
        attempted: true,
        status: res.status,
        paymentRequired: res.status === 402 || requirements.length > 0,
        requirementCount: requirements.length,
        networks: [...new Set(requirements.map((r) => r?.network).filter(Boolean))],
        payTo: [...new Set(requirements.map((r) => String(r?.payTo || "").toLowerCase()).filter(Boolean))],
        paymentHeader: paymentHeader.headerName,
        rawJsonPaymentHeader: paymentHeader.rawJsonPaymentHeader,
        latencyMs: Date.now() - started,
        error: null,
        request: { method: plan.method, url: plan.url, body: plan.body, bodyKeys: Object.keys(plan.body || {}).sort() },
      };
      if (res.status !== 400 && res.status !== 405) return lastResult;
    } catch (err) {
      lastResult = { attempted: true, status: null, paymentRequired: false, requirementCount: 0, networks: [], payTo: [], latencyMs: Date.now() - started, error: err.name === "AbortError" ? "timeout" : err.message, request: { method: plan.method, url: plan.url, body: plan.body, bodyKeys: Object.keys(plan.body || {}).sort() } };
    }
  }
  return lastResult;
}

export async function checkToolReceipt(input = {}) {
  const timeoutMs = input.timeoutMs ?? 8_000;
  const manifestUrl = manifestUrlForInput(input);
  const slug = input.slug || inferSlugFromManifestUrl(manifestUrl);
  const manifestFetch = await fetchManifest(manifestUrl, timeoutMs);
  const manifest = manifestFetch.json;
  const parserCeilingProblems = manifestParserCeilingProblems(manifest);
  const validation = normalizeValidation(validateManifest(manifest));
  const manifestHash = validation.ok ? computeManifestHash(validation.data) : null;
  const endpoint = manifest.endpoint || manifest.url || null;
  const toolId = extractToolId(input, manifest);

  // Re-fetch immediately before probing the endpoint so the trust decision and
  // the payment-time served bytes cannot silently diverge. Runtime-only: the
  // anchored descriptor and manifest hash remain unchanged.
  let paymentManifestFetch = null;
  let paymentManifestHash = null;
  let paymentManifest = manifest;
  let paymentManifestError = null;
  try {
    paymentManifestFetch = await fetchManifest(manifestUrl, timeoutMs);
    paymentManifest = paymentManifestFetch.json;
    const paymentValidation = normalizeValidation(validateManifest(paymentManifest));
    paymentManifestHash = paymentValidation.ok ? computeManifestHash(paymentValidation.data) : null;
  } catch (err) {
    paymentManifestError = err;
  }

  let onChain = null;
  let collections = [];
  if (toolId) {
    onChain = await getToolConfig(toolId);
    if (onChain) collections = await getCollections(onChain.accessPredicate, toolId);
  }

  const endpointProbe = input.probeEndpoint === false ? {
    attempted: false,
    status: null,
    paymentRequired: false,
    requirementCount: 0,
    networks: [],
    payTo: [],
    latencyMs: null,
    error: "disabled_by_input",
  } : await probeEndpoint(endpoint, Math.min(timeoutMs, 10_000), paymentManifest);

  const hashMatchesOnChain = Boolean(onChain && manifestHash && onChain.manifestHash?.toLowerCase() === manifestHash.toLowerCase());
  const metadataMatches = Boolean(onChain && onChain.metadataURI === manifestUrl);
  const manifestCreator = creatorFromManifest(manifest);
  const creatorMatchesOnChain = Boolean(onChain && manifestCreator && onChain.creator === manifestCreator);
  const toolPassCollectionConfigured = collections.includes(TOOL_PASS_COLLECTION);
  const endpointLive = endpointProbe.attempted && endpointProbe.status != null && endpointProbe.status < 500;

  const problems = [];
  problems.push(...parserCeilingProblems);
  problems.push(...manifestFreshnessProblems({
    initial: manifestFetch,
    recheck: paymentManifestFetch,
    initialHash: manifestHash,
    recheckHash: paymentManifestHash,
  }));
  if (paymentManifestError) problems.push(`payment-time manifest re-fetch error: ${paymentManifestError.message}`);
  if (!validation.ok) problems.push("manifest failed @opensea/tool-sdk validation");
  problems.push(...canonicalHexProblems({ manifestHash, onChain }));
  problems.push(...manifestUrlReceiptProblems({ manifestUrl, slug }));
  problems.push(...endpointReceiptProblems({ endpoint, slug, manifestUrl }));
  problems.push(...creatorBindingProblems({ manifest, onChain }));
  if (toolId && !onChain) problems.push("toolId has no registry config");
  if (onChain && !metadataMatches) problems.push("on-chain metadataURI differs from checked manifest URL");
  if (onChain && !hashMatchesOnChain) problems.push("live manifest hash differs from on-chain manifestHash");
  if (onChain && !toolPassCollectionConfigured) problems.push("Tool Pass collection is not configured on the access predicate");
  if (endpointProbe.attempted && !endpointLive) problems.push("endpoint probe failed or returned server error");
  if (endpointProbe.rawJsonPaymentHeader) problems.push("endpoint payment-required challenge header is raw JSON; expected base64 JSON for x402 HTTP v2");

  const verdict = problems.length === 0 ? "pass" : validation.ok && endpointLive ? "warn" : "fail";

  return {
    slug: slug || null,
    manifestUrl,
    endpoint,
    chain: "base",
    registry: TOOL_REGISTRY,
    fetchedAt: new Date().toISOString(),
    verdict,
    problems,
    manifest: {
      status: manifestFetch.status,
      valid: validation.ok,
      hash: manifestHash,
      name: manifest.name || null,
      description: manifest.description || null,
      issues: validation.issues,
      latencyMs: manifestFetch.latencyMs,
    },
    onChain: onChain ? {
      ...onChain,
      metadataMatches,
      hashMatches: hashMatchesOnChain,
      toolPassCollectionConfigured,
      collections,
    } : null,
    endpointProbe,
    evidence: {
      rpcUrlsTried: BASE_RPC_URLS.map(rpcOrigin),
      registryCall: toolId ? "getToolConfig(uint256)" : "not attempted; no toolId supplied or present in manifest",
      predicateCall: onChain?.accessPredicate ? "getCollections(uint256)" : "not attempted; no access predicate",
      manifestBytes: manifestFetch.bytes,
      manifestUrlCanonical: manifestUrlCanonicality(manifestUrl, slug),
      manifestTextCanonical: true,
      toolPassCollection: TOOL_PASS_COLLECTION,
      endpointCanonical: endpointReceiptProblems({ endpoint, slug, manifestUrl }).length === 0,
      creatorAuthoritative: Boolean(onChain && manifestCreator && creatorMatchesOnChain),
    },
  };
}
