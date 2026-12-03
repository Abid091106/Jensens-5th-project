// Forces a fresh sweep ("Run live sweep" button, or a cron job).
// Rate-limited to one forced sweep per 30 s so the button can't run up Keenable costs.
import { NextResponse } from "next/server";
import { getLiveState } from "@/lib/state";

export const dynamic = "force-dynamic";

const g = globalThis as unknown as { __lastForced?: number };

export async function POST() {
  const now = Date.now();
  const force = !g.__lastForced || now - g.__lastForced > 30_000;
  if (force) g.__lastForced = now;
  try {
    const state = await getLiveState(force);
    return NextResponse.json({ forced: force, ...state });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}

export const GET = POST;
