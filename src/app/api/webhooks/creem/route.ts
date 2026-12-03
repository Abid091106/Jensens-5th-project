// CREEM webhook: verify signature, then grant credits once per event.
// In the CREEM dashboard, point the webhook at: https://<your-app>/api/webhooks/creem
import { NextResponse } from "next/server";
import { packFromEvent, verifySignature } from "@/lib/creem";
import { kvSetNx } from "@/lib/store";
import { PACKS, grant, walletExists } from "@/lib/wallet";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("creem-signature"))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let evt: any;
  try {
    evt = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }

  if (evt?.eventType !== "checkout.completed") return NextResponse.json({ ignored: evt?.eventType ?? "unknown" });

  const obj = evt.object ?? {};
  const walletId: string | undefined = obj?.metadata?.wallet_id;
  const pack = packFromEvent(obj);
  if (!walletId || !pack || !(await walletExists(walletId))) {
    return NextResponse.json({ error: "Missing wallet_id or unknown product", wallet_id: walletId ?? null }, { status: 422 });
  }

  // Idempotency: CREEM may retry; grant once per event id.
  const first = await kvSetNx(`creem:event:${evt.id}`, new Date().toISOString());
  if (!first) return NextResponse.json({ duplicate: true });

  const credits = await grant(walletId, PACKS[pack].credits);
  return NextResponse.json({ ok: true, wallet_id: walletId, pack, credits });
}
