// Puts the demo back to its starting state before a run-through:
//   1. the fleet's credit balance goes to 0 (one debit for whatever is left),
//   2. every activated license seat is freed,
//   3. saved receipts are removed (pass --keep-receipts to keep them),
//   4. a new demo run starts, so the 3-credit trial can be granted once more.
// Test mode only. Run: npx tsx --env-file=.env.local scripts/demo-reset.ts

import fs from "node:fs";
import path from "node:path";
import { balance, debit, deactivateAllInstances } from "../lib/creem";
import { nextDemoEpoch } from "../lib/demoEpoch";

const RECEIPTS_DIR = path.join(process.cwd(), "data", "receipts");

async function main() {
  const stamp = Date.now();
  const before = await balance();
  if (before > 0) {
    const r = await debit(before, "demo_reset", `demo_reset_${stamp}`);
    if (!r.ok) throw new Error(`Could not empty the balance: ${r.message}`);
  }
  console.log(`balance: ${before} -> ${await balance()}`);

  console.log(`demo run: ${nextDemoEpoch()}`);

  const freed = await deactivateAllInstances();
  console.log(`license seats freed: ${freed.length ? freed.join(", ") : "none"}`);

  if (!process.argv.includes("--keep-receipts") && fs.existsSync(RECEIPTS_DIR)) {
    const files = fs.readdirSync(RECEIPTS_DIR).filter((f) => f.endsWith(".json"));
    for (const f of files) fs.unlinkSync(path.join(RECEIPTS_DIR, f));
    // the request-id index kept beside the receipts
    const index = path.join(RECEIPTS_DIR, "by-request");
    if (fs.existsSync(index)) for (const f of fs.readdirSync(index)) fs.unlinkSync(path.join(index, f));
    console.log(`receipts removed: ${files.length}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
