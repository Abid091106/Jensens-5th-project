// GET /api/checkout/status?checkout_id= -> { status, granted_by: "creem" | "server" | null, balance }
// Asks Creem for the checkout. Once it is completed the credits are granted exactly once (see settleCheckout).
import { connection, type NextRequest } from "next/server";
import { errorResponse, settleCheckout } from "@/lib/creem";

export async function GET(request: NextRequest) {
  await connection();
  const checkoutId = request.nextUrl.searchParams.get("checkout_id");
  if (!checkoutId) {
    return Response.json({ error: "missing_checkout_id", message: "Add ?checkout_id= to the request." }, { status: 400 });
  }
  try {
    return Response.json(await settleCheckout(checkoutId));
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
