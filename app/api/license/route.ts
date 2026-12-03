// GET /api/license -> the fleet's license key (masked), its seat limit and the drones activated on it.
// Read from local state written when the paid checkout settled. No call to Creem, so it is fast.
import { connection } from "next/server";
import { APP } from "@/config/app";
import { maskKey, readInstances, readState, stateExists } from "@/lib/creem";

export async function GET() {
  await connection();
  const key = stateExists() ? readState().license_key : undefined;
  if (!key) {
    return Response.json({ found: false, key_masked: null, limit: APP.PACK.license_activation_limit, seats: [] });
  }
  return Response.json({
    found: true,
    key_masked: maskKey(key),
    limit: APP.PACK.license_activation_limit,
    seats: readInstances().map((x) => ({ name: x.name, activated_at: x.activated_at })),
  });
}
