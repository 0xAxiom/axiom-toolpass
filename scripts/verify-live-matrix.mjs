#!/usr/bin/env node
/**
 * Verify the deployed Tool Pass route matrix from the agent consumer path.
 *
 * This is intentionally a live smoke, not a local source validator:
 *   - compares local deployable slugs to https://www.clawbots.org/api/manifest
 *   - verifies every well-known ERC-8257 manifest URL is reachable
 *   - probes every callable /api/tools/<slug> route with its manifest-declared method/example
 *   - checks paid/pass challenges expose the header-native x402/identity contract
 *
 * No payment signatures are produced and no token transfer is attempted.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOOLS = path.join(ROOT, "tools");
const DEFAULT_BASE_URL = "https://www.clawbots.org";
const BASE_URL = (process.env.AXIOM_TOOLPASS_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
const REQUEST_TIMEOUT_MS = Number(process.env.AXIOM_TOOLPASS_VERIFY_TIMEOUT_MS || 12_000);
const MAX_BODY_CHARS = Number(process.env.AXIOM_TOOLPASS_VERIFY_MAX_BODY_CHARS || 65_536);

const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

const failures = [];
const warnings = [];
const routeRows = [];

function fail(message) {
  failures.push(message);
}

function warn(message) {
  warnings.push(message);
}

function readYamlField(text, key) {
  return text.match(new RegExp(`^${key}:\\s*["']?([^"'\\s#]+)["']?`, "m"))?.[1] ?? null;
}

function localTools() {
  const rows = [];
  for (const lane of fs.readdirSync(TOOLS).sort()) {
    const lanePath = path.join(TOOLS, lane);
    if (!fs.statSync(lanePath).isDirectory()) continue;
    for (const slug of fs.readdirSync(lanePath).sort()) {
      const slugPath = path.join(lanePath, slug);
      if (!fs.statSync(slugPath).isDirectory()) continue;
      const yamlPath = path.join(slugPath, "tool.yaml");
      if (!fs.existsSync(yamlPath)) {
        rows.push({ lane, slug, deployable: true, priceUsdc: null, yamlMissing: true });
        continue;
      }
      const yaml = fs.readFileSync(yamlPath, "utf8");
      const deployableRaw = readYamlField(yaml, "deployable");
      const deployable = deployableRaw == null ? true : deployableRaw !== "false";
      rows.push({
        lane,
        slug,
        deployable,
        priceUsdc: readYamlField(yaml, "price_usdc"),
        gating: readYamlField(yaml, "gating"),
      });
    }
  }
  return rows.filter((row) => row.deployable);
}

function describeFetchError(error, url) {
  if (error?.name === "AbortError") {
    return `${url} timed out after ${REQUEST_TIMEOUT_MS}ms`;
  }
  return `${url} fetch failed: ${error?.message || error}`;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      redirect: "manual",
      ...options,
      headers: {
        "user-agent": "axiom-toolpass-live-matrix/1.0",
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(describeFetchError(error, url));
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedText(response) {
  const text = await response.text();
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…[truncated]` : text;
}

async function fetchText(url, accept = "text/plain") {
  const response = await fetchWithTimeout(url, { headers: { accept } });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}: ${text.slice(0, 240)}`);
  }
  return text;
}

async function fetchJson(url) {
  const text = await fetchText(url, "application/json");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${url} did not return JSON: ${error.message}`);
  }
}

function headerIncludesLink(response, expectedPath, expectedRel) {
  const links = response.headers.get("link") || "";
  return links.includes(`<${expectedPath}>`) && links.includes(`rel=\"${expectedRel}\"`);
}

async function checkManifestMethodContract() {
  const manifestUrl = `${BASE_URL}/api/manifest`;
  let head;
  try {
    head = await fetchWithTimeout(manifestUrl, { method: "HEAD", headers: { accept: "application/json" } });
  } catch (error) {
    fail(`/api/manifest HEAD ${error.message}`);
    return;
  }
  if (head.status !== 200) fail(`/api/manifest HEAD returned ${head.status}, expected 200`);
  if (header(head, "allow") !== "GET, HEAD") fail(`/api/manifest HEAD Allow=${header(head, "allow")} expected GET, HEAD`);
  if (!headerIncludesLink(head, "/tools", "help")) fail('/api/manifest HEAD missing Link rel="help" to /tools');
  if (!headerIncludesLink(head, "/tools.llms.txt", "alternate")) fail('/api/manifest HEAD missing Link rel="alternate" to /tools.llms.txt');
  if (!headerIncludesLink(head, "/.well-known/mcp.json", "service-desc")) fail('/api/manifest HEAD missing Link rel="service-desc" to MCP server card');
  const headBody = await head.text();
  if (headBody.length) fail(`/api/manifest HEAD returned a body (${headBody.length} bytes)`);

  let post;
  let postText = "";
  try {
    post = await fetchWithTimeout(manifestUrl, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
    });
    postText = await readBoundedText(post);
  } catch (error) {
    fail(`/api/manifest POST ${error.message}`);
    return;
  }
  if (post.status !== 405) fail(`/api/manifest POST returned ${post.status}, expected 405 method_not_allowed`);
  if (header(post, "allow") !== "GET, HEAD") fail(`/api/manifest POST Allow=${header(post, "allow")} expected GET, HEAD`);
  const payload = parseJsonMaybe(postText);
  if ((payload?.error ?? payload?.code) !== "method_not_allowed") {
    fail(`/api/manifest POST did not return method_not_allowed JSON: ${postText.slice(0, 160)}`);
  }
}

async function checkMcpMethodContract() {
  const mcpUrl = `${BASE_URL}/api/mcp`;
  let get;
  let getText = "";
  try {
    get = await fetchWithTimeout(mcpUrl, { method: "GET", headers: { accept: "application/json" } });
    getText = await readBoundedText(get);
  } catch (error) {
    fail(`/api/mcp GET ${error.message}`);
    return;
  }
  if (get.status !== 200) fail(`/api/mcp GET returned ${get.status}, expected 200`);
  if (header(get, "allow") !== "GET, HEAD, POST, OPTIONS") fail(`/api/mcp GET Allow=${header(get, "allow")} expected GET, HEAD, POST, OPTIONS`);
  if (!headerIncludesLink(get, "/tools", "help")) fail('/api/mcp GET missing Link rel="help" to /tools');
  if (!headerIncludesLink(get, "/tools.llms.txt", "alternate")) fail('/api/mcp GET missing Link rel="alternate" to /tools.llms.txt');
  if (!headerIncludesLink(get, "/api/manifest", "service-desc")) fail('/api/mcp GET missing Link rel="service-desc" to /api/manifest');
  if (!headerIncludesLink(get, "/.well-known/mcp.json", "service-desc")) fail('/api/mcp GET missing Link rel="service-desc" to MCP server card');
  const getPayload = parseJsonMaybe(getText);
  const getResult = getPayload?.result;
  if (!getResult) fail(`/api/mcp GET did not return JSON-RPC result JSON: ${getText.slice(0, 160)}`);
  const expectedToolCount = localTools().length;
  if (getResult?.toolCount !== expectedToolCount) fail(`/api/mcp GET toolCount=${getResult?.toolCount}, expected ${expectedToolCount}`);
  if (getResult?.documentation !== `${BASE_URL}/tools`) fail(`/api/mcp GET documentation=${getResult?.documentation}, expected ${BASE_URL}/tools`);
  if (getResult?.manifest !== `${BASE_URL}/api/manifest`) fail(`/api/mcp GET manifest=${getResult?.manifest}, expected ${BASE_URL}/api/manifest`);
  if (getResult?.agentTextSpec !== `${BASE_URL}/tools.llms.txt`) fail(`/api/mcp GET agentTextSpec=${getResult?.agentTextSpec}, expected ${BASE_URL}/tools.llms.txt`);
  if (!String(getResult?.hint || "").includes("tools/list") || !String(getResult?.hint || "").includes("tools/call")) {
    fail(`/api/mcp GET hint does not name tools/list and tools/call: ${getResult?.hint}`);
  }

  let head;
  try {
    head = await fetchWithTimeout(mcpUrl, { method: "HEAD", headers: { accept: "application/json" } });
  } catch (error) {
    fail(`/api/mcp HEAD ${error.message}`);
    return;
  }
  if (head.status !== 200) fail(`/api/mcp HEAD returned ${head.status}, expected 200`);
  if (header(head, "allow") !== "GET, HEAD, POST, OPTIONS") fail(`/api/mcp HEAD Allow=${header(head, "allow")} expected GET, HEAD, POST, OPTIONS`);
  if (!headerIncludesLink(head, "/tools", "help")) fail('/api/mcp HEAD missing Link rel="help" to /tools');
  if (!headerIncludesLink(head, "/tools.llms.txt", "alternate")) fail('/api/mcp HEAD missing Link rel="alternate" to /tools.llms.txt');
  if (!headerIncludesLink(head, "/api/manifest", "service-desc")) fail('/api/mcp HEAD missing Link rel="service-desc" to /api/manifest');
  if (!headerIncludesLink(head, "/.well-known/mcp.json", "service-desc")) fail('/api/mcp HEAD missing Link rel="service-desc" to MCP server card');
  if (String(header(head, "access-control-allow-headers") || "").toLowerCase().includes("x-pass-holder")) {
    fail("/api/mcp HEAD advertises deprecated x-pass-holder CORS header");
  }
  const headBody = await head.text();
  if (headBody.length) fail(`/api/mcp HEAD returned a body (${headBody.length} bytes)`);

  let options;
  try {
    options = await fetchWithTimeout(mcpUrl, { method: "OPTIONS", headers: { accept: "application/json" } });
  } catch (error) {
    fail(`/api/mcp OPTIONS ${error.message}`);
    return;
  }
  const optionsBody = await options.text();
  if (options.status !== 204) fail(`/api/mcp OPTIONS returned ${options.status}, expected 204`);
  if (header(options, "allow") !== "GET, HEAD, POST, OPTIONS") fail(`/api/mcp OPTIONS Allow=${header(options, "allow")} expected GET, HEAD, POST, OPTIONS`);
  if (!String(header(options, "access-control-allow-headers") || "").includes("payment-signature")) {
    fail("/api/mcp OPTIONS missing payment-signature CORS header");
  }
  if (String(header(options, "access-control-allow-headers") || "").toLowerCase().includes("x-pass-holder")) {
    fail("/api/mcp OPTIONS advertises deprecated x-pass-holder CORS header");
  }
  if (optionsBody.length) fail(`/api/mcp OPTIONS returned a body (${optionsBody.length} bytes)`);

  let wrongMethod;
  let wrongMethodText = "";
  try {
    wrongMethod = await fetchWithTimeout(mcpUrl, { method: "PUT", headers: { accept: "application/json" }, body: "{}" });
    wrongMethodText = await readBoundedText(wrongMethod);
  } catch (error) {
    fail(`/api/mcp PUT ${error.message}`);
    return;
  }
  if (wrongMethod.status !== 405) fail(`/api/mcp PUT returned ${wrongMethod.status}, expected 405 method_not_allowed`);
  if (header(wrongMethod, "allow") !== "GET, HEAD, POST, OPTIONS") fail(`/api/mcp PUT Allow=${header(wrongMethod, "allow")} expected GET, HEAD, POST, OPTIONS`);
  const payload = parseJsonMaybe(wrongMethodText);
  if ((payload?.error ?? payload?.code) !== "method_not_allowed") {
    fail(`/api/mcp PUT did not return method_not_allowed JSON: ${wrongMethodText.slice(0, 160)}`);
  }
}

async function postJsonRpc(method, params = {}, id = 1) {
  let response;
  try {
    response = await fetchWithTimeout(`${BASE_URL}/api/mcp`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
  } catch (error) {
    fail(`/api/mcp ${method} ${error.message}`);
    return null;
  }
  const text = await response.text();
  if (!response.ok) {
    fail(`/api/mcp ${method} returned ${response.status}: ${text.slice(0, 240)}`);
    return null;
  }
  const payload = parseJsonMaybe(text);
  if (!payload) {
    fail(`/api/mcp ${method} did not return JSON-RPC JSON`);
    return null;
  }
  if (payload.jsonrpc !== "2.0") fail(`/api/mcp ${method} response missing jsonrpc=2.0`);
  if (payload.error) fail(`/api/mcp ${method} returned JSON-RPC error: ${JSON.stringify(payload.error).slice(0, 240)}`);
  return payload.result || null;
}

function checkMcpPaymentMeta(slug, manifestTool, result) {
  if (!result?.isError) {
    fail(`/api/mcp tools/call ${slug} did not return isError:true for unauthenticated paid call`);
  }
  const payment = result?._meta?.["x402/payment"];
  if (!payment || typeof payment !== "object") {
    fail(`/api/mcp tools/call ${slug} missing structured _meta["x402/payment"]`);
    return;
  }
  if (payment.tool !== slug) fail(`/api/mcp tools/call ${slug} payment meta tool=${payment.tool}`);
  if (payment.endpoint !== `${BASE_URL}/api/tools/${slug}`) {
    fail(`/api/mcp tools/call ${slug} payment meta endpoint=${payment.endpoint}`);
  }
  if (payment.status !== 402) fail(`/api/mcp tools/call ${slug} payment meta status=${payment.status}`);
  if (payment.x402Version !== 2) fail(`/api/mcp tools/call ${slug} payment meta x402Version=${payment.x402Version}`);
  const accepts = Array.isArray(payment.accepts) ? payment.accepts : [];
  if (!accepts.length) fail(`/api/mcp tools/call ${slug} payment meta missing accepts[]`);
  accepts.forEach((requirement, index) => checkPaymentRequirement(slug, manifestTool, requirement, `/api/mcp tools/call _meta["x402/payment"].accepts[${index}]`));
  const challengeHeaders = payment.challengeHeaders || {};
  if (challengeHeaders.primary !== "payment-required" || challengeHeaders.legacyMirror !== "x-payment-required" || challengeHeaders.version !== "x-402-version") {
    fail(`/api/mcp tools/call ${slug} payment meta missing header-native challenge names`);
  }
  if (challengeHeaders.x402Version !== "2") {
    fail(`/api/mcp tools/call ${slug} payment meta x-402-version header value ${challengeHeaders.x402Version}`);
  }
  if (challengeHeaders.paymentRequired && challengeHeaders.xPaymentRequired && challengeHeaders.paymentRequired !== challengeHeaders.xPaymentRequired) {
    fail(`/api/mcp tools/call ${slug} payment meta payment-required and x-payment-required header mirrors differ`);
  }
  const headerEnvelope = parseBase64JsonMaybe(challengeHeaders.paymentRequired);
  if (!headerEnvelope) {
    fail(`/api/mcp tools/call ${slug} payment meta paymentRequired header is not parseable base64 JSON`);
  } else {
    if (headerEnvelope.x402Version !== 2 && headerEnvelope.version !== 2) {
      fail(`/api/mcp tools/call ${slug} payment meta paymentRequired x402Version/version is not 2`);
    }
    const resource = headerEnvelope.resource;
    const expectedResource = manifestTool.access?.x402?.resource ?? `${BASE_URL}/api/tools/${slug}`;
    // /api/mcp tools/call proxies into the REST adapter with POST JSON even
    // when the public catalog also offers a GET first-use example. The payment
    // challenge must bind the method the MCP proxy will retry, not a separate
    // human catalog shortcut.
    const expectedMethod = "POST";
    const resourceMethod = typeof resource?.method === "string" ? resource.method.toUpperCase() : null;
    if (!resource || typeof resource !== "object") {
      fail(`/api/mcp tools/call ${slug} payment meta paymentRequired missing top-level x402 v2 resource object`);
    } else {
      if (resource.type !== "http") fail(`/api/mcp tools/call ${slug} payment meta paymentRequired resource.type ${resource.type} is not http`);
      if (resource.url !== expectedResource) fail(`/api/mcp tools/call ${slug} payment meta paymentRequired resource.url ${resource.url} does not match manifest ${expectedResource}`);
      if (resourceMethod !== expectedMethod) fail(`/api/mcp tools/call ${slug} payment meta paymentRequired resource.method ${resource?.method} does not match MCP proxy retry method ${expectedMethod}`);
    }
    const headerAccepts = pickAccepts(headerEnvelope);
    if (!headerAccepts.length) {
      fail(`/api/mcp tools/call ${slug} payment meta paymentRequired missing accepts[]`);
    }
    if (accepts.length && headerAccepts.length && accepts.length !== headerAccepts.length) {
      fail(`/api/mcp tools/call ${slug} payment meta paymentRequired accepts length ${headerAccepts.length} does not match _meta accepts length ${accepts.length}`);
    }
    for (const [index, requirement] of headerAccepts.entries()) {
      checkPaymentRequirement(slug, manifestTool, requirement, `/api/mcp tools/call paymentRequired accepts[${index}]`);
      const metaRequirement = accepts[index];
      if (!metaRequirement) continue;
      for (const field of ["scheme", "network", "maxAmountRequired", "resource", "asset", "payTo", "amount"]) {
        const headerValue = field === "payTo" || field === "asset" ? normalizeAddress(requirement[field]) : normalizeAmount(requirement[field]);
        const metaValue = field === "payTo" || field === "asset" ? normalizeAddress(metaRequirement[field]) : normalizeAmount(metaRequirement[field]);
        if (headerValue !== metaValue) {
          fail(`/api/mcp tools/call ${slug} payment meta accepts[${index}].${field} ${metaRequirement[field]} does not match paymentRequired header ${requirement[field]}`);
        }
      }
    }
  }
}

function exampleUrl(call) {
  if (call?.example?.url) return call.example.url;
  return call?.endpoint;
}

function exampleBody(call) {
  const body = call?.example?.body;
  if (body && typeof body === "object" && !Array.isArray(body)) return body;
  return {};
}

function statusIsRoutePresent(status) {
  // 200: free/tiered public response; 400/422: validation fired; 401/403/402:
  // access gates fired. All prove the route exists. 404/405/5xx do not.
  return [200, 400, 401, 402, 403, 422].includes(status);
}

function header(response, name) {
  return response.headers.get(name);
}

function parseJsonMaybe(text) {
  if (!text || typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseBase64JsonMaybe(value) {
  if (!value || typeof value !== "string") return null;
  try {
    return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function normalizeAddress(value) {
  return typeof value === "string" ? value.toLowerCase() : value;
}

function normalizePaymentAsset(value) {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  if (normalized === "usdc") return BASE_USDC;
  return normalized;
}

function normalizeAmount(value) {
  return value == null ? null : String(value);
}

function accessNeedsChallenge(access) {
  return Boolean(access?.x402 || access?.identityProof || access?.mode === "pass" || access?.mode === "paid-or-pass");
}

function pickAccepts(envelope) {
  if (Array.isArray(envelope?.accepts)) return envelope.accepts;
  if (Array.isArray(envelope?.paymentRequirements)) return envelope.paymentRequirements;
  if (Array.isArray(envelope?.x402?.paymentRequirements)) return envelope.x402.paymentRequirements;
  return [];
}

function checkPaymentRequirement(slug, manifestTool, requirement, source) {
  const x402 = manifestTool.access?.x402;
  const identityProof = manifestTool.access?.identityProof;
  if (!x402 && !identityProof) return;
  if (!requirement || typeof requirement !== "object") {
    fail(`${slug}: ${source} did not expose a parseable payment requirement object`);
    return;
  }

  const expectedMax = normalizeAmount(x402?.maxAmountRequired ?? identityProof?.maxAmountRequired ?? "0");
  const expectedNetwork = x402?.network ?? identityProof?.network ?? "eip155:8453";
  const expectedResource = x402?.resource ?? identityProof?.resource ?? `${BASE_URL}/api/tools/${slug}`;
  const expectedPayTo = normalizeAddress(x402?.payTo ?? x402?.recipient ?? identityProof?.payTo);
  const expectedAsset = normalizePaymentAsset(x402?.asset ?? identityProof?.asset ?? BASE_USDC);

  if (requirement.scheme && requirement.scheme !== "exact") {
    fail(`${slug}: ${source} scheme ${requirement.scheme} is not exact`);
  }
  if (requirement.network !== expectedNetwork) {
    fail(`${slug}: ${source} network ${requirement.network} does not match manifest ${expectedNetwork}`);
  }
  if (normalizeAmount(requirement.maxAmountRequired) !== expectedMax) {
    fail(`${slug}: ${source} maxAmountRequired ${requirement.maxAmountRequired} does not match manifest ${expectedMax}`);
  }
  if (normalizeAmount(requirement.amount) !== expectedMax) {
    fail(`${slug}: ${source} amount ${requirement.amount} does not match manifest maxAmountRequired ${expectedMax}`);
  }
  if (expectedResource && requirement.resource !== expectedResource) {
    fail(`${slug}: ${source} resource ${requirement.resource} does not match manifest ${expectedResource}`);
  }
  if (expectedPayTo && normalizeAddress(requirement.payTo) !== expectedPayTo) {
    fail(`${slug}: ${source} payTo ${requirement.payTo} does not match manifest ${expectedPayTo}`);
  }
  if ((x402 || identityProof) && normalizePaymentAsset(requirement.asset) !== expectedAsset) {
    fail(`${slug}: ${source} asset ${requirement.asset} does not match manifest/Base USDC ${expectedAsset}`);
  }
  if (identityProof && normalizeAmount(requirement.maxAmountRequired) !== "0") {
    fail(`${slug}: ${source} identity proof must be zero-value, got ${requirement.maxAmountRequired}`);
  }
}

function checkChallengeEnvelope(slug, manifestTool, response, responseText) {
  const primaryHeader = header(response, "payment-required");
  const legacyHeader = header(response, "x-payment-required");
  const headerEnvelope = parseBase64JsonMaybe(primaryHeader);
  const legacyEnvelope = parseBase64JsonMaybe(legacyHeader);
  const bodyEnvelope = parseJsonMaybe(responseText);

  if (primaryHeader && parseJsonMaybe(primaryHeader)) {
    fail(`${slug}: payment-required header is raw JSON; expected base64 JSON`);
  }
  if (legacyHeader && parseJsonMaybe(legacyHeader)) {
    fail(`${slug}: x-payment-required header is raw JSON; expected base64 JSON`);
  }
  if (primaryHeader && !headerEnvelope) {
    fail(`${slug}: payment-required header is not parseable base64 JSON`);
  }
  if (legacyHeader && !legacyEnvelope) {
    fail(`${slug}: x-payment-required header is not parseable base64 JSON`);
  }
  if (primaryHeader && legacyHeader && primaryHeader !== legacyHeader) {
    fail(`${slug}: payment-required and x-payment-required headers differ`);
  }

  const bodyAccepts = pickAccepts(bodyEnvelope);
  const headerAccepts = pickAccepts(headerEnvelope);
  const legacyAccepts = pickAccepts(legacyEnvelope);
  if (!bodyAccepts.length) {
    fail(`${slug}: 402 body missing accepts/paymentRequirements array`);
  }
  if (!headerAccepts.length) {
    fail(`${slug}: payment-required header missing accepts/paymentRequirements array`);
  }
  if (bodyEnvelope?.x402Version !== 2 && bodyEnvelope?.version !== 2) {
    fail(`${slug}: 402 body x402Version/version is not 2`);
  }
  if (headerEnvelope?.x402Version !== 2 && headerEnvelope?.version !== 2) {
    fail(`${slug}: payment-required header x402Version/version is not 2`);
  }
  for (const [source, envelope] of [["402 body", bodyEnvelope], ["payment-required header", headerEnvelope], ["x-payment-required header", legacyEnvelope]]) {
    if (!envelope) continue;
    const resource = envelope.resource;
    if (!resource || typeof resource !== "object") {
      fail(`${slug}: ${source} missing top-level x402 v2 resource object`);
      continue;
    }
    const expectedResource = manifestTool.access?.x402?.resource ?? manifestTool.access?.identityProof?.resource ?? `${BASE_URL}/api/tools/${slug}`;
    const expectedMethod = String(manifestTool.call?.method || "GET").toUpperCase();
    const resourceMethod = typeof resource.method === "string" ? resource.method.toUpperCase() : null;
    if (resource.type !== "http") {
      fail(`${slug}: ${source} resource.type ${resource.type} is not http`);
    }
    if (resource.url !== expectedResource) {
      fail(`${slug}: ${source} resource.url ${resource.url} does not match manifest ${expectedResource}`);
    }
    if (!resourceMethod) {
      fail(`${slug}: ${source} resource.method is missing; expected manifest call method ${expectedMethod}`);
    } else if (!["GET", "POST"].includes(resourceMethod)) {
      fail(`${slug}: ${source} resource.method ${resource.method} is not a callable HTTP method`);
    } else if (resourceMethod !== expectedMethod) {
      fail(`${slug}: ${source} resource.method ${resource.method} does not match manifest call method ${expectedMethod}`);
    }
  }
  if (bodyAccepts.length && headerAccepts.length && bodyAccepts.length !== headerAccepts.length) {
    fail(`${slug}: 402 body accepts length ${bodyAccepts.length} does not match payment-required header accepts length ${headerAccepts.length}`);
  }
  if (legacyAccepts.length && headerAccepts.length && legacyAccepts.length !== headerAccepts.length) {
    fail(`${slug}: x-payment-required header accepts length ${legacyAccepts.length} does not match payment-required header accepts length ${headerAccepts.length}`);
  }

  for (const [index, requirement] of bodyAccepts.entries()) {
    checkPaymentRequirement(slug, manifestTool, requirement, `402 body accepts[${index}]`);
  }
  for (const [index, requirement] of legacyAccepts.entries()) {
    checkPaymentRequirement(slug, manifestTool, requirement, `x-payment-required header accepts[${index}]`);
  }
  for (const [index, requirement] of headerAccepts.entries()) {
    checkPaymentRequirement(slug, manifestTool, requirement, `payment-required header accepts[${index}]`);
    const bodyRequirement = bodyAccepts[index];
    const legacyRequirement = legacyAccepts[index];
    for (const field of ["scheme", "network", "maxAmountRequired", "resource", "asset", "payTo"]) {
      const headerValue = field === "payTo" || field === "asset" ? normalizeAddress(requirement[field]) : normalizeAmount(requirement[field]);
      if (bodyRequirement) {
        const bodyValue = field === "payTo" || field === "asset" ? normalizeAddress(bodyRequirement[field]) : normalizeAmount(bodyRequirement[field]);
        if (headerValue !== bodyValue) {
          fail(`${slug}: 402 body accepts[${index}].${field} ${bodyRequirement[field]} does not match payment-required header ${requirement[field]}`);
        }
      }
      if (legacyRequirement) {
        const legacyValue = field === "payTo" || field === "asset" ? normalizeAddress(legacyRequirement[field]) : normalizeAmount(legacyRequirement[field]);
        if (headerValue !== legacyValue) {
          fail(`${slug}: x-payment-required header accepts[${index}].${field} ${legacyRequirement[field]} does not match payment-required header ${requirement[field]}`);
        }
      }
    }
  }
}

function checkChallengeHeaders(slug, manifestTool, response, responseText) {
  const access = manifestTool.access || {};
  if (!accessNeedsChallenge(access)) return;
  if (response.status === 200 && (access.mode === "tiered" || access.freeTier)) {
    return;
  }
  if (response.status !== 402 && response.status !== 401 && response.status !== 403) {
    warn(`${slug}: gated manifest access mode ${JSON.stringify(access.mode)} returned ${response.status}, not a challenge/denial status`);
    return;
  }

  const hasPaymentRequired = Boolean(header(response, "payment-required") || header(response, "x-payment-required"));
  if ((access.x402 || access.identityProof) && !hasPaymentRequired) {
    fail(`${slug}: missing payment-required/x-payment-required challenge header on unauthenticated ${response.status}`);
  }

  if ((access.x402 || access.identityProof) && header(response, "x-402-version") !== "2") {
    fail(`${slug}: x402/identity route missing x-402-version: 2 header`);
  }

  if (access.x402) {
    const expectedResource = access.x402.resource;
    if (expectedResource && !expectedResource.startsWith(`${BASE_URL}/api/tools/${slug}`)) {
      fail(`${slug}: manifest x402 resource ${expectedResource} is not bound to ${BASE_URL}/api/tools/${slug}`);
    }
  }

  if (response.status === 402 && hasPaymentRequired) {
    checkChallengeEnvelope(slug, manifestTool, response, responseText);
  }
}

function textHasSlug(text, slug) {
  return text.includes(`/api/tools/${slug}`) || text.includes(`tools/${slug}`) || text.includes(`/${slug}.json`) || text.includes(slug);
}

async function checkTextDiscoverySurface(pathname, accept, localSlugs, expectedStats) {
  const url = `${BASE_URL}${pathname}`;
  let text;
  try {
    text = await fetchText(url, accept);
  } catch (error) {
    fail(`${pathname} ${error.message}`);
    return;
  }
  if (expectedStats?.total != null && !text.includes(String(expectedStats.total))) {
    fail(`${pathname} does not include manifest total ${expectedStats.total}`);
  }
  for (const slug of localSlugs) {
    if (!textHasSlug(text, slug)) {
      fail(`${pathname} missing local slug ${slug}`);
    }
  }
}

async function checkDiscoverySurfaces(manifest, localSlugs) {
  await checkTextDiscoverySurface("/tools.llms.txt", "text/plain", localSlugs, manifest.stats);
  await checkTextDiscoverySurface("/skill.md", "text/markdown", localSlugs, manifest.stats);
  await checkTextDiscoverySurface("/tools", "text/html", localSlugs, manifest.stats);
}

async function checkMcpSurface(manifest, localSlugs) {
  const cardUrl = `${BASE_URL}/.well-known/mcp.json`;
  let card;
  try {
    card = await fetchJson(cardUrl);
  } catch (error) {
    fail(`/.well-known/mcp.json ${error.message}`);
    return;
  }
  if (card.protocolVersion !== "2025-06-18" && card.schema_version !== "2025-06-18") {
    fail(`/.well-known/mcp.json protocolVersion/schema_version drifted: ${card.protocolVersion || card.schema_version}`);
  }
  if (!String(card.transport?.url || card.endpoint || "").includes("/api/mcp") && !JSON.stringify(card).includes(`${BASE_URL}/api/mcp`)) {
    fail("/.well-known/mcp.json does not advertise /api/mcp");
  }

  const discover = await postJsonRpc("server/discover", {}, 101);
  if (discover) {
    const methods = new Set(discover.methods || []);
    for (const method of ["initialize", "tools/list", "tools/call", "server/discover"]) {
      if (!methods.has(method)) fail(`/api/mcp server/discover missing method ${method}`);
    }
    if (discover.counts?.tools !== localSlugs.size) {
      fail(`/api/mcp server/discover counts.tools=${discover.counts?.tools} but local deployable tools=${localSlugs.size}`);
    }
    if (discover.counts?.onChain !== manifest.stats?.onChain) {
      fail(`/api/mcp server/discover counts.onChain=${discover.counts?.onChain} but manifest stats.onChain=${manifest.stats?.onChain}`);
    }
    const x402 = discover.authPayment?.x402 || {};
    const challengeHeaders = x402.challengeHeaders || {};
    if (x402.network !== "eip155:8453") fail(`/api/mcp server/discover x402 network ${x402.network} is not eip155:8453`);
    if (x402.paymentAuthorization !== "payment-signature") fail("/api/mcp server/discover does not advertise payment-signature retry transport");
    if (challengeHeaders.primary !== "payment-required" || challengeHeaders.legacyMirror !== "x-payment-required" || challengeHeaders.version !== "x-402-version") {
      fail("/api/mcp server/discover missing header-native x402 challenge names");
    }
  }

  const list = await postJsonRpc("tools/list", {}, 102);
  const mcpTools = Array.isArray(list?.tools) ? list.tools : [];
  if (!mcpTools.length) {
    fail("/api/mcp tools/list returned no tools");
    return;
  }
  if (mcpTools.length !== localSlugs.size) {
    fail(`/api/mcp tools/list returned ${mcpTools.length} tools but local deployable tools=${localSlugs.size}`);
  }
  const mcpByName = new Map(mcpTools.map((tool) => [tool.name, tool]));
  for (const slug of localSlugs) {
    const mcpTool = mcpByName.get(slug);
    const manifestTool = manifest.toolsBySlug?.[slug];
    if (!mcpTool) {
      fail(`/api/mcp tools/list missing local slug ${slug}`);
      continue;
    }
    if (!mcpTool.inputSchema || mcpTool.inputSchema.type !== "object") fail(`${slug}: MCP tool missing object inputSchema`);
    if (!mcpTool.outputSchema || mcpTool.outputSchema.type !== "object") fail(`${slug}: MCP tool missing object outputSchema`);
    const meta = mcpTool._meta || {};
    if (meta["axiom/endpoint"] !== `${BASE_URL}/api/tools/${slug}`) fail(`${slug}: MCP _meta axiom/endpoint mismatch: ${meta["axiom/endpoint"]}`);
    if (meta["axiom/manifest"] !== `${BASE_URL}/.well-known/ai-tool/${slug}.json`) fail(`${slug}: MCP _meta axiom/manifest mismatch: ${meta["axiom/manifest"]}`);
    if (meta["erc8257/toolId"] !== manifestTool?.onChain?.toolId) fail(`${slug}: MCP _meta erc8257/toolId ${meta["erc8257/toolId"]} does not match manifest ${manifestTool?.onChain?.toolId}`);
    if (mcpTool.annotations?.readOnlyHint !== true) fail(`${slug}: MCP annotations.readOnlyHint is not true`);
    if (mcpTool.annotations?.destructiveHint !== false) fail(`${slug}: MCP annotations.destructiveHint is not false`);
    if (mcpTool.annotations?.idempotentHint !== true) fail(`${slug}: MCP annotations.idempotentHint is not true`);
    if (manifestTool?.access?.x402) {
      const pricing = meta["x402/pricing"] || {};
      if (pricing.network !== "eip155:8453") fail(`${slug}: MCP x402 pricing network ${pricing.network} is not eip155:8453`);
      if (pricing.paymentAuthorization !== "payment-signature") fail(`${slug}: MCP x402 pricing missing payment-signature retry transport`);
      if (pricing.legacyPaymentAuthorization !== "x-payment") fail(`${slug}: MCP x402 pricing missing legacy x-payment compatibility note`);
      if (normalizePaymentAsset(pricing.asset) !== normalizePaymentAsset(manifestTool.access.x402.asset)) {
        fail(`${slug}: MCP x402 asset ${pricing.asset} does not match manifest ${manifestTool.access.x402.asset}`);
      }
      if (normalizeAmount(pricing.amount) !== normalizeAmount(manifestTool.access.x402.amount)) {
        fail(`${slug}: MCP x402 amount ${pricing.amount} does not match manifest ${manifestTool.access.x402.amount}`);
      }
      if (normalizeAmount(pricing.maxAmountRequired) !== normalizeAmount(manifestTool.access.x402.maxAmountRequired)) {
        fail(`${slug}: MCP x402 maxAmountRequired ${pricing.maxAmountRequired} does not match manifest ${manifestTool.access.x402.maxAmountRequired}`);
      }
      const facilitator = pricing.facilitator || {};
      if (!facilitator.provider || !facilitator.url || facilitator.verifyPath !== "/verify" || facilitator.settlePath !== "/settle") {
        fail(`${slug}: MCP x402 pricing missing facilitator provider/url/verify/settle metadata`);
      }
    }
    if (manifestTool?.access?.toolPass) {
      const toolPass = meta["toolPass/access"] || {};
      if (toolPass.network !== "eip155:8453") fail(`${slug}: MCP Tool Pass network ${toolPass.network} is not eip155:8453`);
      if (normalizeAddress(toolPass.contract) !== normalizeAddress(manifestTool.access.toolPass.contract)) {
        fail(`${slug}: MCP Tool Pass contract ${toolPass.contract} does not match manifest ${manifestTool.access.toolPass.contract}`);
      }
      if (toolPass.header !== "Authorization: SIWE <base64url(message)>.<0xsignature>") {
        fail(`${slug}: MCP Tool Pass access missing Authorization SIWE header guidance`);
      }
    }
  }

  const paidSentinelSlug = "gas-oracle";
  const paidSentinel = manifest.toolsBySlug?.[paidSentinelSlug];
  if (!paidSentinel?.access?.x402) {
    fail(`/api/mcp paid-call sentinel ${paidSentinelSlug} missing x402 manifest metadata`);
  } else {
    const callResult = await postJsonRpc("tools/call", { name: paidSentinelSlug, arguments: {} }, 103);
    if (callResult) checkMcpPaymentMeta(paidSentinelSlug, paidSentinel, callResult);
  }
}

async function probeRoute(slug, manifestTool) {
  const call = manifestTool.call || {};
  const method = String(call.method || "GET").toUpperCase();
  const url = exampleUrl(call) || `${BASE_URL}/api/tools/${slug}`;
  const options = { method, headers: { accept: "application/json" } };
  if (method !== "GET" && method !== "HEAD") {
    options.headers["content-type"] = "application/json";
    options.body = JSON.stringify(exampleBody(call));
  }

  let response;
  let responseText;
  try {
    response = await fetchWithTimeout(url, options);
    responseText = await readBoundedText(response);
  } catch (error) {
    fail(`${slug}: ${method} ${url} ${error.message}`);
    return;
  }
  routeRows.push({ slug, method, status: response.status });
  if (!statusIsRoutePresent(response.status)) {
    fail(`${slug}: ${method} ${url} returned ${response.status}: ${responseText.slice(0, 240)}`);
    return;
  }
  checkChallengeHeaders(slug, manifestTool, response, responseText);
}

function arrayIncludesObjectWhere(items, predicate) {
  return Array.isArray(items) && items.some((item) => item && typeof item === "object" && predicate(item));
}

function checkWellKnownManifest(slug, manifestTool, manifest) {
  const manifestSlug = manifest?.name || manifest?.slug || manifest?.id;
  if (manifestSlug && typeof manifestSlug === "string" && !manifestSlug.includes(slug)) {
    warn(`${slug}: well-known manifest name/id does not include slug (${manifestSlug})`);
  }
  if (manifest?.type !== "https://eips.ethereum.org/EIPS/eip-8257#tool-manifest-v1") {
    fail(`${slug}: well-known manifest type drifted from ERC-8257 native manifest URL`);
  }
  if (manifest?.endpoint !== `${BASE_URL}/api/tools/${slug}`) {
    fail(`${slug}: well-known endpoint ${manifest?.endpoint} is not the canonical route`);
  }

  const onChain = manifestTool?.onChain || {};
  if (manifest?.onChain?.toolId !== onChain.toolId) {
    fail(`${slug}: well-known onChain.toolId ${manifest?.onChain?.toolId} does not match aggregate manifest ${onChain.toolId}`);
  }
  if (manifest?.onChain?.chainId !== onChain.chainId) {
    fail(`${slug}: well-known onChain.chainId ${manifest?.onChain?.chainId} does not match aggregate manifest ${onChain.chainId}`);
  }
  if (normalizeAddress(manifest?.onChain?.registry) !== normalizeAddress(onChain.registry)) {
    fail(`${slug}: well-known onChain.registry ${manifest?.onChain?.registry} does not match aggregate manifest ${onChain.registry}`);
  }

  const access = manifestTool?.access || {};
  const x402 = access.x402;
  if (x402) {
    if (normalizeAddress(manifest?.creatorAddress) !== normalizeAddress(x402.payTo || x402.recipient)) {
      fail(`${slug}: well-known creatorAddress ${manifest?.creatorAddress} does not match x402 payTo/recipient`);
    }
    const hasPricing = arrayIncludesObjectWhere(manifest?.pricing, (entry) => (
      entry.protocol === "x402"
      && entry.asset === "USDC"
      && String(entry.amount) === String(x402.amount)
      && normalizeAddress(entry.recipient) === normalizeAddress(x402.payTo || x402.recipient)
    ));
    if (!hasPricing) {
      fail(`${slug}: well-known pricing missing x402 USDC amount/recipient matching aggregate manifest`);
    }
    const hasX402Auth = arrayIncludesObjectWhere(manifest?.authentication, (entry) => entry.type === "x402");
    if (!hasX402Auth) fail(`${slug}: well-known authentication missing x402 entry`);
  }

  if (access.toolPass) {
    const hasSiweAuth = arrayIncludesObjectWhere(manifest?.authentication, (entry) => (
      entry.type === "siwe"
      && entry.header === "Authorization: SIWE <base64url(message)>.<0xsignature>"
      && Number(entry.chainId) === 8453
      && normalizeAddress(entry.passContract) === normalizeAddress(access.toolPass.contract)
    ));
    if (!hasSiweAuth) {
      fail(`${slug}: well-known authentication missing SIWE Tool Pass entry matching aggregate manifest`);
    }
  }
}

async function probeWellKnown(slug, manifestTool) {
  const url = `${BASE_URL}/.well-known/ai-tool/${slug}.json`;
  let response;
  try {
    response = await fetchWithTimeout(url, { headers: { accept: "application/json" } });
  } catch (error) {
    fail(`${slug}: well-known manifest ${error.message}`);
    return;
  }
  if (!response.ok) {
    const text = await readBoundedText(response);
    fail(`${slug}: well-known manifest returned ${response.status}: ${text.slice(0, 240)}`);
    return;
  }
  const text = await readBoundedText(response);
  try {
    const manifest = JSON.parse(text);
    checkWellKnownManifest(slug, manifestTool, manifest);
  } catch (error) {
    fail(`${slug}: well-known manifest JSON parse failed: ${error.message}`);
  }
}

const locals = localTools();
let manifest;
try {
  manifest = await fetchJson(`${BASE_URL}/api/manifest`);
} catch (error) {
  fail(`/api/manifest ${error.message}`);
  manifest = { toolsBySlug: {}, stats: {} };
}
await checkManifestMethodContract();
await checkMcpMethodContract();
const toolsBySlug = manifest.toolsBySlug || {};
const localSlugs = new Set(locals.map((row) => row.slug));
const manifestSlugs = new Set(Object.keys(toolsBySlug));

for (const row of locals) {
  if (!toolsBySlug[row.slug]) fail(`${row.slug}: local deployable tool missing from live /api/manifest`);
}

for (const slug of manifestSlugs) {
  if (!localSlugs.has(slug)) warn(`${slug}: live manifest slug has no local deployable tool in this checkout`);
}

if (manifest.stats?.total !== manifestSlugs.size) {
  fail(`/api/manifest stats.total=${manifest.stats?.total} but toolsBySlug has ${manifestSlugs.size}`);
}

for (const slug of [...localSlugs].sort()) {
  const manifestTool = toolsBySlug[slug];
  if (!manifestTool) continue;
  if (!manifestTool.call?.method || !manifestTool.call?.endpoint) {
    fail(`${slug}: manifest missing call.method or call.endpoint`);
    continue;
  }
  if (!manifestTool.call.endpoint.startsWith(`${BASE_URL}/api/tools/${slug}`)) {
    fail(`${slug}: call.endpoint ${manifestTool.call.endpoint} is not bound to expected route`);
  }
  if (!manifestTool.onChain?.toolId) {
    fail(`${slug}: manifest missing onChain.toolId`);
  }
  await probeWellKnown(slug, manifestTool);
  await probeRoute(slug, manifestTool);
}

await checkMcpSurface(manifest, localSlugs);
await checkDiscoverySurfaces(manifest, localSlugs);

const byStatus = new Map();
for (const row of routeRows) byStatus.set(row.status, (byStatus.get(row.status) || 0) + 1);
const statusSummary = [...byStatus.entries()].sort((a, b) => a[0] - b[0]).map(([status, count]) => `${status}:${count}`).join(" ");

console.log(`live matrix checked ${localSlugs.size} local deployable tools against ${BASE_URL}`);
console.log(`manifest stats: total=${manifest.stats?.total} onChain=${manifest.stats?.onChain} access={paid:${manifest.stats?.paid ?? 0},pass:${manifest.stats?.pass ?? 0},paidOrPass:${manifest.stats?.paidOrPass ?? 0},tiered:${manifest.stats?.tiered ?? 0},free:${manifest.stats?.free ?? 0}} priced={x402:${manifest.stats?.x402Priced ?? 0},passOnly:${manifest.stats?.passOnly ?? 0},toolPassEligible:${manifest.stats?.toolPassEligible ?? 0}}`);
console.log(`route statuses: ${statusSummary || "none"}`);

if (warnings.length) {
  console.warn(`\nwarnings (${warnings.length}):`);
  for (const warning of warnings) console.warn(`- ${warning}`);
}

if (failures.length) {
  console.error(`\nfailures (${failures.length}):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("✓ live Tool Pass route matrix passed");
