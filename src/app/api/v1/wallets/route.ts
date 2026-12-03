// Create a wallet: returns a public wallet_id and a secret api_key (shown once).
// New wallets get 50 free Pilot credits.
import { NextResponse } from "next/server";
import { createWallet } from "@/lib/wallet";

export const dynamic = "force-dynamic";

const g = globalThis as unknown as { __walletRate?: Map<string, number[]> };
const rate: Map<string, number[]> = (g.__walletRate ??= new Map());

export async function POST(req: Request) {
  // Light abuse guard: max 5 wallets per IP per hour (free Pilot credits).
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "local";
  const now = Date.now();
  const hits = (rate.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (hits.length >= 5) return NextResponse.json({ error: "Too many wallets from this address. Try later." }, { status: 429 });
  rate.set(ip, [...hits, now]);

  const body = await req.json().catch(() => ({}));
  const w = await createWallet(typeof body?.label === "string" ? body.label.slice(0, 60) : undefined);
  return NextResponse.json({ ...w, note: "Store api_key now: it is not shown again." }, { status: 201 });
}
