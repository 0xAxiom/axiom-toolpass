/**
 * agent-directory — pure library.
 *
 * Reads Base ERC-8257 ToolRegistry configs and returns a paginated directory of
 * registered agent-callable tools, with optional manifest enrichment for the
 * returned page. The current ERC-8004 anchor for Axiom is included as a
 * separate knownAgent entry so callers can bridge tool registry state back to
 * the agent identity that exposes it.
 */

import { computeManifestHash, validateManifest } from "@opensea/tool-sdk";
import dns from "node:dns/promises";
import net from "node:net";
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
const AGENT_REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const AXIOM_CREATOR = "0xef2cc7d15d3421629f93ffa39727f14179f31c75";
const CLAWBOTS_ORIGIN = "https://www.clawbots.org";

const ABI = parseAbi([
  "function toolCount() view returns (uint256)",
  "function getToolConfig(uint256 toolId) view returns ((address creator, string metadataURI, bytes32 manifestHash, address accessPredicate))",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MAX_MANIFEST_BYTES = 512_000;

function isUnsafeAddress(address) {
  const value = String(address || "").toLowerCase();
  const family = net.isIP(value);
  if (family === 4) {
    const parts = value.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = parts;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (family === 6) {
    return value === "::" || value === "::1" || value.startsWith("fc") ||
      value.startsWith("fd") || value.startsWith("fe80") ||
      value.startsWith("::ffff:127.") || value.startsWith("::ffff:10.") ||
      value.startsWith("::ffff:192.168.");
  }
  return true;
}

export async function assertSafeManifestUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error("manifest URL is invalid"); }
  if (url.protocol !== "https:") throw new Error("manifest URL must use https");
  if (url.username || url.password) throw new Error("manifest URL credentials are rejected");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new Error("manifest URL targets a private/local host");
  }
  let addresses;
  try {
    addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`manifest URL DNS lookup failed: ${error.message}`);
  }
  if (!addresses.length || addresses.some(({ address }) => isUnsafeAddress(address))) {
    throw new Error("manifest URL resolves to a private, loopback, link-local, multicast, or reserved address");
  }
  return url;
}

async function rpcCall(functionName, args = []) {
  const data = encodeFunctionData({ abi: ABI, functionName, args });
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
          params: [{ to: TOOL_REGISTRY, data }, "latest"],
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Error(`rpc http ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "rpc error");
      if (!json.result || json.result === "0x") throw new Error("empty rpc result");
      return decodeFunctionResult({ abi: ABI, functionName, data: json.result });
    } catch (err) {
      lastError = err;
    }
  }

  const e = new Error(`Base RPC call failed: ${lastError?.message || "unknown"}`);
  e.httpStatus = 502;
  e.code = "rpc_failed";
  throw e;
}

async function getToolConfig(toolId) {
  try {
    const config = await rpcCall("getToolConfig", [BigInt(toolId)]);
    if (!config || String(config.creator).toLowerCase() === ZERO_ADDRESS) return null;
    return {
      toolId,
      creator: String(config.creator).toLowerCase(),
      metadataURI: config.metadataURI,
      manifestHash: config.manifestHash,
      accessPredicate: String(config.accessPredicate).toLowerCase(),
    };
  } catch {
    return null;
  }
}

async function scanRegisteredTools() {
  const total = Number(await rpcCall("toolCount"));
  const out = [];
  const concurrency = 12;

  for (let start = 1; start <= total; start += concurrency) {
    const ids = [];
    for (let id = start; id < Math.min(start + concurrency, total + 1); id++) ids.push(id);
    const batch = await Promise.all(ids.map(getToolConfig));
    out.push(...batch.filter(Boolean));
  }

  return { totalRegistrySlots: total, tools: out };
}

function inferSlug(metadataURI) {
  const m = String(metadataURI || "").match(/\/ai-tool\/([^/?#]+)\.json(?:[?#].*)?$/);
  return m ? m[1] : null;
}

function inferOrigin(metadataURI) {
  try {
    return new URL(metadataURI).origin;
  } catch {
    return null;
  }
}

async function fetchManifest(tool) {
  if (!tool.metadataURI) return null;
  try {
    const manifestUrl = await assertSafeManifestUrl(tool.metadataURI);
    const res = await fetch(manifestUrl, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return {
      status: res.status,
      valid: false,
      hash: null,
      hashMatchesOnChain: false,
      error: `manifest http ${res.status}`,
    };

    const body = await res.text();
    if (Buffer.byteLength(body, "utf8") > MAX_MANIFEST_BYTES) {
      return { status: res.status, valid: false, hash: null, hashMatchesOnChain: false, error: "manifest body too large" };
    }
    const manifest = JSON.parse(body);
    const validation = validateManifest(manifest);
    const valid = Boolean(validation?.success ?? validation?.valid ?? validation?.ok);
    const canonicalManifest = validation?.data || manifest;
    const hash = valid ? computeManifestHash(canonicalManifest) : null;
    return {
      status: res.status,
      valid,
      hash,
      hashMatchesOnChain: Boolean(hash && tool.manifestHash?.toLowerCase() === hash.toLowerCase()),
      issues: validation?.error?.issues || validation?.issues || [],
      name: manifest.name || manifest.displayName || null,
      description: manifest.description || null,
      version: manifest.version || null,
      endpoint: manifest.endpoint || manifest.url || null,
      inputSchema: manifest.inputSchema || manifest.inputs || null,
      price: manifest.price || manifest.pricing || null,
    };
  } catch (err) {
    return {
      status: null,
      valid: false,
      hash: null,
      hashMatchesOnChain: false,
      error: err?.message || "manifest fetch failed",
    };
  }
}

export async function listAgentDirectory(input = {}) {
  const owner = input.owner ? input.owner.toLowerCase() : null;
  const origin = input.origin || null;
  const limit = input.limit ?? 25;
  const offset = input.offset ?? 0;
  const includeManifest = Boolean(input.includeManifest);

  const scanned = await scanRegisteredTools();
  const decorated = scanned.tools.map((tool) => ({
    ...tool,
    slug: inferSlug(tool.metadataURI),
    origin: inferOrigin(tool.metadataURI),
    isClawbotsTool: inferOrigin(tool.metadataURI) === CLAWBOTS_ORIGIN,
  }));

  let filtered = decorated;
  if (owner) filtered = filtered.filter((tool) => tool.creator === owner);
  if (origin) filtered = filtered.filter((tool) => tool.origin === origin);

  filtered.sort((a, b) => a.toolId - b.toolId);
  const page = filtered.slice(offset, offset + limit);

  const tools = includeManifest
    ? await Promise.all(page.map(async (tool) => ({ ...tool, manifest: await fetchManifest(tool) })))
    : page;

  return {
    chain: "base",
    registry: TOOL_REGISTRY,
    registryStandard: "ERC-8257",
    fetchedAt: new Date().toISOString(),
    totalRegistrySlots: scanned.totalRegistrySlots,
    totalRegistered: decorated.length,
    totalMatched: filtered.length,
    limit,
    offset,
    nextOffset: offset + tools.length < filtered.length ? offset + tools.length : null,
    filters: { owner, origin, includeManifest },
    knownAgents: [
      {
        name: "Axiom",
        standard: "ERC-8004",
        chain: "base",
        agentId: 1183,
        registry: AGENT_REGISTRY,
        metadataURI: `${CLAWBOTS_ORIGIN}/.well-known/agent-registration.json`,
        creator: AXIOM_CREATOR,
      },
    ],
    tools,
    evidence: {
      rpcUrlsTried: BASE_RPC_URLS.map(rpcOrigin),
      toolRegistryCall: "toolCount() + getToolConfig(uint256)",
      manifestEnrichment: includeManifest ? "attempted for returned page only" : "disabled",
    },
  };
}
