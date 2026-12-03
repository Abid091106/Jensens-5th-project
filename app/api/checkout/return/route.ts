// GET /api/checkout/return: Creem sends the buyer here after payment (success_url).
// The query string is checked against Creem's redirect signature and the result is recorded, but the
// grant never relies on it: the checkout's status is always read from Creem's API with the server key.
import { NextResponse, connection, type NextRequest } from "next/server";
import { CREEM, recordRedirect, settleCheckout, verifyRedirect } from "@/lib/creem";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function GET(request: NextRequest) {
  await connection();
  const home = (paid: "1" | "0") => NextResponse.redirect(new URL(`/paid?ok=${paid}`, request.nextUrl.origin));
  const checkoutId = request.nextUrl.searchParams.get("checkout_id");
  if (!checkoutId) return home("0");
  try {
    recordRedirect(checkoutId, verifyRedirect(request.nextUrl.search));
    const deadline = Date.now() + CREEM.RETURN_WAIT_MS;
    let outcome = await settleCheckout(checkoutId);
    while (outcome.status !== "completed" && outcome.status !== "expired" && Date.now() < deadline) {
      await sleep(CREEM.GRANT_POLL_MS);
      outcome = await settleCheckout(checkoutId);
    }
    return home(outcome.status === "completed" ? "1" : "0");
  } catch {
    return home("0");
  }
}
