/**
 * contract-abi-inspector — pure library.
 *
 * Fetches verified contract metadata and ABI shape from Base Blockscout.
 * No API key required. The HTTP wrapper handles paid access and caching.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const ETHERSCAN = "https://api.etherscan.io/v2/api";
const BASE_CHAIN_ID = 8453;
const ADDRESS_RE = /^0x[a-f0-9]{40}$/;

/**
 * Tri-state boolean: false stays false, but a field the provider simply does
 * not report becomes null rather than false. Etherscan cannot distinguish
 * full/partial verification or report Sourcify provenance, and claiming
 * `false` for those would be asserting something we did not check.
 */
function tri(v) {
  return v == null ? null : Boolean(v);
}

function blockscoutContractUrl(address) {
  return `${BLOCKSCOUT}/smart-contracts/${address}`;
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: "application/json",
        "user-agent": "AxiomToolPass/contract-abi-inspector/1.0",
      },
    });

    if (res.status === 404) return null;
    if (!res.ok) {
      const err = new Error(`Blockscout returned HTTP ${res.status}`);
      err.httpStatus = 502;
      err.code = "upstream_bad_status";
      throw err;
    }
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

function methodSignature(entry) {
  const inputs = Array.isArray(entry.inputs) ? entry.inputs : [];
  return `${entry.name || "<anonymous>"}(${inputs.map(i => i.type || "unknown").join(",")})`;
}

function summarizeAbi(abi) {
  const entries = Array.isArray(abi) ? abi : [];
  const functions = entries.filter(e => e?.type === "function");
  const events = entries.filter(e => e?.type === "event");
  const errors = entries.filter(e => e?.type === "error");
  const constructors = entries.filter(e => e?.type === "constructor");
  const fallback = entries.filter(e => e?.type === "fallback" || e?.type === "receive");

  const readFunctions = functions.filter(e => e.stateMutability === "view" || e.stateMutability === "pure");
  const writeFunctions = functions.filter(e => e.stateMutability !== "view" && e.stateMutability !== "pure");
  const payableFunctions = functions.filter(e => e.stateMutability === "payable");

  return {
    entries: entries.length,
    functions: functions.length,
    readFunctions: readFunctions.length,
    writeFunctions: writeFunctions.length,
    payableFunctions: payableFunctions.length,
    events: events.length,
    errors: errors.length,
    constructors: constructors.length,
    fallbackHandlers: fallback.length,
    sampleReadFunctions: readFunctions.slice(0, 12).map(methodSignature),
    sampleWriteFunctions: writeFunctions.slice(0, 12).map(methodSignature),
    sampleEvents: events.slice(0, 12).map(methodSignature),
  };
}

function normalizeImplementation(item) {
  if (!item || typeof item !== "object") return null;
  const address = item.address_hash || item.address?.hash || item.address || item.hash || null;
  if (!address) return null;
  return {
    address: String(address).toLowerCase(),
    name: item.name || item.address?.name || null,
  };
}

function pickRiskFlags(data, abiSummary) {
  const flags = [];
  if (!data.is_verified) flags.push("source_not_verified");
  if (data.is_partially_verified) flags.push("partially_verified");
  if (data.is_changed_bytecode) flags.push("changed_bytecode_after_verification");
  if (data.proxy_type || (Array.isArray(data.implementations) && data.implementations.length > 0)) flags.push("proxy_contract");
  if (abiSummary.writeFunctions > 0) flags.push("has_write_methods");
  if (abiSummary.payableFunctions > 0) flags.push("has_payable_methods");
  if (abiSummary.entries === 0) flags.push("abi_unavailable");
  return flags;
}

/**
 * Fallback source for verified-contract metadata.
 *
 * Base Blockscout sits behind a Cloudflare managed challenge and answers 403
 * to every non-browser client, which took this tool down entirely. Etherscan
 * V2 (chainid=8453) serves the `contract` module on the free tier, so it can
 * cover the ABI and compiler metadata — but NOT Blockscout's verification
 * provenance (Sourcify, verifier-alliance, partial-vs-full, bytecode drift).
 * Those are returned as null, never false, and `provider` records which
 * source answered.
 */
async function fetchEtherscanContract(address) {
  const key = process.env.ETHERSCAN_API_KEY;
  if (!key) return null;
  const url = `${ETHERSCAN}?chainid=${BASE_CHAIN_ID}&module=contract`
    + `&action=getsourcecode&address=${address}&apikey=${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  let body;
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    body = await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }

  const row = Array.isArray(body?.result) ? body.result[0] : null;
  if (!row) return null;

  // Etherscan returns the ABI as a JSON string, or this sentence when the
  // contract is unverified.
  let abi = [];
  let verified = false;
  if (row.ABI && !/not verified/i.test(row.ABI)) {
    try {
      const parsed = JSON.parse(row.ABI);
      if (Array.isArray(parsed)) { abi = parsed; verified = true; }
    } catch { /* leave unverified */ }
  }

  const impl = String(row.Implementation || "").trim().toLowerCase();
  return {
    _provider: "etherscan-v2",
    name: row.ContractName || null,
    compiler_version: row.CompilerVersion || null,
    evm_version: row.EVMVersion || null,
    optimization_enabled: row.OptimizationUsed === "1",
    optimization_runs: row.Runs != null && row.Runs !== "" ? Number(row.Runs) : null,
    license_type: row.LicenseType || null,
    abi,
    is_verified: verified,
    proxy_type: row.Proxy === "1" ? "proxy" : null,
    implementations: ADDRESS_RE.test(impl) ? [{ address: impl }] : [],
    source_code: row.SourceCode || null,
  };
}

export async function inspectContractAbi(address, { includeAbi = false } = {}) {
  const normalized = String(address || "").trim().toLowerCase();
  if (!ADDRESS_RE.test(normalized)) {
    const err = new Error("address must be a 0x-prefixed 40-char Base contract address");
    err.httpStatus = 400;
    err.code = "invalid_address";
    throw err;
  }

  let data = null;
  let blockscoutErr = null;
  try {
    data = await fetchJson(blockscoutContractUrl(normalized));
  } catch (err) {
    blockscoutErr = err;
  }

  // Blockscout is the richer source, so it stays primary; Etherscan covers us
  // while base.blockscout.com is behind its Cloudflare challenge.
  if (!data && blockscoutErr) {
    data = await fetchEtherscanContract(normalized);
    if (!data) {
      if (blockscoutErr.name === "AbortError") {
        const e = new Error("Blockscout contract lookup timed out");
        e.httpStatus = 504;
        e.code = "upstream_timeout";
        throw e;
      }
      throw blockscoutErr;
    }
  }

  if (!data) {
    const err = new Error("contract metadata not found on Base");
    err.httpStatus = 404;
    err.code = "contract_not_found";
    throw err;
  }

  const abi = Array.isArray(data.abi) ? data.abi : [];
  const abiSummary = summarizeAbi(abi);
  const implementations = Array.isArray(data.implementations)
    ? data.implementations.map(normalizeImplementation).filter(Boolean)
    : [];

  const result = {
    address: normalized,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    blockscoutUrl: `https://base.blockscout.com/address/${normalized}?tab=contract`,
    name: data.name || null,
    language: data.language || null,
    compilerVersion: data.compiler_version || null,
    evmVersion: data.evm_version || null,
    optimizationEnabled: data.optimization_enabled ?? null,
    optimizationRuns: data.optimization_runs != null ? Number(data.optimization_runs) : null,
    licenseType: data.license_type || null,
    verifiedAt: data.verified_at || null,
    // null means "this source does not report it", which is not the same
    // claim as false. Etherscan cannot speak to Sourcify provenance,
    // full-vs-partial verification, or post-verification bytecode drift.
    provider: data._provider || "blockscout",
    verification: {
      isVerified: tri(data.is_verified),
      isFullyVerified: tri(data.is_fully_verified),
      isPartiallyVerified: tri(data.is_partially_verified),
      viaSourcify: tri(data.is_verified_via_sourcify),
      viaVerifierAlliance: tri(data.is_verified_via_verifier_alliance),
      viaEthBytecodeDb: tri(data.is_verified_via_eth_bytecode_db),
      certified: tri(data.certified),
      changedBytecode: tri(data.is_changed_bytecode),
    },
    proxy: {
      type: data.proxy_type || null,
      implementations,
      verifiedTwinAddress: data.verified_twin_address_hash || null,
    },
    abi: {
      available: abi.length > 0,
      ...abiSummary,
      raw: includeAbi ? abi : null,
    },
    source: {
      filePath: data.file_path || null,
      hasSourceCode: Boolean(data.source_code),
      additionalSources: Array.isArray(data.additional_sources) ? data.additional_sources.length : 0,
      sourcifyRepoUrl: data.sourcify_repo_url || null,
    },
    riskFlags: pickRiskFlags(data, abiSummary),
    evidence: [
      blockscoutContractUrl(normalized),
      `https://base.blockscout.com/address/${normalized}?tab=contract`,
    ],
  };

  return result;
}
