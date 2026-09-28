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
const MAX_BODY_CHARS = Number(process.env.AXIOM_TOOLPASS_VERIFY_MAX_BODY_CHARS || 8_192);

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
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedText(response) {
  const text = await response.text();
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…[truncated]` : text;
}

async function fetchJson(url) {
  const response = await fetchWithTimeout(url, { headers: { accept: "application/json" } });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}: ${text.slice(0, 240)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${url} did not return JSON: ${error.message}`);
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

function accessNeedsChallenge(access) {
  return Boolean(access?.x402 || access?.identityProof || access?.mode === "pass" || access?.mode === "paid-or-pass");
}

function checkChallengeHeaders(slug, manifestTool, response) {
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

  if (access.x402 && header(response, "x-402-version") !== "2") {
    fail(`${slug}: paid route missing x-402-version: 2 header`);
  }

  if (access.x402) {
    const expectedResource = access.x402.resource;
    if (expectedResource && !expectedResource.startsWith(`${BASE_URL}/api/tools/${slug}`)) {
      fail(`${slug}: manifest x402 resource ${expectedResource} is not bound to ${BASE_URL}/api/tools/${slug}`);
    }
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

  const response = await fetchWithTimeout(url, options);
  routeRows.push({ slug, method, status: response.status });
  if (!statusIsRoutePresent(response.status)) {
    const text = await readBoundedText(response);
    fail(`${slug}: ${method} ${url} returned ${response.status}: ${text.slice(0, 240)}`);
    return;
  }
  checkChallengeHeaders(slug, manifestTool, response);
}

async function probeWellKnown(slug) {
  const url = `${BASE_URL}/.well-known/ai-tool/${slug}.json`;
  const response = await fetchWithTimeout(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    const text = await readBoundedText(response);
    fail(`${slug}: well-known manifest returned ${response.status}: ${text.slice(0, 240)}`);
    return;
  }
  const text = await readBoundedText(response);
  try {
    const manifest = JSON.parse(text);
    const manifestSlug = manifest?.name || manifest?.slug || manifest?.id;
    if (manifestSlug && typeof manifestSlug === "string" && !manifestSlug.includes(slug)) {
      warn(`${slug}: well-known manifest name/id does not include slug (${manifestSlug})`);
    }
  } catch (error) {
    fail(`${slug}: well-known manifest JSON parse failed: ${error.message}`);
  }
}

const locals = localTools();
const manifest = await fetchJson(`${BASE_URL}/api/manifest`);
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
  await probeWellKnown(slug);
  await probeRoute(slug, manifestTool);
}

const byStatus = new Map();
for (const row of routeRows) byStatus.set(row.status, (byStatus.get(row.status) || 0) + 1);
const statusSummary = [...byStatus.entries()].sort((a, b) => a[0] - b[0]).map(([status, count]) => `${status}:${count}`).join(" ");

console.log(`live matrix checked ${localSlugs.size} local deployable tools against ${BASE_URL}`);
console.log(`manifest stats: total=${manifest.stats?.total} onChain=${manifest.stats?.onChain} paid=${manifest.stats?.paid} free=${manifest.stats?.free} tiered=${manifest.stats?.tiered}`);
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
