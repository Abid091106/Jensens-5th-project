// POST /api/checkout -> { checkout_id, url }: a new Creem checkout for the answers pack, for the demo fleet.
import { randomUUID } from "node:crypto";
import { createCheckout, errorResponse } from "@/lib/creem";

export async function POST() {
  try {
    const { checkoutId, url } = await createCheckout(`req_${randomUUID()}`);
    return Response.json({ checkout_id: checkoutId, url });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
