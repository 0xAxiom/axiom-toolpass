/**
 * mcp-first-call-card — pure library.
 *
 * Fetches a public MCP Server Card and turns it into the cold-arrival receipt an
 * agent needs before connecting: endpoint, transport, capabilities, first safe
 * initialize request, optional live initialize probe, auth/payment hints, and
 * obvious legibility gaps. Network fetches are HTTPS-only with SSRF guards.
 */

import dns from "node:dns/promises";
import net from "node:net";

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 512_000;
const PRIVATE_HOSTS = new Set(["localhost", "localhost.localdomain"]);

function err(message, code = "bad_input", httpStatus = 400) {
  const e = new Error(message);
  e.code = code;
  e.httpStatus = httpStatus;
  return e;
}

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

function isPrivateIpv6(ip) {
  const value = ip.toLowerCase();
  return (
    value === "::1" ||
    value === "::" ||
    value.startsWith("fc") ||
    value.startsWith("fd") ||
    value.startsWith("fe80") ||
    value.startsWith("::ffff:127.") ||
    value.startsWith("::ffff:10.") ||
    value.startsWith("::ffff:192.168.")
  );
}

function isPrivateIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

async function assertPublicHttpsUrl(raw, { allowPath = true } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw err("url must be a valid https:// URL", "invalid_url");
  }
  if (url.protocol !== "https:") throw err("only https:// URLs are allowed", "https_required");
  if (!allowPath && (url.pathname !== "/" || url.search || url.hash)) throw err("origin must not include a path, query, or hash", "origin_only");
  if (url.username || url.password) throw err("URLs with embedded credentials are rejected", "credentials_rejected");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (PRIVATE_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw err("private/local hosts are rejected", "private_host_rejected");
  }
  if (net.isIP(host) && isPrivateIp(host)) throw err("private IP targets are rejected", "private_ip_rejected");
  let addrs;
  try {
    addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  } catch (e) {
    throw err(`DNS lookup failed for host: ${e.message}`, "dns_failed", 502);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw err("host resolves to a private, loopback, multicast, or otherwise unsafe address", "unsafe_dns_result");
  }
  return url;
}

function cardUrlFromInput(input = {}) {
  if (input.cardUrl) return input.cardUrl;
  if (!input.origin) throw err("provide either origin or cardUrl", "missing_locator");
  const origin = String(input.origin).trim().replace(/\/+$/, "");
  return `${origin}/.well-known/mcp.json`;
}

async function fetchJsonBounded(url, timeoutMs) {
  const started = Date.now();
  const res = await fetch(url, {
    headers: { accept: "application/json, application/mcp+json;q=0.9, */*;q=0.1" },
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const chunks = [];
  let bytes = 0;
  const reader = res.body?.getReader?.();
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) throw err("response body too large", "body_too_large", 502);
      chunks.push(value);
    }
  } else {
    const text = await res.text();
    bytes = Buffer.byteLength(text);
    if (bytes > MAX_BODY_BYTES) throw err("response body too large", "body_too_large", 502);
    chunks.push(Buffer.from(text));
  }
  const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return {
    status: res.status,
    ok: res.ok,
    redirected: res.status >= 300 && res.status < 400,
    contentType: res.headers.get("content-type"),
    location: res.headers.get("location"),
    bytes,
    json,
    latencyMs: Date.now() - started,
  };
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function compactStrings(items, limit = 20) {
  return [...new Set(asArray(items).map((v) => String(v || "").trim()).filter(Boolean))].slice(0, limit);
}

function absoluteEndpoint(cardUrl, endpoint, transportEndpoint) {
  const raw = endpoint || transportEndpoint || null;
  if (!raw || typeof raw !== "string") return null;
  try {
    return new URL(raw, cardUrl).toString();
  } catch {
    return null;
  }
}

function inferAuthPayment(card) {
  const haystack = JSON.stringify(card || {}).toLowerCase();
  return {
    mentionsX402: haystack.includes("x402") || haystack.includes("paymentrequired") || haystack.includes("payment required"),
    mentionsToolPass: haystack.includes("tool pass") || haystack.includes("nft") || haystack.includes("siwe") || haystack.includes("eip-3009") || haystack.includes("eip3009"),
    mentionsApiKey: haystack.includes("api key") || haystack.includes("apikey") || haystack.includes("bearer"),
    declaredSecurityKeys: Object.keys(card?.securitySchemes || card?.security || card?.auth || {}).slice(0, 20),
  };
}

function buildInitializeRequest() {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-first-call-card", version: "1.0.0" },
    },
  };
}

async function probeInitialize(endpoint, timeoutMs) {
  if (!endpoint) return { attempted: false, status: null, ok: false, jsonrpc: false, protocolVersion: null, serverName: null, error: "missing_endpoint", latencyMs: null };
  const url = await assertPublicHttpsUrl(endpoint);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify(buildInitializeRequest()),
      redirect: "manual",
      signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    const result = json?.result || json;
    return {
      attempted: true,
      status: res.status,
      ok: res.status >= 200 && res.status < 500,
      jsonrpc: Boolean(json?.jsonrpc || json?.result || json?.error),
      protocolVersion: result?.protocolVersion || null,
      serverName: result?.serverInfo?.name || result?.server?.name || null,
      error: json?.error?.message || (res.status >= 500 ? `server_error_${res.status}` : null),
      latencyMs: Date.now() - started,
    };
  } catch (e) {
    return { attempted: true, status: null, ok: false, jsonrpc: false, protocolVersion: null, serverName: null, error: e.name === "AbortError" ? "timeout" : e.message, latencyMs: Date.now() - started };
  }
}

function summarizeCard(card, cardUrl) {
  const transport = card?.transport || {};
  const endpoint = absoluteEndpoint(cardUrl, card?.endpoint, transport.endpoint);
  const tools = compactStrings(card?.tools || card?.toolNames || [], 50);
  const resources = compactStrings(card?.resources || card?.resourceNames || [], 50);
  const prompts = compactStrings(card?.prompts || card?.promptNames || [], 50);
  const capabilities = Object.keys(card?.capabilities || {}).sort();
  const serverInfo = card?.serverInfo || card?.server || {};
  const authPayment = inferAuthPayment(card);
  const problems = [];
  if (!card?.schema_version && !card?.schemaVersion) problems.push("missing schema version");
  if (!serverInfo.name && !serverInfo.title) problems.push("missing serverInfo.name/title");
  if (!endpoint) problems.push("missing endpoint");
  if (!transport.type && !card?.transportType) problems.push("missing transport.type");
  if (!capabilities.length) problems.push("missing capabilities declaration");
  if (!tools.length && card?.capabilities?.tools) problems.push("tools capability declared but no tool names listed in card");
  const firstSafeCall = {
    method: "POST",
    url: endpoint,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": card?.protocolVersion || card?.protocol_version || "2025-06-18",
    },
    body: buildInitializeRequest(),
    note: "Safe connection probe only: initializes MCP session metadata; does not invoke tools, spend funds, or send secrets.",
  };
  return {
    serverName: serverInfo.name || null,
    serverTitle: serverInfo.title || null,
    serverVersion: serverInfo.version || card?.version || null,
    description: typeof card?.description === "string" ? card.description.slice(0, 500) : null,
    schemaVersion: card?.schema_version || card?.schemaVersion || null,
    protocolVersion: card?.protocolVersion || card?.protocol_version || null,
    endpoint,
    transport: {
      type: transport.type || card?.transportType || null,
      endpoint: transport.endpoint || card?.endpoint || null,
    },
    capabilities,
    counts: { tools: tools.length, resources: resources.length, prompts: prompts.length },
    samples: { tools: tools.slice(0, 20), resources: resources.slice(0, 10), prompts: prompts.slice(0, 10) },
    authPayment,
    firstSafeCall,
    problems,
  };
}

export async function buildMcpFirstCallCard(input = {}) {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rawCardUrl = cardUrlFromInput(input);
  const cardUrlObj = await assertPublicHttpsUrl(rawCardUrl);
  const cardUrl = cardUrlObj.toString();
  const fetched = await fetchJsonBounded(cardUrl, timeoutMs);
  if (!fetched.ok || !fetched.json) {
    throw err(`MCP server card fetch failed: status ${fetched.status}`, "card_fetch_failed", fetched.status >= 500 ? 502 : 400);
  }
  const summary = summarizeCard(fetched.json, cardUrl);
  const initializeProbe = input.probeInitialize === false ? {
    attempted: false,
    status: null,
    ok: false,
    jsonrpc: false,
    protocolVersion: null,
    serverName: null,
    error: "disabled_by_input",
    latencyMs: null,
  } : await probeInitialize(summary.endpoint, timeoutMs);
  const problems = [...summary.problems];
  if (initializeProbe.attempted && !initializeProbe.ok) problems.push("initialize probe did not return a usable non-5xx response");
  const verdict = problems.length === 0 ? "ready" : summary.endpoint && summary.capabilities.length ? "partial" : "blocked";
  return {
    cardUrl,
    fetchedAt: new Date().toISOString(),
    verdict,
    problems,
    server: {
      name: summary.serverName,
      title: summary.serverTitle,
      version: summary.serverVersion,
      description: summary.description,
      schemaVersion: summary.schemaVersion,
      protocolVersion: summary.protocolVersion,
    },
    endpoint: summary.endpoint,
    transport: summary.transport,
    capabilities: summary.capabilities,
    counts: summary.counts,
    samples: summary.samples,
    authPayment: summary.authPayment,
    firstSafeCall: summary.firstSafeCall,
    initializeProbe,
    evidence: {
      cardStatus: fetched.status,
      cardContentType: fetched.contentType,
      cardBytes: fetched.bytes,
      cardLatencyMs: fetched.latencyMs,
      redirected: fetched.redirected,
      location: fetched.location,
      dnsChecked: true,
      bodyLimitBytes: MAX_BODY_BYTES,
    },
  };
}
