// Public balance for a wallet id (no secrets).
import { NextResponse } from "next/server";
import { LOW_BALANCE, balance, walletExists } from "@/lib/wallet";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  if (!(await walletExists(params.id))) return NextResponse.json({ error: "Unknown wallet" }, { status: 404 });
  const credits = await balance(params.id);
  return NextResponse.json({ wallet_id: params.id, credits, top_up_required: credits < LOW_BALANCE });
}
