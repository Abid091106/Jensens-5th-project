// GET /api/creem/events -> { enabled, events }: verified webhook events, newest first.
import { connection } from "next/server";
import { readEvents, webhookEnabled } from "@/lib/creem";

export async function GET() {
  await connection();
  return Response.json({ enabled: webhookEnabled(), events: readEvents().reverse() });
}
