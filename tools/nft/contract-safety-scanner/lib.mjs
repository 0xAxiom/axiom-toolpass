/**
 * contract-safety-scanner — pure library.
 *
 * Smart contract safety analysis on Base. Reads bytecode, Blockscout
 * verification metadata, EIP-1967 proxy slots, then derives a 0-100 score.
 *
 * No req/res, no auth. The route wrapper calls scanContract(address).
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const BASE_RPC   = process.env.BASE_RPC_URL || "https://mainnet.base.org";

// Proxy implementation storage slots (EIP-1967).
const PROXY_SLOTS = {
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc": "EIP-1967 implementation",
  "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50": "EIP-1967 beacon",
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103": "EIP-1967 admin",
};

async function rpcCall(method, params) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  return j.result;
}

async function fetchContractInfo(address) {
  const r = await fetch(`${BLOCKSCOUT}/smart-contracts/${address}`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return null;
  return r.json();
}

async function fetchAddressInfo(address) {
  const r = await fetch(`${BLOCKSCOUT}/addresses/${address}`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return null;
  return r.json();
}

async function checkProxySlots(address) {
  const results = [];
  for (const [slot, label] of Object.entries(PROXY_SLOTS)) {
    const val = await rpcCall("eth_getStorageAt", [address, slot, "latest"]);
    if (val && val !== "0x0000000000000000000000000000000000000000000000000000000000000000") {
      const implAddr = "0x" + val.slice(26);
      results.push({ slot: label, implementation: implAddr });
    }
  }
  return results;
}

function analyzeContract(contractInfo, addressInfo, proxySlots, bytecodeLength) {
  let score = 50;
  const risks = [];
  const positives = [];

  // EOA short-circuit.
  if (bytecodeLength <= 2) {
    return { score: 0, safetyLevel: "not_a_contract", risks: ["address is an EOA, not a contract"], positives: [] };
  }

  // Verification.
  if (contractInfo?.is_verified) {
    score += 20;
    positives.push("source code verified");
    if (contractInfo.compiler_version) positives.push(`compiled with ${contractInfo.compiler_version}`);
  } else {
    score -= 25;
    risks.push("source code NOT verified (cannot audit)");
  }

  // Proxy detection.
  if (proxySlots.length > 0) {
    score -= 10;
    for (const p of proxySlots) {
      risks.push(`proxy detected: ${p.slot} → ${p.implementation}`);
    }
  } else {
    score += 5;
    positives.push("not a proxy (immutable)");
  }

  // ABI analysis.
  if (contractInfo?.abi) {
    const abi = typeof contractInfo.abi === "string" ? JSON.parse(contractInfo.abi) : contractInfo.abi;
    const functions = abi.filter(e => e.type === "function");

    const hasMint = functions.some(f => f.name === "mint" || f.name === "mintTo");
    const hasPause = functions.some(f => f.name === "pause");
    const hasUpgrade = functions.some(f => f.name === "upgradeTo" || f.name === "upgradeToAndCall");
    const hasOwner = functions.some(f => f.name === "owner" || f.name === "admin");
    const hasSelfDestruct = functions.some(f => f.name === "destroy" || f.name === "selfdestruct");

    if (hasMint) { score -= 5; risks.push("has mint function (supply can increase)"); }
    if (hasPause) { score -= 5; risks.push("has pause function (can freeze transfers)"); }
    if (hasUpgrade) { score -= 15; risks.push("has upgrade function (logic can change)"); }
    if (hasSelfDestruct) { score -= 20; risks.push("has self-destruct capability"); }
    if (hasOwner && !hasUpgrade && !hasSelfDestruct) { positives.push("has owner but no upgrade/destruct"); }

    if (hasOwner && contractInfo.abi) {
      risks.push("has ownership — verify if renounced by calling owner()");
    }
  }

  if (addressInfo?.creation_tx_hash) {
    positives.push("creation tx available for audit");
  }

  score = Math.max(0, Math.min(100, score));

  let safetyLevel;
  if (score >= 75) safetyLevel = "likely_safe";
  else if (score >= 50) safetyLevel = "moderate_risk";
  else if (score >= 25) safetyLevel = "high_risk";
  else safetyLevel = "dangerous";

  return { score, safetyLevel, risks, positives };
}

export async function scanContract(address) {
  let contractInfo, addressInfo, bytecode;
  try {
    [contractInfo, addressInfo, bytecode] = await Promise.all([
      fetchContractInfo(address),
      fetchAddressInfo(address),
      rpcCall("eth_getCode", [address, "latest"]),
    ]);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  let proxySlots;
  try {
    proxySlots = await checkProxySlots(address);
  } catch (err) {
    const e = new Error(`proxy-slot read failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  const analysis = analyzeContract(contractInfo, addressInfo, proxySlots, bytecode ? bytecode.length : 0);

  return {
    contract: address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    safetyScore: analysis.score,
    safetyLevel: analysis.safetyLevel,
    risks: analysis.risks,
    positives: analysis.positives,
    details: {
      isVerified: !!contractInfo?.is_verified,
      compilerVersion: contractInfo?.compiler_version || null,
      contractName: contractInfo?.name || null,
      isProxy: proxySlots.length > 0,
      proxySlots,
      bytecodeSize: bytecode ? Math.floor(bytecode.length / 2) : 0,
      label: addressInfo?.name || null,
    },
  };
}
