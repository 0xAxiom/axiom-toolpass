#!/usr/bin/env node
/**
 * Print the current tool inventory by lane.
 * Surfaces scaffold / needs-adapter status so it's visible at a glance.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOOLS = path.join(ROOT, "tools");

let total = 0;
let scaffolds = 0;
let needsAdapter = 0;

for (const lane of fs.readdirSync(TOOLS).sort()) {
  const lanePath = path.join(TOOLS, lane);
  if (!fs.statSync(lanePath).isDirectory()) continue;

  const slugs = fs.readdirSync(lanePath).filter((s) =>
    fs.statSync(path.join(lanePath, s)).isDirectory()
  ).sort();

  console.log(`\n${lane}/  (${slugs.length})`);
  for (const slug of slugs) {
    const slugPath = path.join(lanePath, slug);
    let tag = "";
    if (fs.existsSync(path.join(slugPath, "STATUS.md"))) {
      const s = fs.readFileSync(path.join(slugPath, "STATUS.md"), "utf8");
      if (/scaffold/i.test(s)) { tag = "  [scaffold]"; scaffolds++; }
      else if (/needs.adapter/i.test(s)) { tag = "  [needs-adapter]"; needsAdapter++; }
      else tag = "  [STATUS.md]";
    }
    console.log(`  ${slug}${tag}`);
    total++;
  }
}

console.log(`\n${total} total · ${scaffolds} scaffold · ${needsAdapter} needs-adapter`);
