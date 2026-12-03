// POST /api/license/activate { drone: string } -> Creem's reply, passed through with its status.
// A refusal (for example the activation limit) is returned as Creem gave it. The key is masked in the reply.
// 409 when no license key is stored yet: a pack must be bought first.
import { activateLicense, errorResponse } from "@/lib/creem";

/** longest instance name sent to Creem */
const MAX_DRONE_NAME = 80;

export async function POST(request: Request) {
  let drone: unknown;
  try {
    drone = ((await request.json()) as { drone?: unknown })?.drone;
  } catch {
    drone = undefined;
  }
  if (typeof drone !== "string" || !drone.trim()) {
    return Response.json({ error: "missing_drone", message: 'Send a JSON body like {"drone":"drone-01"}.' }, { status: 400 });
  }
  try {
    const { status, body } = await activateLicense(drone.trim().slice(0, MAX_DRONE_NAME));
    return Response.json(body, { status });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
