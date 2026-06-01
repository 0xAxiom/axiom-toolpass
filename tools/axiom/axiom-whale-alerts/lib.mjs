/**
 * axiom-whale-alerts — pure library.
 *
 * Pulls recent ERC-20 Transfer logs for $AXIOM on Base, filters by USD value
 * (using DexScreener price), and tags each transfer with a cohort label:
 *
 *   staker             — destination is the StakedAxiom (ERC-4626) vault
 *   exchange-deposit   — destination is a known CEX hot wallet
 *   exchange-withdraw  — source is a known CEX hot wallet
 *   dumper             — destination is a DEX pair (swap-in = sell)
 *   LP-remove          — from DEX pair to LP position manager
 *   LP-add             — from LP position manager
 *   new-wallet         — recipient has zero prior tx history
 *
 * Transfers that don't match any tag are dropped.
 * No req/res, no auth — route wrapper handles HTTP concerns.
 */

const TOKEN          = "0xf3Ce5dDAAb6C133F9875a4a46C55cf0b58111B07";
const BASE_RPC       = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const D              = 10n ** 18n;

// ~2s/block on Base → 5000 blocks ≈ 2h 45m
const LOOKBACK_BLOCKS_DEFAULT = 5000;

// StakedAxiom ERC-4626 vault (live on Base)
const STAKED_AXIOM = (
  process.env.STAKED_AXIOM_ADDRESS || "0x91DA9FAb0b371CAAFd211FE68ab956F774d8ddE8"
).toLowerCase();

const POSITION_MANAGERS = new Set([
  "0x03a520b32c04bf3beef7beb72e919cf822ed34f1", // Uniswap V3 NonfungiblePositionManager (Base)
  "0x827922686190790b37229fd06084350e74485b72", // Aerodrome Slipstream NPM
  "0x7c5f5a4bbd8fd63184577525326123b519429bdc", // Uniswap V4 PositionManager (Base)
].map(s => s.toLowerCase()));

// V4 singleton substitutes — DexScreener returns poolId (not a contract address) for V4
const V4_AUGMENTED = new Set([
  "0x498581ff718922c3f8e6a244956af099b2652b2b", // Uniswap V4 PoolManager (Base)
  "0x6ff5693b99212da76ad316178a184ab56d299b43", // Uniswap Universal Router v2 (Base)
].map(s => s.toLowerCase()));

const KNOWN_CEX = new Set(
  (process.env.AXIOM_KNOWN_CEX || "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
);

// ─── rpc ──────────────────────────────────────────────────────────────────────

async function rpc(method, params) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  if (j.result === undefined || j.result === null)
    throw new Error(`${method}: empty result from Base RPC`);
  return j.result;
}

async function rpcBatch(calls) {
  if (calls.length === 0) return [];
  const payload = calls.map((c, i) => ({
    jsonrpc: "2.0", id: i, method: c.method, params: c.params,
  }));
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (!Array.isArray(j))
    throw new Error(`rpc batch: non-array response (${JSON.stringify(j).slice(0, 200)})`);
  const out = new Array(calls.length);
  for (const resp of j) {
    if (resp.error) throw new Error(`${calls[resp.id].method}: ${resp.error.message}`);
    out[resp.id] = resp.result;
  }
  return out;
}

// ─── dexscreener ──────────────────────────────────────────────────────────────

async function fetchPairsAndPrice() {
  const r = await fetch(`https://api.dexscreener.com/tokens/v1/base/${TOKEN}`);
  if (!r.ok) throw new Error(`dexscreener HTTP ${r.status}`);
  const data = await r.json();
  const pairsArr = Array.isArray(data) ? data : (data.pairs || []);

  const pairAddrs = new Set();
  let sawV4 = false;
  for (const p of pairsArr) {
    const addr = (p.pairAddress || "").toLowerCase();
    if (!addr) continue;
    if (addr.length === 42) pairAddrs.add(addr);
    if ((p.labels || []).includes("v4") || addr.length > 42) sawV4 = true;
  }
  if (sawV4) for (const a of V4_AUGMENTED) pairAddrs.add(a);

  let priceUsd = 0;
  let bestLiq = -1;
  for (const p of pairsArr) {
    const liq = Number(p?.liquidity?.usd || 0);
    const px  = Number(p?.priceUsd || 0);
    if (px > 0 && liq > bestLiq) { bestLiq = liq; priceUsd = px; }
  }
  if (priceUsd === 0) {
    for (const p of pairsArr) {
      const px = Number(p?.priceUsd || 0);
      if (px > 0) { priceUsd = px; break; }
    }
  }

  return { pairs: pairAddrs, priceUsd };
}

// ─── log fetch ────────────────────────────────────────────────────────────────

async function fetchTransfers(fromBlock, toBlock) {
  const logs = await rpc("eth_getLogs", [{
    fromBlock: "0x" + fromBlock.toString(16),
    toBlock:   "0x" + toBlock.toString(16),
    address:   TOKEN,
    topics:    [TRANSFER_TOPIC],
  }]);
  return logs.map(l => ({
    blockNumber: parseInt(l.blockNumber, 16),
    txHash:      l.transactionHash,
    logIndex:    parseInt(l.logIndex, 16),
    from:        "0x" + l.topics[1].slice(26),
    to:          "0x" + l.topics[2].slice(26),
    amount:      BigInt(l.data),
  }));
}

// ─── formatting ───────────────────────────────────────────────────────────────

function fmt(rawBigInt) {
  const whole = rawBigInt / D;
  const frac  = rawBigInt % D;
  return `${whole.toLocaleString()}.${frac.toString().padStart(18, "0").slice(0, 2)}`;
}

function tokensFloat(raw) {
  return Number(raw) / 1e18;
}

// ─── classification ───────────────────────────────────────────────────────────

function classifySync(t, ctx) {
  const from = t.from.toLowerCase();
  const to   = t.to.toLowerCase();

  if (ctx.stakedAxiom && to === ctx.stakedAxiom)  return "staker";
  if (ctx.cex.has(to))                             return "exchange-deposit";
  if (ctx.cex.has(from))                           return "exchange-withdraw";
  if (ctx.pairs.has(to))                           return "dumper";
  if (ctx.pairs.has(from)) {
    if (ctx.positionMgrs.has(to))                  return "LP-remove";
    return null; // pool→wallet = buy, not whale-alert grade
  }
  if (ctx.positionMgrs.has(from))                  return "LP-add";

  return "needs-tx-count";
}

// ─── main ─────────────────────────────────────────────────────────────────────

export async function getWhaleEvents({
  thresholdUsd   = 1000,
  lookbackBlocks = LOOKBACK_BLOCKS_DEFAULT,
} = {}) {
  const head = parseInt(await rpc("eth_blockNumber", []), 16);
  const fromBlock = Math.max(0, head - lookbackBlocks);

  const [{ pairs, priceUsd }, transfers] = await Promise.all([
    fetchPairsAndPrice(),
    fetchTransfers(fromBlock, head),
  ]);

  if (priceUsd <= 0)
    throw new Error("no priceUsd from DexScreener — token has no live pair");

  const ctx = {
    pairs,
    cex:          KNOWN_CEX,
    positionMgrs: POSITION_MANAGERS,
    stakedAxiom:  STAKED_AXIOM,
  };

  const meetsThreshold = (raw) => tokensFloat(raw) * priceUsd >= thresholdUsd;
  const candidates = transfers.filter(t => meetsThreshold(t.amount));

  const tagged = candidates
    .map(t => ({ t, cohort: classifySync(t, ctx) }))
    .filter(x => x.cohort !== null);

  const needsTxCount    = tagged.filter(x => x.cohort === "needs-tx-count");
  const uniqueRecipients = [...new Set(needsTxCount.map(x => x.t.to.toLowerCase()))];
  const uniqueBlocks     = [...new Set(tagged.map(x => x.t.blockNumber))];

  const [txCounts, blocks] = await Promise.all([
    rpcBatch(uniqueRecipients.map(a => ({
      method: "eth_getTransactionCount",
      params: [a, "latest"],
    }))),
    rpcBatch(uniqueBlocks.map(n => ({
      method: "eth_getBlockByNumber",
      params: ["0x" + n.toString(16), false],
    }))),
  ]);

  const txCountByAddr = new Map();
  uniqueRecipients.forEach((a, i) => txCountByAddr.set(a, parseInt(txCounts[i], 16)));
  const tsByBlock = new Map();
  uniqueBlocks.forEach((n, i) => tsByBlock.set(n, blocks[i] ? parseInt(blocks[i].timestamp, 16) : 0));

  const events = [];
  for (const { t, cohort: pre } of tagged) {
    let cohort = pre;
    if (cohort === "needs-tx-count") {
      const n = txCountByAddr.get(t.to.toLowerCase());
      if (n === 0) cohort = "new-wallet";
      else continue;
    }
    const ts = tsByBlock.get(t.blockNumber) || 0;
    const tokens = tokensFloat(t.amount);
    events.push({
      cohort,
      txHash:      t.txHash,
      logIndex:    t.logIndex,
      blockNumber: t.blockNumber,
      timestamp:   new Date(ts * 1000).toISOString(),
      from:        t.from,
      to:          t.to,
      amountRaw:   t.amount.toString(),
      amount:      fmt(t.amount),
      tokens,
      valueUsd:    Math.round(tokens * priceUsd * 100) / 100,
    });
  }

  // Dedupe multi-log V4 swaps to lowest logIndex per tx
  const byTx = new Map();
  for (const e of events) {
    const prev = byTx.get(e.txHash);
    if (!prev || e.logIndex < prev.logIndex) byTx.set(e.txHash, e);
  }
  const deduped = [...byTx.values()];
  deduped.sort((a, b) => (b.blockNumber - a.blockNumber) || (b.logIndex - a.logIndex));

  const cohortCounts = deduped.reduce((acc, e) => {
    acc[e.cohort] = (acc[e.cohort] || 0) + 1;
    return acc;
  }, {});

  return {
    token: TOKEN,
    fetchedAt: new Date().toISOString(),
    priceUsd,
    window: { fromBlock, toBlock: head, blocks: head - fromBlock },
    thresholdUsd,
    discoveredPairs:       [...pairs],
    knownCexCount:         KNOWN_CEX.size,
    stakedAxiomConfigured: true,
    cohortCounts,
    events: deduped,
  };
}
