/**
 * axiom-influence-impact — pure library.
 *
 * Loads the daily-refreshed attribution snapshot from disk and exposes
 * one function: loadSnapshot(). The handler decides whether to filter
 * by token symbol. No req/res, no auth.
 *
 * Snapshot generation lives in tools/axiom-influence-impact/refresh-snapshot.mjs
 * (cron driver); this module is read-only against the committed JSON.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

const SNAPSHOT_PATH = path.join(
  process.cwd(),
  "tools/axiom-influence-impact/snapshot.json",
);

export function loadSnapshot() {
  const raw = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8"));
  const ageMs = Date.now() - new Date(raw.generatedAt).getTime();
  raw.stalenessHours = Math.round((ageMs / 3_600_000) * 10) / 10;
  return raw;
}
