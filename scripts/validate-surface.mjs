#!/usr/bin/env node
/**
 * Local validator. Run before opening PRs.
 *
 *   - Every tools/<lane>/<slug>/ has route.mjs + tool.yaml (or STATUS.md if scaffold/needs-adapter)
 *   - tool.yaml.slug matches dir name
 *   - tool.yaml.lane matches parent dir
 *   - No duplicate slugs across lanes
 *   - No slug collision with axiom-agentic-tools (if local checkout present)
 *   - Lane is declared in surface.yaml
 *
 * Exits nonzero with a list of violations.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOOLS = path.join(ROOT, "tools");

const violations = [];
const seenSlugs = new Map(); // slug → lane
const laneCounts = new Map(); // lane → deployable tool dirs
const checkedSyntaxFiles = new Set();

function relative(filePath) {
  return path.relative(ROOT, filePath);
}

function checkNodeSyntax(filePath) {
  if (checkedSyntaxFiles.has(filePath)) return;
  checkedSyntaxFiles.add(filePath);
  const result = spawnSync(process.execPath, ["--check", filePath], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "syntax check failed").trim().split("\n").slice(0, 6).join("\n");
    violations.push(`${relative(filePath)}: node --check failed:\n${detail}`);
  }
}

function* walkMjsFiles(dirPath) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      yield* walkMjsFiles(entryPath);
    } else if (entry.isFile() && entry.name.endsWith(".mjs")) {
      yield entryPath;
    }
  }
}

// Read declared lanes from surface.yaml (simple line parse — avoid yaml dep)
const surfaceYaml = fs.readFileSync(path.join(ROOT, "surface.yaml"), "utf8");
const declaredLanes = new Set();
let inLanes = false;
for (const line of surfaceYaml.split("\n")) {
  if (line.startsWith("lanes:")) { inLanes = true; continue; }
  if (inLanes) {
    if (/^\S/.test(line) && !line.startsWith(" ")) break;
    const m = line.match(/^  ([a-z][a-z0-9-]*):/);
    if (m) declaredLanes.add(m[1]);
  }
}

for (const lane of fs.readdirSync(TOOLS)) {
  const lanePath = path.join(TOOLS, lane);
  if (!fs.statSync(lanePath).isDirectory()) continue;

  if (!declaredLanes.has(lane)) {
    violations.push(`lane "${lane}" exists in tools/ but not declared in surface.yaml`);
  }

  for (const slug of fs.readdirSync(lanePath)) {
    const slugPath = path.join(lanePath, slug);
    if (!fs.statSync(slugPath).isDirectory()) continue;
    laneCounts.set(lane, (laneCounts.get(lane) ?? 0) + 1);

    // Slug uniqueness
    if (seenSlugs.has(slug)) {
      violations.push(`slug "${slug}" duplicated in lanes "${seenSlugs.get(slug)}" and "${lane}"`);
    }
    seenSlugs.set(slug, lane);

    // Required files. Every tool must have both runtime code and non-runtime
    // catalog metadata. `route.mjs` is the executable source of truth consumed by
    // the website wrapper; `tool.yaml` carries deployability, gating, owner, data
    // source, and trust-signal metadata used by operators and catalog audits.
    // STATUS.md may describe a scaffold/blocker, but it does not replace either
    // required file for a deployable Tool Pass directory.
    const routePath = path.join(slugPath, "route.mjs");
    const yamlPath = path.join(slugPath, "tool.yaml");
    const hasRoute = fs.existsSync(routePath);
    const hasYaml = fs.existsSync(yamlPath);
    const hasStatus = fs.existsSync(path.join(slugPath, "STATUS.md"));

    if (!hasYaml) {
      violations.push(`${lane}/${slug}: missing tool.yaml`);
    }

    if (!hasRoute) {
      violations.push(`${lane}/${slug}: missing route.mjs`);
      continue;
    }

    for (const mjsPath of walkMjsFiles(slugPath)) {
      checkNodeSyntax(mjsPath);
    }

    // Check route.mjs for `export ... tool` (covers `export const tool` and
    // `export { tool, handler }` patterns) + `handler` symbol.
    const src = fs.readFileSync(routePath, "utf8");
    const hasToolExport = /export\s+(const|let|var)\s+tool\b/.test(src) || /export\s*\{\s*[^}]*\btool\b[^}]*\}/.test(src);
    const hasHandlerExport = /export\s+(async\s+)?function\s+handler\b/.test(src) || /export\s+(const|let|var)\s+handler\b/.test(src) || /export\s*\{\s*[^}]*\bhandler\b[^}]*\}/.test(src);

    if (!hasStatus && (!hasToolExport || !hasHandlerExport)) {
      const missing = [
        !hasToolExport ? "tool" : null,
        !hasHandlerExport ? "handler" : null,
      ].filter(Boolean).join(" + ");
      violations.push(`${lane}/${slug}/route.mjs: missing export ${missing} (or add STATUS.md if scaffold/needs-adapter)`);
    }

    // Lane/category drift guard. The directory lane is the Surface B routing
    // contract; buyer-facing route descriptors and operator metadata must not
    // invent parallel singleton categories such as "defi" that hide the real
    // lane from agents reading generated catalogs.
    const routeCategory = src.match(/\bcategory:\s*["']([^"']+)["']/)?.[1];
    if (routeCategory && routeCategory !== lane) {
      violations.push(`${lane}/${slug}/route.mjs: tool.category is ${JSON.stringify(routeCategory)}, expected lane ${JSON.stringify(lane)}`);
    }

    // Buyer-safety guard for public tool descriptors. Tool Pass endpoints may
    // return evidence and risk labels, but generated catalogs must not market
    // outputs as trading/rebalancing recommendations.
    for (const phrase of [
      "rebalancing suggestions",
      "suggests rebalancing moves",
      "trading recommendations",
      "financial advice",
    ]) {
      if (phrase === "financial advice" && src.includes("does not provide trading instructions, recommendations, or financial advice")) {
        continue;
      }
      if (src.toLowerCase().includes(phrase)) {
        violations.push(`${lane}/${slug}/route.mjs: public descriptor must avoid advice/recommendation phrasing: ${JSON.stringify(phrase)}`);
      }
    }

    // Pricing-shape guard. Surface B production adapters currently implement
    // fixed-price x402 quotes plus Tool Pass predicate/identity gates. Metered
    // or `upto` pricing needs separate nonce, usage accounting, settlement, and
    // manifest fields; do not let a descriptor imply it before the adapter and
    // consumer docs have a first-use contract.
    const unsupportedRoutePricing = [
      /\b(?:pricingMode|priceMode|scheme|type)\s*:\s*["'](?:upto|metered|usage|usage-based|dynamic)["']/i,
      /\b(?:metered|usageBased|usageMeter)\s*:\s*true\b/i,
    ];
    for (const pattern of unsupportedRoutePricing) {
      if (pattern.test(src)) {
        violations.push(`${lane}/${slug}/route.mjs: Surface B pricing descriptors are fixed-price-only until explicit metered/upto adapter support lands`);
      }
    }
    if (/pricing\s*:\s*\{[\s\S]*?x402\s*:\s*\{[\s\S]*?network\s*:\s*["']base["']/m.test(src)) {
      violations.push(`${lane}/${slug}/route.mjs: x402 pricing.network must use CAIP-2 eip155:8453, not legacy base`);
    }

    if (hasYaml) {
      const yaml = fs.readFileSync(yamlPath, "utf8");
      const yamlLane = yaml.match(/^lane:\s*["']?([^"'\s#]+)["']?/m)?.[1];
      const yamlCategory = yaml.match(/^category:\s*["']?([^"'\s#]+)["']?/m)?.[1];
      if (yamlLane && yamlLane !== lane) {
        violations.push(`${lane}/${slug}/tool.yaml: lane is ${JSON.stringify(yamlLane)}, expected ${JSON.stringify(lane)}`);
      }
      if (yamlCategory && yamlCategory !== lane) {
        violations.push(`${lane}/${slug}/tool.yaml: category is ${JSON.stringify(yamlCategory)}, expected lane ${JSON.stringify(lane)}`);
      }
      if (/^\s*network:\s*["']?base["']?\s*$/m.test(yaml)) {
        violations.push(`${lane}/${slug}/tool.yaml: x402 network metadata must use CAIP-2 eip155:8453, not legacy base`);
      }
      if (/^\s*(pricingMode|priceMode|scheme|type):\s*["']?(upto|metered|usage|usage-based|dynamic)["']?\s*$/im.test(yaml)
        || /^\s*(metered|usageBased|usageMeter):\s*true\s*$/im.test(yaml)) {
        violations.push(`${lane}/${slug}/tool.yaml: Surface B pricing metadata is fixed-price-only until explicit metered/upto adapter support lands`);
      }
    }
  }
}

// Cross-repo slug collision check (best-effort — only if axiom-agentic-tools exists locally)
const agenticToolsDir = path.resolve(ROOT, "../axiom-agentic-tools/api/_tools");
if (fs.existsSync(agenticToolsDir)) {
  for (const slug of fs.readdirSync(agenticToolsDir)) {
    if (seenSlugs.has(slug)) {
      violations.push(`slug "${slug}" exists in BOTH axiom-toolpass (lane ${seenSlugs.get(slug)}) AND axiom-agentic-tools — collision`);
    }
  }
}

// First-use docs drift guard. These stale phrases have previously routed agents
// to the human /tools page as if it were callable, implied every route was POST,
// or described the pre-gating/all-free migration state after production gates
// were live. Keep the repo docs aligned with /api/manifest as the source of
// executable method, body, payment, Tool Pass, and ERC-8257 metadata.
const runtimeSentinelChecks = [
  {
    file: "tools/base/x402-preflight/lib.mjs",
    required: [
      "payment challenge payload version disagrees with x-402-version header",
      "payment challenge payload versions disagree",
      "validAfter greater than or equal to expiresAt",
      "chainId ?? req.chain_id",
      "Number.parseInt(s, 16)",
      "payloadVersions",
      "expiresAt: req?.expiresAt",
      "validAfter: req?.validAfter",
      "serializeProbeBody",
      "MAX_REQUEST_BODY_BYTES",
      "body_too_large",
      "requestBodyBytes",
      "parsePaymentResponse",
      "paymentResponse",
      "payment-response",
      "body must be a JSON object",
      "invalid_body_shape",
    ],
  },
  {
    file: "tools/base/x402-cost-guard/lib.mjs",
    required: [
      "payment challenge payload version is not x402 v2",
      "nonV2PayloadVersionPresent",
      "payloadVersions",
      "NEAR_EXPIRY_MS",
      "quote expires within 60 seconds",
      "one or more requirements expire within 60 seconds",
      "cheapestCompatibleNearExpiry",
      "!cheapestCompatibleNearExpiry",
      "pathFromResource",
      "resourcePathDrift",
      "receiverAuthorizer",
      "receiverAuthorizerDrift",
      "multiple receiverAuthorizer values were present",
      "receiverAuthorizerExplicitlyUnbound",
      "callers must explicitly bind the intended receiver authorizer before signing",
    ],
  },
];

for (const check of runtimeSentinelChecks) {
  const filePath = path.join(ROOT, check.file);
  if (!fs.existsSync(filePath)) {
    violations.push(`${check.file}: missing runtime safety sentinel file`);
    continue;
  }
  const text = fs.readFileSync(filePath, "utf8");
  for (const phrase of check.required || []) {
    if (!text.includes(phrase)) {
      violations.push(`${check.file}: missing runtime safety sentinel: ${JSON.stringify(phrase)}`);
    }
  }
}

const liveMatrixPath = path.join(ROOT, "scripts", "verify-live-matrix.mjs");
if (fs.existsSync(liveMatrixPath)) {
  const liveMatrix = fs.readFileSync(liveMatrixPath, "utf8");
  if (liveMatrix.includes("parseBase64JsonMaybe(primaryHeader) || parseJsonMaybe(primaryHeader)")
    || liveMatrix.includes("parseBase64JsonMaybe(legacyHeader) || parseJsonMaybe(legacyHeader)")
    || !liveMatrix.includes("payment-required header is raw JSON; expected base64 JSON")
    || !liveMatrix.includes("x-payment-required header is raw JSON; expected base64 JSON")
    || !liveMatrix.includes("does not match payment-required header accepts length")
    || !liveMatrix.includes("x-payment-required header accepts[${index}].${field}")
    || !liveMatrix.includes("402 body accepts[${index}].${field}")
    || !liveMatrix.includes("normalizePaymentAsset")
    || !liveMatrix.includes("x402 || identityProof")
    || !liveMatrix.includes("x402/identity route missing x-402-version: 2 header")
    || !liveMatrix.includes("missing top-level x402 v2 resource object")
    || !liveMatrix.includes("resource.url ${resource.url} does not match manifest")
    || !liveMatrix.includes("resource.method is missing; expected manifest call method")
    || !liveMatrix.includes("resource.method ${resource.method} does not match manifest call method")
    || !liveMatrix.includes("amount ${requirement.amount} does not match manifest maxAmountRequired")
    || !liveMatrix.includes("does not match manifest/Base USDC")) {
    violations.push("scripts/verify-live-matrix.mjs: live x402 challenge verifier must reject raw JSON payment-required headers, require base64 JSON, compare every body/header accept entry, enforce top-level x402 v2 resource objects and methods, and bind priced plus zero-value identity-proof amount/asset fields to manifest/Base USDC");
  }
  if (!liveMatrix.includes("describeFetchError")
    || !liveMatrix.includes("timed out after ${REQUEST_TIMEOUT_MS}ms")
    || !liveMatrix.includes("well-known manifest ${error.message}")
    || !liveMatrix.includes("/api/mcp ${method} ${error.message}")) {
    violations.push("scripts/verify-live-matrix.mjs: live verifier must convert timeout/fetch aborts into scoped failures instead of uncaught process crashes");
  }
  if (!liveMatrix.includes("checkDiscoverySurfaces")
    || !liveMatrix.includes("/tools.llms.txt")
    || !liveMatrix.includes("/skill.md")
    || !liveMatrix.includes("/tools")
    || !liveMatrix.includes("missing local slug ${slug}")) {
    violations.push("scripts/verify-live-matrix.mjs: live verifier must check human and agent discovery surfaces (/tools, /tools.llms.txt, /skill.md) for every local deployable slug and manifest total");
  }
  if (!liveMatrix.includes("checkManifestMethodContract")
    || !liveMatrix.includes("/api/manifest HEAD returned")
    || !liveMatrix.includes("/api/manifest POST returned")
    || !liveMatrix.includes("method_not_allowed")
    || !liveMatrix.includes("rel=\"service-desc\"")) {
    violations.push("scripts/verify-live-matrix.mjs: live verifier must check /api/manifest GET-adjacent method contract with HEAD no body, GET/HEAD Allow headers, discovery Link headers, and POST 405 method_not_allowed JSON");
  }
  if (!liveMatrix.includes("checkMcpMethodContract")
    || !liveMatrix.includes("/api/mcp GET returned")
    || !liveMatrix.includes("/api/mcp GET toolCount")
    || !liveMatrix.includes("/api/mcp GET documentation")
    || !liveMatrix.includes("/api/mcp GET manifest")
    || !liveMatrix.includes("/api/mcp GET agentTextSpec")
    || !liveMatrix.includes("/api/mcp GET hint does not name tools/list and tools/call")
    || !liveMatrix.includes("/api/mcp HEAD returned")
    || !liveMatrix.includes("/api/mcp OPTIONS returned")
    || !liveMatrix.includes("/api/mcp PUT returned")
    || !liveMatrix.includes("/api/mcp HEAD missing Link rel=\"alternate\" to /tools.llms.txt")
    || !liveMatrix.includes("/api/mcp OPTIONS missing payment-signature CORS header")
    || !liveMatrix.includes("/api/mcp PUT did not return method_not_allowed JSON")
    || !liveMatrix.includes("/api/mcp OPTIONS advertises deprecated x-pass-holder CORS header")) {
    violations.push("scripts/verify-live-matrix.mjs: live verifier must check /api/mcp method/discovery contract with GET first-use JSON, HEAD no body, OPTIONS 204, GET/HEAD/POST/OPTIONS Allow headers, discovery Link headers, payment-signature CORS, no deprecated x-pass-holder, and wrong-method 405 method_not_allowed JSON");
  }
  if (!liveMatrix.includes("checkMcpPaymentMeta")
    || !liveMatrix.includes("tools/call")
    || !liveMatrix.includes("_meta[\"x402/payment\"]")
    || !liveMatrix.includes("paidSentinelSlug = \"gas-oracle\"")
    || !liveMatrix.includes("did not return isError:true for unauthenticated paid call")
    || !liveMatrix.includes("payment meta paymentRequired header is not parseable base64 JSON")
    || !liveMatrix.includes("payment meta payment-required and x-payment-required header mirrors differ")
    || !liveMatrix.includes("payment meta paymentRequired missing top-level x402 v2 resource object")
    || !liveMatrix.includes("The payment")
    || !liveMatrix.includes("method the MCP proxy will retry")
    || !liveMatrix.includes("does not match MCP proxy retry method")
    || !liveMatrix.includes("payment meta accepts[${index}].${field}")) {
    violations.push("scripts/verify-live-matrix.mjs: live verifier must call a representative paid MCP tool and assert structured _meta[\"x402/payment\"] with isError:true, gas-oracle endpoint binding, accepts[] requirement fields, mirrored base64 payment-required headers, x402 v2 resource metadata, POST method binding for the MCP proxy retry path, and field parity between _meta accepts[] and the decoded challenge header");
  }
  if (!liveMatrix.includes("MCP _meta axiom/manifest mismatch")
    || !liveMatrix.includes("MCP annotations.readOnlyHint is not true")
    || !liveMatrix.includes("MCP x402 asset")
    || !liveMatrix.includes("MCP x402 amount")
    || !liveMatrix.includes("legacyPaymentAuthorization")
    || !liveMatrix.includes("facilitator provider/url/verify/settle metadata")
    || !liveMatrix.includes("MCP Tool Pass network")
    || !liveMatrix.includes("Authorization: SIWE <base64url(message)>.<0xsignature>")) {
    violations.push("scripts/verify-live-matrix.mjs: live MCP tools/list verifier must bind per-tool manifest URLs, read-only annotations, x402 asset/amount/max/facilitator/legacy header metadata, and Tool Pass SIWE network/contract/header metadata to aggregate manifest data");
  }
}

const docDriftChecks = [
  {
    file: "surface.yaml",
    forbidden: [
      "url_pattern: /tools/<lane>/<slug>",
      "NFT Tool Pass holders only (planned; today: free)",
      "ERC-8004 agent #1183",
      "ERC-8004 agent #54569",
      "Surface A ERC-8004 agent #54569",
      "NOT registered to ERC-8004 agent",
      "NOT discoverable on x402 Bazaar",
      "x-tool-pass-signature",
      "--wallet-provider private-key",
      "privateKeyToAccount",
    ],
    required: [
      "first_use_contract",
      "toolsBySlug.<slug>.call",
      "x402_contract",
      "payment-required",
      "x-payment-required",
      "x-402-version",
      "eip155:8453",
      "payment-signature",
      "maxAmountRequired/asset/payTo/resource binding",
      "toolpass_contract",
      "Authorization: SIWE",
      "custody_contract",
      "managed wallet/provider",
      "pass_only_contract",
      "maxAmountRequired: '0'",
    ],
  },
  {
    file: "package.json",
    forbidden: [
      "www.clawbots.org/tools/<lane>/<slug>",
    ],
  },
  {
    file: "README.md",
    forbidden: [
      "www.clawbots.org/tools/<lane>/<slug>",
      "Every tool is an HTTP POST endpoint",
      "**Total** | **24**",
      "existing 41-tool catalog",
      "ERC-8004 #54569",
      "ERC-8004 agent #54569",
      "ERC-8004 Agent: #54569 on Base",
    ],
    required: [
      "## Current production posture",
      "not to add another endpoint",
      "stale backlog prompts",
    ],
  },
  {
    file: "docs/ARCHITECTURE.md",
    forbidden: [
      "Today every `/api/tools/<slug>` is free public access",
      "currently has 41 enabled Tool Pass tools",
      "NFT gating (planned, not implemented)",
      "x-tool-pass-signature",
      "www.clawbots.org/tools/...",
    ],
    required: [
      "stats.total",
      "stats.onChain",
      "instead of a hand-maintained prose number",
    ],
  },
  {
    file: "docs/HOW-TO-ADD-A-TOOL.md",
    forbidden: [
      "https://www.clawbots.org/tools/<lane>/<slug>",
      "Status 200 + valid JSON matching `outputsZod` = shipped",
      "free and free-tier tools return `200`; priced tools return a `402` x402 envelope",
    ],
    required: [
      "do not start by adding a new endpoint",
      "toolsBySlug.<slug>.call",
      "duplicate slug",
    ],
  },
  {
    file: "docs/DECISION-TREE.md",
    forbidden: [
      "www.clawbots.org/tools/",
      "www.clawbots.org/tools/<lane>/<slug>",
      "ERC-8004 agent #1183",
      "ERC-8004 agent #54569",
      "Bazaar / ERC-8004",
      "ERC-8004 identity",
      "TypeScript SDK for talking to ERC-8004 registry",
      "NOT in x402 public market",
      "Surface B is for NFT Tool Pass holders",
      "Agent-flavored (free read)",
    ],
    required: [
      "reconcile the live/source catalog",
      "do not add a duplicate endpoint",
      "Surface B first-use contract",
      "toolsBySlug.<slug>.call",
      "payment-required",
      "x-payment-required",
      "x-402-version",
      "access.x402.maxAmountRequired",
      "maximum spend ceiling",
      "managed wallet/provider",
      "Authorization: SIWE",
      "maxAmountRequired: \"0\"",
    ],
  },
  {
    file: "tools/axiom/axiom-whale-alerts/README.md",
    forbidden: [
      "whale dumped",
      "sell-side",
      "dumper just hit",
      "curl -s 'https://www.clawbots.org/api/tools/axiom-whale-alerts'",
    ],
    required: [
      "liquidity-outflow review",
      "not a recommendation or position call",
      "route matched events for review",
      "curl -i 'https://www.clawbots.org/api/tools/axiom-whale-alerts'",
      "payment-required",
      "x-payment-required",
      "x-402-version",
    ],
  },
];

for (const check of docDriftChecks) {
  const filePath = path.join(ROOT, check.file);
  if (!fs.existsSync(filePath)) continue;
  const text = fs.readFileSync(filePath, "utf8");
  for (const phrase of check.forbidden) {
    if (text.includes(phrase)) {
      violations.push(`${check.file}: stale first-use docs phrase still present: ${JSON.stringify(phrase)}`);
    }
  }
  for (const phrase of check.required || []) {
    if (!text.includes(phrase)) {
      violations.push(`${check.file}: missing required first-use docs phrase: ${JSON.stringify(phrase)}`);
    }
  }
}

// README count drift guard. The README is a first-use surface for agents and
// humans deciding whether this repo is the canonical Tool Pass catalog. Keep its
// lane counts tied to the source tree rather than letting old catalog totals
// survive after tools move between lanes or are added/retired.
const readmePath = path.join(ROOT, "README.md");
if (fs.existsSync(readmePath)) {
  const readme = fs.readFileSync(readmePath, "utf8");
  const readmeCounts = new Map();
  let readmeTotal = null;
  for (const line of readme.split("\n")) {
    const laneMatch = line.match(/^\|\s*([a-z][a-z0-9-]*)\s*\|\s*(\d+)\s*\|/);
    if (laneMatch) {
      readmeCounts.set(laneMatch[1], Number(laneMatch[2]));
      continue;
    }
    const totalMatch = line.match(/^\|\s*\*\*Total\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|/);
    if (totalMatch) readmeTotal = Number(totalMatch[1]);
  }

  for (const lane of [...declaredLanes].sort()) {
    const actual = laneCounts.get(lane) ?? 0;
    const documented = readmeCounts.get(lane);
    if (documented !== actual) {
      violations.push(`README.md: lane count for ${lane} is ${documented ?? "missing"}, expected ${actual}`);
    }
  }

  for (const lane of readmeCounts.keys()) {
    if (!declaredLanes.has(lane)) {
      violations.push(`README.md: lane count row for undeclared lane ${lane}`);
    }
  }

  if (readmeTotal !== seenSlugs.size) {
    violations.push(`README.md: total count is ${readmeTotal ?? "missing"}, expected ${seenSlugs.size}`);
  }

  const readmeBuyerSentinels = [
    "payment-required",
    "x-payment-required",
    "x-402-version",
    "payment-signature",
    "parse the header challenge first",
    "maximum spend",
    "accepts[0].amount",
    "maxAmountRequired",
    "validAfter",
    "payTo",
    "resource",
    "managed wallet/provider",
    "HTTP Message Signatures",
    "registrationUrl",
    "signatureSchemes",
    "already anchored per-tool ERC-8257 manifests may preserve a legacy `authentication.header` example",
    "non-anchored discovery surfaces teach `payment-signature` without mutating registered manifest hashes",
    "fixed-price-only until explicit `upto`/metered support lands",
    "settlement amount is actual usage and must be <= the signed maximum",
  ];
  if (readmeBuyerSentinels.some(sentinel => !readme.includes(sentinel)) || !/do not paste raw private keys/i.test(readme)) {
    violations.push("README.md: x402 first-use docs must name header-native payment-required / x-payment-required / x-402-version handling, payment-signature retry transport, maximum spend ceilings, accepts[0].amount plus maxAmountRequired, approved payTo/resource binding, managed wallet/provider custody boundary, HTTP Message Signatures response-integrity metadata, and validAfter clock-skew handling");
  }
  if (!readme.includes("curl -i 'https://www.clawbots.org/api/tools/gas-oracle'") || readme.includes("curl -s 'https://www.clawbots.org/api/tools/gas-oracle'")) {
    violations.push("README.md: paid direct-HTTP gas-oracle example must use curl -i so first-use callers can see payment-required / x-payment-required / x-402-version headers before signing");
  }
  const readmeAdviceBoundarySentinels = [
    "must not tell callers to buy, sell, hold, front-run, enter, exit",
    "inspect, compare, retrieve, verify, or route for review",
    "financial advice and trade execution outside the tool response and docs",
  ];
  if (readmeAdviceBoundarySentinels.some(sentinel => !readme.includes(sentinel))) {
    violations.push("README.md: paid tool first-use docs must preserve the financial-advice boundary and use neutral research/review verbs");
  }
  const readmeSpecMirrorSentinels = [
    "https://eips.ethereum.org/EIPS/eip-8257",
    "https://ercs.ethereum.org/ERCS/erc-8257",
    "Do not make first-use Tool Pass docs depend on one mirror only",
  ];
  if (readmeSpecMirrorSentinels.some(sentinel => !readme.includes(sentinel))) {
    violations.push("README.md: ERC-8257 first-use docs must include primary EIP plus ERC mirror references and avoid one-spec-mirror dependency");
  }
  const readmeStreamingSentinels = [
    "Current Tool Pass tools return final JSON",
    "streaming: \"ndjson\"",
    "validate each chunk",
    "await x402 settlement",
    "First byte is not the receipt",
  ];
  if (readmeStreamingSentinels.some(sentinel => !readme.includes(sentinel))) {
    violations.push("README.md: streaming docs must say current tools return final JSON and future NDJSON streams require chunk validation plus awaited settlement/reporting side effects");
  }
  const readmeRuntimeAdapterSentinels = [
    "current production adapter is Vercel",
    "Cloudflare Workers",
    "fetch(request, env)",
    "Express `(req, res)` adapter",
    "awaited reporting side effects",
  ];
  if (readmeRuntimeAdapterSentinels.some(sentinel => !readme.includes(sentinel))) {
    violations.push("README.md: runtime adapter docs must keep tool modules portable across Vercel, Cloudflare Workers fetch(request, env), and Express while assigning awaited side effects to adapters");
  }
  const readmeToolSdkParitySentinels = [
    "Tool SDK parity and reporting identity",
    "--tool-ref",
    "8453,<toolRegistryAddress>,116",
    "8453,x402_bazaar,<id>",
    "server-side reporting identity must be resolved from live discovery and registry state",
    "Pass-only predicateGate flows are zero-value identity proofs",
    "maxAmountRequired: \"0\"",
    "adapter must await verification, settlement/reporting, and Tool Pass usage receipts",
    "settlement-failed",
    "reporting-failed",
    "predicate-identity",
    "shared-store replayGuard",
  ];
  if (readmeToolSdkParitySentinels.some(sentinel => !readme.includes(sentinel))) {
    violations.push("README.md: Tool SDK parity docs must distinguish caller --tool-ref references from server-resolved reporting identity, name composite coordinates, zero-value predicateGate flows, awaited reporting, and shared-store replayGuard requirements");
  }
}

const howToPath = path.join(ROOT, "docs/HOW-TO-ADD-A-TOOL.md");
if (fs.existsSync(howToPath)) {
  const howTo = fs.readFileSync(howToPath, "utf8");
  if (!howTo.includes("payment-required") || !howTo.includes("x-payment-required") || !howTo.includes("x-402-version") || !howTo.includes("payment-signature") || !howTo.includes("header challenge first") || !howTo.includes("maximum spend ceiling") || !howTo.includes("accepts[0].amount") || !howTo.includes("access.x402.maxAmountRequired") || !howTo.includes("validAfter") || !howTo.includes("approved x402 requirement") || !howTo.includes("payTo") || !howTo.includes("resource") || !howTo.includes("managed wallet/provider") || !howTo.includes("raw private keys") || !howTo.includes("HTTP Message Signatures") || !howTo.includes("registrationUrl") || !howTo.includes("signatureSchemes") || !howTo.includes("legacy `authentication.header` example") || !howTo.includes("aggregate `/api/manifest` first-use metadata")) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: invocation docs must teach header-native payment-required / x-payment-required / x-402-version handling, payment-signature retry transport, buyer max-spend ceilings, accepts[0].amount plus maxAmountRequired, approved payTo/resource binding, managed wallet/provider custody boundary, HTTP Message Signatures response-integrity metadata, EIP-3009 validAfter clock-skew handling, and the hash-stable per-tool manifest vs aggregate first-use metadata boundary");
  }
  const howToFixedPriceSentinels = [
    "fixed-price-only until explicit `upto`/metered support lands",
    "single-use nonce",
    "validAfter/deadline window",
    "settlement amount is actual usage and must be <= the signed maximum",
  ];
  if (howToFixedPriceSentinels.some(sentinel => !howTo.includes(sentinel))) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: pricing guidance must keep Surface B fixed-price-only until explicit metered/upto nonce, timing, usage, and settlement semantics land");
  }
  const howToAdviceBoundarySentinels = [
    "must not provide financial advice or trading recommendations",
    "buy, sell, hold, front-run, enter, exit, ape, or accumulate",
    "trading decision remains outside the Tool Pass response",
  ];
  if (howToAdviceBoundarySentinels.some(sentinel => !howTo.includes(sentinel))) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: tool wording guidance must forbid financial advice/trading recommendations and require neutral caller verbs");
  }
  const howToSpecMirrorSentinels = [
    "https://eips.ethereum.org/EIPS/eip-8257",
    "https://ercs.ethereum.org/ERCS/erc-8257",
    "must not depend on one spec-rendering site",
  ];
  if (howToSpecMirrorSentinels.some(sentinel => !howTo.includes(sentinel))) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: ERC-8257 verification docs must retain primary EIP mirror plus secondary ERC mirror guidance");
  }
  const howToStreamingSentinels = [
    "Surface B tools currently return final JSON responses",
    "streaming: false | \"ndjson\"",
    "validate every chunk before sending it",
    "First byte is not completion",
    "awaited economic side effects",
  ];
  if (howToStreamingSentinels.some(sentinel => !howTo.includes(sentinel))) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: streaming guidance must keep current tools final-JSON and require explicit NDJSON schemas, per-chunk validation, and awaited economic side effects before completion");
  }
  const howToRuntimeAdapterSentinels = [
    "Vercel adapter",
    "Cloudflare Workers",
    "fetch(request, env)",
    "Express adapter",
    "Do not import host-specific request/response helpers",
    "do not depend on background work after the HTTP response",
  ];
  if (howToRuntimeAdapterSentinels.some(sentinel => !howTo.includes(sentinel))) {
    violations.push("docs/HOW-TO-ADD-A-TOOL.md: tool authoring docs must preserve host-adapter portability and forbid response-after-background-work assumptions");
  }
}

const architecturePath = path.join(ROOT, "docs/ARCHITECTURE.md");
if (fs.existsSync(architecturePath)) {
  const architecture = fs.readFileSync(architecturePath, "utf8");
  if (!architecture.includes("managed wallet/provider") || !architecture.includes("maximum spend ceiling") || !architecture.includes("accepts[0].amount") || !architecture.includes("maxAmountRequired") || !architecture.includes("payTo") || !architecture.includes("resource") || !architecture.includes("response-integrity") || !architecture.includes("validAfter") || !architecture.includes("raw-private-key-shaped examples")) {
    violations.push("docs/ARCHITECTURE.md: payment architecture must preserve buyer custody boundaries, spend caps, accepts[0].amount plus maxAmountRequired binding, response-integrity metadata, and validAfter handling");
  }
  const architectureFixedPriceSentinels = [
    "fixed-price-only until explicit `upto`/metered support lands",
    "single-use nonce",
    "validAfter/deadline window",
    "settlement amount is actual usage and must be <= the signed maximum",
    "route descriptor or manifest must not advertise metered pricing",
  ];
  if (architectureFixedPriceSentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: payment architecture must preserve the fixed-price-only boundary until metered/upto usage, nonce, timing, and settlement semantics are implemented");
  }
  const architectureToolSdkParitySentinels = [
    "Tool SDK parity and usage reporting",
    "toolChainId",
    "toolRegistryAddress",
    "toolOnchainId",
    "--tool-ref",
    "8453,<toolRegistryAddress>,116",
    "8453,x402_bazaar,<id>",
    "Servers must not treat the caller's `--tool-ref` as the reporting identity",
    "server-side reporter authority",
    "Pass-only predicateGate access",
    "maxAmountRequired: \"0\"",
    "shared-store replayGuard",
    "awaited payment verification, settlement/reporting",
    "settlement-failed",
    "reporting-failed",
    "predicate-identity",
    "compatibility harness in the website checkout",
  ];
  if (architectureToolSdkParitySentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: Tool SDK parity docs must name composite reporting keys, --tool-ref resolution, awaited settlement/reporting, and a website compatibility harness");
  }
  const architectureAdviceBoundarySentinels = [
    "Decision-support tools must also preserve the advice boundary",
    "It must not sell instructions to buy, sell, hold, enter, exit, front-run, ape, or accumulate",
    "research evidence for caller review, not as trading recommendations or financial advice",
  ];
  if (architectureAdviceBoundarySentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: payment architecture must distinguish paid evidence retrieval from financial advice or trade instructions");
  }
  const architectureSpecMirrorSentinels = [
    "https://eips.ethereum.org/EIPS/eip-8257",
    "https://ercs.ethereum.org/ERCS/erc-8257",
    "Spec references are supporting evidence, not the consumer contract",
  ];
  if (architectureSpecMirrorSentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: ERC-8257 architecture docs must keep spec mirrors subordinate to live manifest/on-chain receipts");
  }
  const architectureStreamingSentinels = [
    "Surface B is final-JSON by default",
    "streaming: \"ndjson\"",
    "every NDJSON chunk must have a declared schema",
    "payment boundary moves to stream completion",
    "awaited after the final chunk",
  ];
  if (architectureStreamingSentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: streaming architecture must declare final-JSON default and require explicit NDJSON schema validation plus completion-time settlement/reporting");
  }
  const architectureRuntimeAdapterSentinels = [
    "Runtime adapter boundary",
    "current production adapter is `axiom/website` on Vercel",
    "Cloudflare Workers",
    "fetch(request, env)",
    "Express adapter",
    "await side effects that matter before the response exits",
    "priced x402 settlement",
    "Tool Pass usage reporting",
  ];
  if (architectureRuntimeAdapterSentinels.some(sentinel => !architecture.includes(sentinel))) {
    violations.push("docs/ARCHITECTURE.md: runtime adapter boundary must document Vercel today, Cloudflare/Express portability, and awaited payment/reporting side effects before response exit");
  }
}

// tool-receipt-check is itself a buyer-facing trust primitive. Keep its strict
// verification ladder visible in the machine-readable output schema so callers
// do not lose canonical URL/text, endpoint, or creator-authority evidence at the
// route boundary when Zod parses handler output.
const receiptRoutePath = path.join(ROOT, "tools/agent/tool-receipt-check/route.mjs");
const receiptLibPath = path.join(ROOT, "tools/agent/tool-receipt-check/lib.mjs");
const receiptFreshnessPath = path.join(ROOT, "tools/agent/tool-receipt-check/freshness.mjs");
if (fs.existsSync(receiptRoutePath) && fs.existsSync(receiptLibPath)) {
  const route = fs.readFileSync(receiptRoutePath, "utf8");
  const lib = fs.readFileSync(receiptLibPath, "utf8");
  const freshness = fs.existsSync(receiptFreshnessPath) ? fs.readFileSync(receiptFreshnessPath, "utf8") : "";
  const receiptSources = `${lib}\n${freshness}`;
  for (const field of ["manifestUrlCanonical", "manifestTextCanonical", "endpointCanonical", "creatorAuthoritative"]) {
    if (!route.includes(`${field}: z.boolean()`)) {
      violations.push(`tools/agent/tool-receipt-check/route.mjs: output schema must preserve evidence.${field}`);
    }
    if (!lib.includes(field)) {
      violations.push(`tools/agent/tool-receipt-check/lib.mjs: checker must emit evidence.${field}`);
    }
  }
  for (const guard of ["redirect: \"manual\"", "MAX_MANIFEST_BYTES", "manifest contains UTF-8 BOM", "manifest is not NFC-normalized", "manifest creatorAddress differs from on-chain ToolRegistry creator", "node:dns/promises", "dnsLookup", "isUnsafeResolvedAddress", "assertSafeManifestHost", "unsafe_resolved_host", "manifestFreshnessProblems", "payment-time manifest re-fetch", "payment-time manifest bytes fingerprint missing", "payment-time manifest hash fingerprint missing", "bodySha256", "createHash"]) {
    if (!receiptSources.includes(guard)) {
      violations.push(`tools/agent/tool-receipt-check/lib.mjs: strict receipt guard missing ${JSON.stringify(guard)}`);
    }
  }
}

// x402-cost-guard is the buyer-side before-signing primitive. Keep response-
// integrity hints machine-readable even when callers pass only accepts[] rows
// copied from an envelope or facilitator response.
const costGuardLibPath = path.join(ROOT, "tools/base/x402-cost-guard/lib.mjs");
if (fs.existsSync(costGuardLibPath)) {
  const lib = fs.readFileSync(costGuardLibPath, "utf8");
  for (const guard of ["findResponseIntegrityInRequirements", "responseIntegrityMetadata", "signatureSchemes", "registrationUrl", "signatureInput", "signature-input", "signature", "contentDigest", "content-digest", "tags", "web-bot-auth", "agent-browser-auth", "proof", "missingProofFields", "hasWebBotAuth", "hasAgentBrowserAuth", "validAfter: req.validAfter", "base64url", "data:[^,]*;base64"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-cost-guard/lib.mjs: response-integrity parser must preserve ${JSON.stringify(guard)}`);
    }
  }
  if (!lib.includes("const recipientDrift = recipients.length > 1") || !lib.includes("const recipientTrustSatisfied = recipientTrust.allRecipientsTrusted || (allowMissingPayTo && recipients.length === 0)") || !lib.includes("!recipientDrift && !receiverAuthorizerDrift && !receiverAuthorizerExplicitlyUnbound && recipientTrustSatisfied && !resourceHostDrift")) {
    violations.push("tools/base/x402-cost-guard/lib.mjs: before-signing guard must downgrade multiple/untrusted payTo, drifting receiverAuthorizer, or unbound receiverAuthorizer values from allow to review");
  }
  for (const guard of ["protocolFromResource", "resourceProtocolOk", "resource binding is not HTTPS", "one or more requirement resource bindings are not HTTPS", "resourceProtocols", "credentialsFromResource", "resourceCredentialsOk", "resource binding contains URL credentials", "resourceCredentialBindings", "userinfo-bearing resources", "unsafeResourceHost", "resourceHostUnsafe", "loopback, private, link-local, multicast, or reserved address"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-cost-guard/lib.mjs: before-signing resource protocol/credential guard missing ${JSON.stringify(guard)}`);
    }
  }
  for (const guard of ["req.chainId", "req.chain_id", "Number.parseInt(s, 16)", "eip155:${s}"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-cost-guard/lib.mjs: payment requirements must normalize chainId/chain_id network hints via ${JSON.stringify(guard)}`);
    }
  }
  for (const guard of ["signerCalled: false", "paymentSubmitted: false", "beforeSigningVerdict", "mayInvokeSigner", "noSignerCalledOnDenyOrReview", "do_not_invoke_signer_until_verdict_changes", "responseIntegrityIncomplete", "response-integrity metadata must be complete before signing", "amountAliasMismatch", "conflicting amount and maxAmountRequired fields", "recipientTrustEvidence", "recipientEvidence", "knownReceiverEvidence", "unknownRecipients", "not in the trusted receiver set", "known receiver evidence", "canonical recipient used by clawbots.org Tool Pass x402 envelopes", "unknown receiver; require caller review"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-cost-guard/lib.mjs: before-signing no-signer evidence missing ${JSON.stringify(guard)}`);
    }
  }
}

// x402-preflight fetches caller-supplied URLs. Lexical localhost/IP checks are
// not enough: a public-looking hostname can resolve into private, loopback, or
// reserved space. Keep the DNS-aware SSRF guard in place before fetch().
const preflightLibPath = path.join(ROOT, "tools/base/x402-preflight/lib.mjs");
if (fs.existsSync(preflightLibPath)) {
  const lib = fs.readFileSync(preflightLibPath, "utf8");
  for (const guard of ["node:dns/promises", "dnsLookup", "isUnsafeResolvedAddress", "unsafe_resolved_host", "url_credentials_not_allowed", "URL credentials are not allowed", "await assertSafeUrl(rawUrl)"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-preflight/lib.mjs: DNS-aware private-host guard missing ${JSON.stringify(guard)}`);
    }
  }
  for (const guard of ["payment-required", "parseJsonOrBase64Json", "findResponseIntegrityMetadata", "responseIntegrity", "signature-input", "content-digest", "web-bot-auth", "agent-browser-auth", "missingProofFields", "validAfter", "notYetValid", "payment requirements are not valid yet", "header-native payment-required challenge", "legacy x-payment-required mirror", "x-402-version header", "x-402-version header is not 2", "resourceObjectFromPayload", "evaluateChallengeResource", "missing top-level x402 v2 resource object", "resource.url does not match probed endpoint", "resource.method does not match probed method", "requiredResource", "hostnameFromResource", "resourceHostMismatches", "resourcePathMismatches", "payment requirement resource hosts differ from the probed endpoint host", "payment requirement resource paths differ from the probed endpoint path", "missingResourceBindings", "payment requirements omit resource binding", "payment requirements omit network", "payment requirements omit payment asset", "payment requirements omit payTo recipient", "unsupported scheme", "only exact x402 requirements are safe before signing", "amountAliasMismatch", "conflicting amount and maxAmountRequired fields", "requirementHashesSha256", "requirementFingerprintAlgorithm", "MAX_BODY_BYTES", "readBodyWithCap", "bodyTruncated", "response body exceeded safe preflight read cap", "MAX_TIMEOUT_MS", "normalizeProbeMethod", "unsupported_method", "invalid_timeout", "evaluateCallerExpectations", "mayInvokeSigner", "do_not_invoke_signer_until_verdict_changes", "expected.maxUsdc", "matchingRequirementIndexes", "explicitExpectationKeys", "caller supplied no explicit signer expectations", "do not invoke signer until maxUsdc plus payTo/resource/network expectations are approved", "requiresRepreflight", "re-preflight before following"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/base/x402-preflight/lib.mjs: x402 v2/response-integrity preflight preservation missing ${JSON.stringify(guard)}`);
    }
  }
  if (/return\s+\/[^/]*x-pass-holder/.test(lib)) {
    violations.push("tools/base/x402-preflight/lib.mjs: deprecated x-pass-holder must not be treated as current Tool Pass auth evidence");
  }
}

// tool-receipt-check is the agent-side receipt verifier. Endpoint probes must
// recognize x402 HTTP v2 payment-required headers, including base64 protocol
// payloads, so header-first servers do not look unpaid or opaque.
const receiptCheckLibPath = path.join(ROOT, "tools/agent/tool-receipt-check/lib.mjs");
if (fs.existsSync(receiptCheckLibPath)) {
  const lib = fs.readFileSync(receiptCheckLibPath, "utf8");
  for (const guard of ["payment-required", "parseJsonOrBase64Json", "pickHeader", "x-402-payment-required", "x-payment-required", "inspectEndpointPaymentHeader", "rawJsonPaymentHeader", "endpoint payment-required challenge header is raw JSON; expected base64 JSON for x402 HTTP v2", "exampleBodyFromManifest", "exampleForProperty", "request: {", "readBodyWithCap", "bodyTruncated", "manifest response body exceeded", "MAX_MANIFEST_BYTES"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/agent/tool-receipt-check/lib.mjs: x402 v2 endpoint-probe header parser missing ${JSON.stringify(guard)}`);
    }
  }
  for (const guard of ["MAX_PRICING_ENTRIES", "MAX_ACCESS_REQUIREMENTS", "MAX_SCHEMA_DEPTH = 16", "MAX_SCHEMA_NODES = 1024", "MAX_REGEX_PATTERN_LENGTH", "manifestParserCeilingProblems", "pricing.length exceeds", "access.requirements.length exceeds", "remote $ref disabled", "unsafe-regex pattern", "SLUG_PATTERN", "manifestUrlReceiptProblems", "manifest URL is not canonical for the requested slug", "creatorBindingProblems", "manifest creatorAddress differs from on-chain ToolRegistry creator"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/agent/tool-receipt-check/lib.mjs: ERC-8257 parser ceiling / binding guard missing ${JSON.stringify(guard)}`);
    }
  }
}

// agent-directory fetches on-chain metadataURI values. Treat them as hostile
// input: a registry entry must not turn the paid directory into an SSRF proxy.
const agentDirectoryLibPath = path.join(ROOT, "tools/agent/agent-directory/lib.mjs");
if (fs.existsSync(agentDirectoryLibPath)) {
  const lib = fs.readFileSync(agentDirectoryLibPath, "utf8");
  for (const guard of ["node:dns/promises", "node:net", "assertSafeManifestUrl", "redirect: \"manual\"", "MAX_MANIFEST_BYTES"]) {
    if (!lib.includes(guard)) {
      violations.push(`tools/agent/agent-directory/lib.mjs: metadataURI SSRF/body-cap guard missing ${JSON.stringify(guard)}`);
    }
  }
}

// Public first-use docs must not teach hosted agents to paste or load raw keys.
// Tool Pass payment/auth examples should route through managed providers, Bankr,
// or SIWE holder proofs. Keep this source-repo guard aligned with the website
// generated-docs regression so raw-key-shaped examples cannot land upstream and
// later get copied into /tools.llms.txt or /skill.md.
const rawKeyDocPhrases = [
  "privateKeyToAccount",
  "--wallet-provider private-key",
  "0xYOUR_PRIVATE_KEY",
  "PRIVATE_KEY=",
  "WALLET_PRIVATE_KEY",
];
for (const relativePath of [
  "README.md",
  "docs/ARCHITECTURE.md",
  "docs/HOW-TO-ADD-A-TOOL.md",
  "docs/DECISION-TREE.md",
]) {
  const filePath = path.join(ROOT, relativePath);
  if (!fs.existsSync(filePath)) continue;
  const text = fs.readFileSync(filePath, "utf8");
  for (const phrase of rawKeyDocPhrases) {
    if (text.includes(phrase)) {
      violations.push(`${relativePath}: raw/private-key-shaped auth example is forbidden: ${JSON.stringify(phrase)}`);
    }
  }
}

const normieIdentityRoute = fs.readFileSync(path.join(TOOLS, "normies", "normie-identity", "route.mjs"), "utf8");
if (!normieIdentityRoute.includes('method: "payment-signature or Tool Pass SIWE"')
  || !normieIdentityRoute.includes('network: "eip155:8453"')
  || !normieIdentityRoute.includes('maxAmountRequired: "2000"')
  || !normieIdentityRoute.includes("Prefer payment-signature")) {
  violations.push("tools/normies/normie-identity/route.mjs: tiered free _upgrade hint must expose payment-signature, eip155:8453, and maxAmountRequired 2000 for first-use premium retry");
}

// Tool-local first-use docs drift guard. Per-tool READMEs and STATUS files are
// often copied into operator notes, so stale preview URLs or pre-registration
// claims there can misroute agents even when the aggregate catalog is correct.
const toolLocalDocForbidden = [
  "axiom-tools-hazel.vercel.app",
  "/api/axiom-whale-alerts",
  "threshold_usd",
  "x-pass-holder",
  "Pending: on-chain toolId registration",
  "toolId currently null",
];
for (const lane of fs.readdirSync(TOOLS)) {
  const lanePath = path.join(TOOLS, lane);
  if (!fs.statSync(lanePath).isDirectory()) continue;
  for (const slug of fs.readdirSync(lanePath)) {
    const slugPath = path.join(lanePath, slug);
    if (!fs.statSync(slugPath).isDirectory()) continue;
    for (const docName of ["README.md", "STATUS.md"]) {
      const filePath = path.join(slugPath, docName);
      if (!fs.existsSync(filePath)) continue;
      const text = fs.readFileSync(filePath, "utf8");
      for (const phrase of toolLocalDocForbidden) {
        if (text.includes(phrase)) {
          violations.push(`${path.relative(ROOT, filePath)}: stale tool-local first-use docs phrase still present: ${JSON.stringify(phrase)}`);
        }
      }
    }
  }
}

const totalTools = seenSlugs.size;
console.log(`✓ scanned ${totalTools} tool${totalTools === 1 ? "" : "s"} across ${declaredLanes.size} lane${declaredLanes.size === 1 ? "" : "s"}`);

// Creator-side deploy metadata guard. ERC-8257/x402 deploy helpers can shell out
// during Vercel setup; package names and example env variable names must stay in
// conservative character sets before any downstream template or helper treats
// them as command arguments. This protects this repo's own deploy metadata and
// gives future tool-template imports a fail-closed check before invitation.
const packageJsonPath = path.join(ROOT, "package.json");
if (fs.existsSync(packageJsonPath)) {
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  } catch (err) {
    violations.push(`package.json: invalid JSON: ${err.message}`);
  }
  if (pkg) {
    const packageName = pkg.name;
    const safePackageName = /^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|[a-z0-9][a-z0-9._-]*)$/;
    if (typeof packageName !== "string" || !safePackageName.test(packageName)) {
      violations.push("package.json: package name must be npm-safe lowercase ASCII before deploy helpers may shell out");
    }
    if (/[`$\\!;&|><(){}[\]*?~\s]/.test(packageName ?? "")) {
      violations.push("package.json: package name contains shell metacharacters or whitespace forbidden for deploy metadata");
    }
  }
}

for (const fileName of fs.readdirSync(ROOT)) {
  if (!/^\.env(?:\.[A-Za-z0-9_-]+)*\.example$/.test(fileName)) continue;
  const envExamplePath = path.join(ROOT, fileName);
  const text = fs.readFileSync(envExamplePath, "utf8");
  for (const [idx, rawLine] of text.split("\n").entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const key = line.split("=", 1)[0]?.trim();
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) {
      violations.push(`${fileName}:${idx + 1}: env example key must be uppercase shell-safe ASCII`);
    }
    if (/[`$\\!;&|><(){}[\]*?~\s-]/.test(key ?? "")) {
      violations.push(`${fileName}:${idx + 1}: env example key contains shell metacharacters, whitespace, or hyphens forbidden for deploy metadata`);
    }
  }
}

if (violations.length === 0) {
  console.log("✓ surface validation passed");
  process.exit(0);
}

console.error(`\n✗ ${violations.length} violation${violations.length === 1 ? "" : "s"}:`);
for (const v of violations) console.error(`  - ${v}`);
process.exit(1);
