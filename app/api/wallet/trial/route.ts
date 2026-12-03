// POST /api/wallet/trial -> WalletView after granting APP.TRIAL_CREDITS.
// The idempotency key is fixed per fleet and demo run, so Creem applies the grant once however often this is called.
import { APP } from "@/config/app";
import { credit, errorResponse, readState, wallet } from "@/lib/creem";
import { demoEpoch } from "@/lib/demoEpoch";

export async function POST() {
  try {
    const run = demoEpoch();
    const key = run === 0 ? `trial_${APP.FLEET_ID}` : `trial_${APP.FLEET_ID}_run${run}`;
    const grant = await credit(APP.TRIAL_CREDITS, key, key, readState().account_id);
    const view = await wallet();
    return Response.json({ ...view, trial: { credits: APP.TRIAL_CREDITS, already_granted: grant.replay, transaction_id: grant.transactionId } });
  } catch (e) {
    const { status, body } = errorResponse(e);
    return Response.json(body, { status });
  }
}
