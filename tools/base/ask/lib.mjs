/**
 * ask — pure library.
 *
 * Helpers:
 *   detectToolFromQuestion(q) — heuristic routing from NL → tool slug
 *   extractAddress(q)         — pulls 0x… address out of NL text
 *   fetchToolData(slug, addr) — internal fetch against clawbots.org tool surface
 *   askLocalModel(q, data)    — Ollama chat completion against OLLAMA_URL
 *
 * No req/res, no auth. The route wrapper decides whether to call these.
 */

export const TOOL_CATALOG = [
  { name: "wallet-risk-score", desc: "Check wallet risk (0-100 score)", endpoint: "/api/tools/wallet-risk-score?address=" },
  { name: "token-due-diligence", desc: "Token safety analysis", endpoint: "/api/tools/token-due-diligence?address=" },
  { name: "gas-oracle", desc: "Current Base gas prices + timing", endpoint: "/api/tools/gas-oracle" },
  { name: "contract-safety-scanner", desc: "Contract risk flags", endpoint: "/api/tools/contract-safety-scanner?address=" },
  { name: "nft-collection-intel", desc: "NFT collection analytics", endpoint: "/api/tools/nft-collection-intel?slug=" },
  { name: "portfolio-rebalance-advisor", desc: "Portfolio optimization", endpoint: "/api/tools/portfolio-rebalance-advisor?address=" },
  { name: "axiom-burn-stats", desc: "AXIOM burn data", endpoint: "/api/tools/axiom-burn-stats" },
  { name: "bankr-leaderboard", desc: "Top Bankr tokens", endpoint: "/api/tools/bankr-leaderboard" },
];

export function detectToolFromQuestion(q) {
  const lower = q.toLowerCase();
  if (/wallet|address|risk|trust|safe.*0x/i.test(lower)) return "wallet-risk-score";
  if (/token|honeypot|rug|due.?diligence/i.test(lower)) return "token-due-diligence";
  if (/gas|fee|cheap|timing/i.test(lower)) return "gas-oracle";
  if (/contract|proxy|admin|upgrade/i.test(lower)) return "contract-safety-scanner";
  if (/nft|collection|floor|sweep/i.test(lower)) return "nft-collection-intel";
  if (/portfolio|rebalance|holdings/i.test(lower)) return "portfolio-rebalance-advisor";
  if (/burn|axiom|staking/i.test(lower)) return "axiom-burn-stats";
  if (/bankr|leaderboard|top.*token/i.test(lower)) return "bankr-leaderboard";
  return null;
}

export function extractAddress(q) {
  const m = q.match(/0x[a-fA-F0-9]{40}/);
  return m ? m[0] : null;
}

export async function fetchToolData(detectedTool, address) {
  const toolInfo = TOOL_CATALOG.find(t => t.name === detectedTool);
  if (!toolInfo) return null;

  const baseUrl = "https://www.clawbots.org";
  let url = baseUrl + toolInfo.endpoint;
  if (address && toolInfo.endpoint.includes("address=")) url += address;
  else if (address && toolInfo.endpoint.includes("slug=")) url += address;

  try {
    const r = await fetch(url);
    if (r.ok) return await r.json();
  } catch {
    /* tool fetch failed, proceed with NL-only */
  }
  return null;
}

export async function askLocalModel(question, toolData) {
  const systemPrompt = `You are Axiom's tool assistant. You help Tool Pass holders understand blockchain data.
You have access to real-time data from Axiom's tool endpoints. Answer questions concisely using the provided data.
If the data doesn't cover the question, say what you'd need to look up. Be specific with numbers.`;

  const prompt = toolData
    ? `Question: ${question}\n\nTool data:\n${JSON.stringify(toolData, null, 2)}\n\nAnswer concisely:`
    : `Question: ${question}\n\nNo tool data fetched yet. Suggest which tool(s) from this catalog would help:\n${JSON.stringify(TOOL_CATALOG, null, 2)}\n\nAnswer:`;

  try {
    const r = await fetch(`${process.env.OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "qwen3.5:9b",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        stream: false,
        think: false,
        options: { temperature: 0.3, num_predict: 512 },
      }),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return j.message?.content || null;
  } catch {
    return null;
  }
}
