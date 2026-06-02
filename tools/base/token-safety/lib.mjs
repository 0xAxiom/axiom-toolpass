const GOPLUS_BASE = "https://api.gopluslabs.com/api/v1";
const BLOCKSCOUT  = "https://base.blockscout.com/api/v2";

const CHAIN_IDS = { base: "8453", ethereum: "1", arbitrum: "42161", polygon: "137" };

async function fetchJSON(url, label) {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`${label} returned ${r.status}`);
  return r.json();
}

export async function checkTokenSafety({ address, chain = "base" }) {
  const chainId = CHAIN_IDS[chain] || chain;
  const addr = address.toLowerCase();

  const [goplus, blockscout] = await Promise.allSettled([
    fetchJSON(`${GOPLUS_BASE}/token_security/${chainId}?contract_addresses=${addr}`, "GoPlus"),
    fetchJSON(`${BLOCKSCOUT}/tokens/${addr}`, "Blockscout"),
  ]);

  const risks = [];
  const info = {};
  let goplusData = null;

  if (goplus.status === "fulfilled" && goplus.value?.result?.[addr]) {
    const g = goplus.value.result[addr];
    goplusData = g;

    info.name = g.token_name || null;
    info.symbol = g.token_symbol || null;
    info.totalSupply = g.total_supply || null;
    info.holderCount = parseInt(g.holder_count) || null;
    info.creatorAddress = g.creator_address || null;
    info.ownerAddress = g.owner_address || null;

    if (g.is_honeypot === "1") risks.push({ severity: "critical", category: "honeypot", detail: "Token is flagged as a honeypot — sells may fail" });
    if (g.cannot_sell_all === "1") risks.push({ severity: "critical", category: "sell-restriction", detail: "Cannot sell all tokens — partial or full sell lock" });
    if (g.is_blacklisted === "1") risks.push({ severity: "high", category: "blacklist", detail: "Token has blacklist functionality" });
    if (g.is_whitelisted === "1") risks.push({ severity: "medium", category: "whitelist", detail: "Token has whitelist functionality" });
    if (g.is_proxy === "1") risks.push({ severity: "medium", category: "proxy", detail: "Contract is upgradeable (proxy pattern)" });
    if (g.is_mintable === "1") risks.push({ severity: "medium", category: "mintable", detail: "Token supply can be increased by owner" });
    if (g.can_take_back_ownership === "1") risks.push({ severity: "high", category: "ownership-recovery", detail: "Ownership can be reclaimed after renouncing" });
    if (g.owner_change_balance === "1") risks.push({ severity: "critical", category: "balance-manipulation", detail: "Owner can modify token balances" });
    if (g.hidden_owner === "1") risks.push({ severity: "high", category: "hidden-owner", detail: "Contract has hidden owner functionality" });
    if (g.selfdestruct === "1") risks.push({ severity: "critical", category: "selfdestruct", detail: "Contract can be self-destructed" });
    if (g.external_call === "1") risks.push({ severity: "medium", category: "external-call", detail: "Contract makes external calls" });
    if (g.is_anti_whale === "1") risks.push({ severity: "low", category: "anti-whale", detail: "Token has anti-whale (max transaction) limits" });
    if (g.trading_cooldown === "1") risks.push({ severity: "low", category: "cooldown", detail: "Trading cooldown between transactions" });
    if (g.transfer_pausable === "1") risks.push({ severity: "high", category: "pausable", detail: "Transfers can be paused by owner" });

    const buyTax = parseFloat(g.buy_tax);
    const sellTax = parseFloat(g.sell_tax);
    if (buyTax > 0.1) risks.push({ severity: buyTax > 0.3 ? "critical" : "high", category: "buy-tax", detail: `Buy tax: ${(buyTax * 100).toFixed(1)}%` });
    if (sellTax > 0.1) risks.push({ severity: sellTax > 0.3 ? "critical" : "high", category: "sell-tax", detail: `Sell tax: ${(sellTax * 100).toFixed(1)}%` });

    info.buyTax = buyTax || 0;
    info.sellTax = sellTax || 0;
    info.isOpenSource = g.is_open_source === "1";
    info.isProxy = g.is_proxy === "1";
    info.isMintable = g.is_mintable === "1";
    info.isHoneypot = g.is_honeypot === "1";
    info.cannotSellAll = g.cannot_sell_all === "1";
  } else {
    risks.push({ severity: "medium", category: "unscanned", detail: "GoPlus could not analyze this token (may be too new or on an unsupported chain)" });
  }

  if (blockscout.status === "fulfilled") {
    const b = blockscout.value;
    info.name = info.name || b.name || null;
    info.symbol = info.symbol || b.symbol || null;
    info.decimals = b.decimals ? parseInt(b.decimals) : null;
    info.type = b.type || null;
    info.isVerified = b.is_verified_via_admin_panel || b.is_fully_verified || false;
    if (!info.isVerified && !info.isOpenSource) {
      risks.push({ severity: "medium", category: "unverified", detail: "Contract source code is not verified on Blockscout" });
    }
  }

  const criticalCount = risks.filter(r => r.severity === "critical").length;
  const highCount = risks.filter(r => r.severity === "high").length;

  let riskLevel;
  if (criticalCount > 0) riskLevel = "DANGEROUS";
  else if (highCount >= 2) riskLevel = "HIGH_RISK";
  else if (highCount === 1 || risks.length > 3) riskLevel = "MEDIUM_RISK";
  else if (risks.length > 0) riskLevel = "LOW_RISK";
  else riskLevel = "LIKELY_SAFE";

  return {
    address: addr,
    chain,
    chainId,
    riskLevel,
    riskCount: risks.length,
    criticalCount,
    highCount,
    risks,
    tokenInfo: info,
    sources: {
      goplus: goplus.status === "fulfilled",
      blockscout: blockscout.status === "fulfilled",
    },
    fetchedAt: new Date().toISOString(),
  };
}
