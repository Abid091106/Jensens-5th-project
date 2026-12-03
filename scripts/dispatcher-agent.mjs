#!/usr/bin/env node
// Drone fleet dispatcher agent (demo buyer, blueprint §5).
// Polls the metered integrity API for its flight regions, spends credits,
// and when the balance is low asks the operator to top up via CREEM.
//
// Usage:
//   AURORA_URL=http://localhost:3000 AURORA_API_KEY=ash_... npm run agent
//   (no AURORA_API_KEY: the agent creates a wallet and gets 50 Pilot credits)
// Options (env): REGIONS=gulf-of-finland,aland  INTERVAL_S=10  MAX_POLLS=0 (0 = forever)

const BASE = process.env.AURORA_URL ?? "http://localhost:3000";
const REGIONS = (process.env.REGIONS ?? "gulf-of-finland,aland").split(",");
const INTERVAL = Number(process.env.INTERVAL_S ?? 10) * 1000;
const MAX = Number(process.env.MAX_POLLS ?? 0);

const c = { red: "\x1b[31m", yel: "\x1b[33m", grn: "\x1b[32m", org: "\x1b[38;5;208m", dim: "\x1b[2m", off: "\x1b[0m" };
const COLOR = { SUSPECTED_EW_JAMMING: c.red, MIXED: c.yel, NATURAL_RISK: c.org, NO_KNOWN_ISSUES: c.grn };
const ACTION = {
  SUSPECTED_EW_JAMMING: "REROUTE / manual operation",
  MIXED: "Treat GNSS as unreliable",
  NATURAL_RISK: "Hold RTK survey, wait out aurora",
  NO_KNOWN_ISSUES: "GO",
};
const log = (...a) => console.log(`${c.dim}[${new Date().toISOString().slice(11, 19)}]${c.off}`, ...a);

async function getKey() {
  if (process.env.AURORA_API_KEY) return { apiKey: process.env.AURORA_API_KEY, walletId: process.env.AURORA_WALLET_ID };
  const r = await fetch(`${BASE}/api/v1/wallets`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "dispatcher-agent" }) });
  const w = await r.json();
  if (!r.ok) throw new Error(w.error ?? `wallet create failed (${r.status})`);
  log(`Created wallet ${w.wallet_id} with ${w.credits} Pilot credits`);
  return { apiKey: w.api_key, walletId: w.wallet_id };
}

async function requestTopUp(walletId) {
  if (!walletId) return log(`${c.yel}Low balance: ask the operator to top up in the dashboard.${c.off}`);
  const r = await fetch(`${BASE}/api/checkout`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ wallet_id: walletId, pack: "operator" }) });
  const d = await r.json();
  if (r.ok) log(`${c.yel}Low balance: operator, approve a €29 Operator pack (2,000 credits) via CREEM:${c.off}\n    ${d.checkout_url}`);
  else log(`${c.yel}Low balance, but checkout unavailable: ${d.error}${c.off}`);
}

async function main() {
  const { apiKey, walletId } = await getKey();
  let polls = 0;
  let toppedUpAsked = false;
  for (;;) {
    for (const region of REGIONS) {
      const r = await fetch(`${BASE}/api/v1/integrity?region=${region}`, { headers: { "X-API-Key": apiKey } });
      const d = await r.json().catch(() => ({}));
      if (r.status === 402) {
        log(`${c.red}402 Payment Required: ${d.credits_remaining} credits left.${c.off}`);
        await requestTopUp(walletId);
        log("Waiting for credits..."); await new Promise((res) => setTimeout(res, 15000));
        continue;
      }
      if (!r.ok) { log(`${c.red}Error ${r.status}: ${d.error}${c.off}`); continue; }
      const reg = d.regions?.[0];
      if (reg) {
        const col = COLOR[reg.verdict] ?? "";
        log(`${col}${reg.region}: ${reg.verdict}${c.off}  reported=${reg.reported_interference} spaceWx=${reg.space_weather_risk}  -> ${ACTION[reg.verdict]}  ${c.dim}(${reg.sources.length} sources, cache ${d.cache_age_s}s, mode ${d.data_mode})${c.off}`);
      }
      log(`${c.dim}credits: ${d.billing.credits_remaining}${c.off}`);
      if (d.billing.top_up_required && !toppedUpAsked) { toppedUpAsked = true; await requestTopUp(walletId); }
      if (!d.billing.top_up_required) toppedUpAsked = false;
    }
    polls++;
    if (MAX && polls >= MAX) break;
    await new Promise((res) => setTimeout(res, INTERVAL));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
