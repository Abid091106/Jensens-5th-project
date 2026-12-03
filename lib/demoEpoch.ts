// The trial is granted once per fleet per demo run. scripts/demo-reset.ts starts a new run
// by raising this number, so the same demo can be shown again from the start. Server only.

import fs from "node:fs";
import path from "node:path";

const FILE = path.join(process.cwd(), "data", "demo-epoch.json");

export function demoEpoch(): number {
  if (!fs.existsSync(FILE)) return 0;
  const n = (JSON.parse(fs.readFileSync(FILE, "utf8")) as { epoch?: unknown }).epoch;
  return typeof n === "number" ? n : 0;
}

export function nextDemoEpoch(): number {
  const n = demoEpoch() + 1;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ epoch: n, started_at: new Date().toISOString() }, null, 2));
  return n;
}

/** When the current demo run started, or null before the first reset. */
export function demoRunStartedAt(): string | null {
  if (!fs.existsSync(FILE)) return null;
  const t = (JSON.parse(fs.readFileSync(FILE, "utf8")) as { started_at?: unknown }).started_at;
  return typeof t === "string" ? t : null;
}
