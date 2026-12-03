// POST /api/webhooks/creem: receives Creem events.
// 501 when CREEM_WEBHOOK_SECRET is not set. 401 when the creem-signature header does not match
// the HMAC-SHA256 of the raw body. Verified events are appended to data/creem-events.json.
import { appendEvent, verifyWebhookSignature, webhookEnabled } from "@/lib/creem";

export async function POST(request: Request) {
  if (!webhookEnabled()) {
    return Response.json({ error: "webhooks_not_configured", message: "CREEM_WEBHOOK_SECRET is not set." }, { status: 501 });
  }
  const raw = await request.text();
  if (!verifyWebhookSignature(raw, request.headers.get("creem-signature"))) {
    return Response.json({ error: "invalid_signature", message: "The creem-signature header does not match the body." }, { status: 401 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid_json", message: "The body is not JSON." }, { status: 400 });
  }
  const event = appendEvent(payload);
  return Response.json({ received: true, id: event.id, type: event.type });
}
