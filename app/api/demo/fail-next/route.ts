// POST /api/demo/fail-next
// Demo switch, labelled as such in the UI: the next paid answer fails on purpose,
// so the refund path (Creem reversal) can be shown.

import { armFailNext } from "@/lib/answer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  armFailNext();
  return Response.json({ armed: true });
}
