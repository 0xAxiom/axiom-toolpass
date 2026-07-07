/**
 * contract-abi-inspector — pure library.
 *
 * Fetches verified contract metadata and ABI shape from Base Blockscout.
 * No API key required. The HTTP wrapper handles paid access and caching.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const ADDRESS_RE = /^0x[a-f0-9]{40}$/;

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

export async function inspectContractAbi(address, { includeAbi = false } = {}) {
  const normalized = String(address || "").trim().toLowerCase();
  if (!ADDRESS_RE.test(normalized)) {
    const err = new Error("address must be a 0x-prefixed 40-char Base contract address");
    err.httpStatus = 400;
    err.code = "invalid_address";
    throw err;
  }

  let data;
  try {
    data = await fetchJson(blockscoutContractUrl(normalized));
  } catch (err) {
    if (err.name === "AbortError") {
      const e = new Error("Blockscout contract lookup timed out");
      e.httpStatus = 504;
      e.code = "upstream_timeout";
      throw e;
    }
    throw err;
  }

  if (!data) {
    const err = new Error("contract metadata not found on Base Blockscout");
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
    verification: {
      isVerified: Boolean(data.is_verified),
      isFullyVerified: Boolean(data.is_fully_verified),
      isPartiallyVerified: Boolean(data.is_partially_verified),
      viaSourcify: Boolean(data.is_verified_via_sourcify),
      viaVerifierAlliance: Boolean(data.is_verified_via_verifier_alliance),
      viaEthBytecodeDb: Boolean(data.is_verified_via_eth_bytecode_db),
      certified: Boolean(data.certified),
      changedBytecode: Boolean(data.is_changed_bytecode),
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
