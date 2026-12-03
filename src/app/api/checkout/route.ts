// Create a CREEM checkout for a credit pack. Body: { wallet_id, pack: "starter" | "operator" }
import { NextResponse } from "next/server";
import { appUrl, createCheckout } from "@/lib/creem";
import { PACKS, walletExists, type PackId } from "@/lib/wallet";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const walletId: string | undefined = body?.wallet_id;
  const pack: PackId = body?.pack in PACKS ? body.pack : "operator";
  if (!walletId || !(await walletExists(walletId))) return NextResponse.json({ error: "Unknown wallet_id" }, { status: 400 });
  try {
    const out = await createCheckout({
      pack,
      walletId,
      successUrl: `${appUrl(req)}/?checkout=success&wallet=${encodeURIComponent(walletId)}`,
    });
    return NextResponse.json({ ...out, pack, credits: PACKS[pack].credits, price_eur: PACKS[pack].price_eur });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 503 });
  }
}
