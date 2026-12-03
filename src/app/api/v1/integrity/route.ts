// Metered integrity API for agents (blueprint §5).
// Auth: X-API-Key: ash_... (or Authorization: Bearer ash_...)
// 1 credit per live query, 5 per historical (?as_of=) query.
// Out of credits -> HTTP 402 with how to top up.
import { NextResponse } from "next/server";
import { getState } from "@/lib/state";
import { COST_HISTORICAL, COST_LIVE, LOW_BALANCE, apiKeyFrom, charge, walletForKey } from "@/lib/wallet";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const walletId = await walletForKey(apiKeyFrom(req));
  if (!walletId) return NextResponse.json({ error: "Missing or unknown API key. Create a wallet: POST /api/v1/wallets" }, { status: 401 });

  const u = new URL(req.url);
  const asOf = u.searchParams.get("as_of");
  const region = u.searchParams.get("region");
  if (asOf && Number.isNaN(Date.parse(asOf))) return NextResponse.json({ error: "as_of must be RFC 3339 with a time zone" }, { status: 400 });

  const cost = asOf ? COST_HISTORICAL : COST_LIVE;
  const paid = await charge(walletId, cost);
  if (!paid.ok) {
    return NextResponse.json(
      {
        error: "Payment required: not enough credits",
        credits_remaining: paid.remaining,
        cost,
        top_up: { method: "POST", endpoint: "/api/checkout", body: { wallet_id: walletId, pack: "operator" } },
      },
      { status: 402 },
    );
  }

  try {
    const state = await getState({ asOf, mode: u.searchParams.get("mode") === "synthetic" ? "synthetic" : "live" });
    const regions = region ? state.regions.filter((r) => r.id === region) : state.regions;
    const { aurora_grid: _grid, ...rest } = state; // the agent feed omits the raw aurora grid
    return NextResponse.json({
      ...rest,
      regions,
      billing: { cost, credits_remaining: paid.remaining, top_up_required: paid.remaining < LOW_BALANCE },
    });
  } catch (e) {
    await charge(walletId, -cost); // refund on failure
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
