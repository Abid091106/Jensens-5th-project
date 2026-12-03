// GET /api/v1/receipts/{id}  — one stored receipt. Free.

import { loadReceipt } from "@/lib/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const receipt = await loadReceipt(id);
  if (!receipt) return Response.json({ error: "not_found", message: "No receipt with that id." }, { status: 404 });
  return Response.json(receipt, { headers: { "cache-control": "no-store" } });
}
