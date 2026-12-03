// GET /api/sun/live: the current Kp and the NOAA aurora map points inside the box.
// Also `forecast` (Geospace model Kp) and `solar_wind` (measured at L1), in the SunEvidence shapes;
// each is left out when its NOAA feed fails, and that does not make this route fail.
// The NOAA replies are cached in memory for APP.SUN_CACHE_MINUTES (lib/sun.ts).
// Owned by the Data workstream.

import { connection } from "next/server";
import { liveSunBox } from "@/lib/sun";

export async function GET() {
  // Live data: wait for a real request, never prerender.
  await connection();
  try {
    return Response.json(await liveSunBox());
  } catch (e) {
    return Response.json(
      {
        error: "sun_unavailable",
        message: `NOAA space weather data is unavailable: ${e instanceof Error ? e.message : String(e)}`,
      },
      { status: 502 },
    );
  }
}
