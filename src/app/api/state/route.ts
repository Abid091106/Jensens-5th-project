// Free dashboard feed (the "preview" before buying). Agents use /api/v1/integrity.
import { NextResponse } from "next/server";
import { getState } from "@/lib/state";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = new URL(req.url);
  const asOf = u.searchParams.get("as_of");
  const mode = u.searchParams.get("mode") === "synthetic" ? "synthetic" : "live";
  if (asOf && Number.isNaN(Date.parse(asOf))) return NextResponse.json({ error: "as_of must be RFC 3339 with a time zone" }, { status: 400 });
  try {
    const state = await getState({ asOf, mode });
    return NextResponse.json(state);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
