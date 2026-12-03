// GET /api/v1/receipts  — the newest receipts on disk. Free.

import { listReceipts } from "@/lib/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const receipts = await listReceipts(20);
  return Response.json({ receipts }, { headers: { "cache-control": "no-store" } });
}
