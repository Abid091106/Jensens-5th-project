// POST /api/wallet/race -> { balance_before, results: {i, ok, status, code}[], balance_after }
// Six debits of 3 sent at the same moment against a separate demo account holding exactly 10.
import { errorResponse, runRace } from "@/lib/creem";

export async function POST() {
  try {
    return Response.json(await runRace());
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
