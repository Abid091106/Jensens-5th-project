// Reads the official notice pages with one Keenable fetch and writes public/data/notices.json.
// Run: npx tsx --env-file=.env.local scripts/fetch-notices.ts

import { keyed } from "../lib/keenable";
import { refreshNotices } from "../lib/notices";

async function main(): Promise<void> {
  console.log(`Keenable fetch, ${keyed() ? "with key" : "keyless"}`);
  const { data, warnings, seconds, rowsFromModel, rowsFromText } = await refreshNotices();

  console.log(`fetched_at ${data.fetched_at}, ${seconds.toFixed(1)} s, 1 call`);
  for (const p of data.pages) console.log(`  page ${p.ok ? "ok    " : "FAILED"} ${p.country.padEnd(10)} ${p.url}${p.error ? "  (" + p.error + ")" : ""}`);
  console.log(`rows: ${data.notices.length} (${rowsFromModel} picked by the model, ${rowsFromText} added from the page text)`);
  for (const n of data.notices) {
    const where =
      n.radius_km !== undefined
        ? `circle ${n.lat}, ${n.lon} r ${n.radius_km} km`
        : `bbox ${JSON.stringify(n.bbox)}`;
    console.log(`  ${n.country.padEnd(10)} ${n.id.padEnd(9)} ${n.valid_from} -> ${n.valid_to ?? "no end"}  ${where}`);
    console.log(`      ${n.text.slice(0, 160)}`);
  }
  for (const w of warnings) console.log(`  warning: ${w}`);
  if (data.notices.length === 0) throw new Error("No notice rows were found");
}

main().catch((e) => {
  console.error("fetch-notices failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
