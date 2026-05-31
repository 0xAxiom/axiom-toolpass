/**
 * axiom-burn-stats — pure library.
 *
 * Two functions:
 *   getBurnStats() — single canonical RPC read of balanceOf(0xdead). Free-tier.
 *   getRecentBurns() — last 20 burn events from Blockscout. Premium-tier.
 *
 * No req/res, no auth. The route wrapper decides whether to call both.
 */

const TOKEN   = "0xf3Ce5dDAAb6C133F9875a4a46C55cf0b58111B07";
const DEAD    = "0x000000000000000000000000000000000000dEaD";
const SUPPLY  = 100_000_000_000n;
const D       = 10n ** 18n;

const BASE_RPC      = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const BALANCE_OF    = "0x70a08231";

const BLOCKSCOUT     = "https://base.blockscout.com/api";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEAD_TOPIC     = "0x000000000000000000000000000000000000000000000000000000000000dead";
const FROM_BLOCK     = "0x17D7840"; // ~block 25M, first burns

function fmt(rawBigInt) {
  const whole = rawBigInt / D;
  const frac  = rawBigInt % D;
  return `${whole.toLocaleString()}.${frac.toString().padStart(18, "0").slice(0, 2)}`;
}

async function rpcCall(to, data) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "eth_call",
      params: [{ to, data }, "latest"],
    }),
  });
  const j = await r.json();
  return j.result ? BigInt(j.result) : 0n;
}

export async function getBurnStats() {
  const padded = DEAD.slice(2).toLowerCase().padStart(64, "0");
  const deadBalance = await rpcCall(TOKEN, BALANCE_OF + padded);

  const supplyRaw = SUPPLY * D;
  return {
    token: TOKEN,
    deadAddress: DEAD,
    fetchedAt: new Date().toISOString(),
    burnStats: {
      totalBurnedRaw: deadBalance.toString(),
      totalBurned:    fmt(deadBalance),
      percentBurned:  ((Number(deadBalance) / Number(supplyRaw)) * 100).toFixed(4) + "%",
      totalSupply:    SUPPLY.toLocaleString(),
    },
  };
}

export async function getRecentBurns() {
  const params = new URLSearchParams({
    module: "logs", action: "getLogs",
    address: TOKEN, topic0: TRANSFER_TOPIC,
    topic2: DEAD_TOPIC, topic0_2_opr: "and",
    fromBlock: FROM_BLOCK, toBlock: "latest",
  });
  const r = await fetch(`${BLOCKSCOUT}?${params}`);
  const data = await r.json();
  const logs = data.status === "1" ? (data.result ?? []) : [];

  return [...logs].reverse().slice(0, 20).map(log => ({
    txHash:          log.transactionHash,
    blockNumber:     parseInt(log.blockNumber, 16),
    timestamp:       new Date(parseInt(log.timeStamp, 16) * 1000).toISOString(),
    amount:          BigInt(log.data).toString(),
    amountFormatted: fmt(BigInt(log.data)),
  }));
}
