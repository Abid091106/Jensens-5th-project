// GET /api/wallet/portal -> { url }: a Creem customer-portal link for the demo fleet (invoices, license keys).
import { connection } from "next/server";
import { errorResponse, portalLink } from "@/lib/creem";

export async function GET() {
  await connection();
  try {
    return Response.json({ url: await portalLink() });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
