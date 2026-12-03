// GET /api/wallet -> WalletView: the fleet's balance and its newest ledger entries, read from Creem.
import { connection } from "next/server";
import { errorResponse, wallet } from "@/lib/creem";

export async function GET() {
  await connection();
  try {
    return Response.json(await wallet());
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
