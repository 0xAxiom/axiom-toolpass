/**
 * axiom-narrative-pulse — pure library.
 *
 * loadSnapshot()  — read + parse the daily snapshot JSON, derive stalenessHours.
 * filterSnapshot()— narrow narratives[] by slug / phase / position.
 *
 * No req/res, no auth. The route wrapper validates input and decides the rest.
 * Throws an Error tagged with `httpStatus` + `code` so createRoute can render
 * a uniform error envelope (P0-04 / Phase 2a).
 */

import { readFileSync } from "node:fs";
import path from "node:path";

const SNAPSHOT_PATH = path.join(process.cwd(), "tools/axiom-narrative-pulse/snapshot.json");

export function loadSnapshot() {
  let raw;
  try {
    raw = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8"));
  } catch (err) {
    const e = new Error(`snapshot unavailable: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }
  const ageMs = Date.now() - new Date(raw.generatedAt).getTime();
  raw.stalenessHours = Math.round((ageMs / 3_600_000) * 10) / 10;
  return raw;
}

export function filterSnapshot(snap, q) {
  let narratives = snap.narratives ?? [];
  if (q.slug)     narratives = narratives.filter(n => n.slug === q.slug);
  if (q.phase)    narratives = narratives.filter(n => n.phase === q.phase);
  if (q.position) narratives = narratives.filter(n => n.position === q.position);
  return { ...snap, narratives };
}
