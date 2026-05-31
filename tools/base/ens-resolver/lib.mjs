/**
 * ens-resolver — pure library.
 *
 * Resolve a batch of ENS names ↔ Ethereum addresses on mainnet, plus avatars.
 * No HTTP, no req/res, no auth — just `resolveItems(items)`.
 *
 * Per-item TTL cache (60 s, module-scope) is preserved from the previous
 * impl so the route wrapper's per-call cache and this per-item cache compose
 * cleanly: hot items skip viem; cold items hit a single mainnet read.
 */

import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { getEnsAddress, getEnsName, getEnsAvatar } from "viem/actions";

const ETH_RPC    = process.env.ETH_RPC_URL || "https://ethereum.publicnode.com";
const CACHE_TTL  = 60_000;
const NETWORK    = "ethereum-mainnet";

const client = createPublicClient({
  chain: mainnet,
  transport: http(ETH_RPC),
});

const itemCache = new Map();

export function isAddress(s) {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

export function isEnsName(s) {
  return typeof s === "string" && s.includes(".") && s.length > 3;
}

async function resolveOne(item) {
  const cacheKey = String(item).toLowerCase();
  const cached = itemCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  const result = { input: item };

  try {
    if (isAddress(item)) {
      result.address = item.toLowerCase();
      result.name = await getEnsName(client, { address: item }).catch(() => null);
      result.avatar = result.name
        ? await getEnsAvatar(client, { name: result.name }).catch(() => null)
        : null;
    } else if (isEnsName(item)) {
      result.name = item.toLowerCase();
      const addr = await getEnsAddress(client, { name: result.name }).catch(() => null);
      result.address = addr ? addr.toLowerCase() : null;
      result.avatar = await getEnsAvatar(client, { name: result.name }).catch(() => null);
    } else {
      result.error = "Input must be an Ethereum address (0x...) or ENS name (e.g. vitalik.eth)";
      result.name = null;
      result.address = null;
      result.avatar = null;
    }
    result.resolved = !!(result.name && result.address);
  } catch {
    // Don't leak upstream error message — generic surface for the agent.
    result.error = "resolution failed";
    result.resolved = false;
    result.name = result.name ?? null;
    result.address = result.address ?? null;
    result.avatar = result.avatar ?? null;
  }

  itemCache.set(cacheKey, { data: result, ts: Date.now() });
  return result;
}

export async function resolveItems(items) {
  const results = await Promise.all(items.map(resolveOne));
  const resolved = results.filter(r => r.resolved).length;
  const unresolved = results.length - resolved;
  return {
    count: results.length,
    resolved,
    unresolved,
    results,
    network: NETWORK,
    cachedFor: "60s",
  };
}
