# Interferon

A paid API that a drone's software calls before it relies on GPS.

The question it answers: **"Can I trust my GPS here, right now?"**

The answer is yes or no, a reason, and dated sources. Each answer costs one credit.
Credits are bought and counted with **Creem**. Web evidence and official notices are read with **Keenable**.

Built at the NS27 Arctic Express hackathon, 3 December 2026. Everything runs in Creem test mode: no real money moves.

## What is on the screen

- **Map.** Northern Europe, 1 November 2026 to today. Each hexagon is a map cell about 45 km across. A cell is orange when more than 10% of the aircraft in it reported poor position accuracy that day. The taller the column, the larger that share. Yellow cells are the aurora zone on days when the sun is stormy (Kp 5 or more). A circle or box with an id such as A1362/26 is the area of an official aviation warning, drawn from the moment it takes effect. Zooming in shows satellite ground, and 3D buildings from zoom 13.
- **Timeline.** Scrub or play through the days at half, normal or double speed. The bars are the number of orange cells per day. The lower strip is the Kp index (how active the sun is). During play the map moves in on the first alarm day and back out when it has passed.
- **Run mission.** A scripted drone asks the paid endpoint at four places: one clear, one with new interference, one in a solar storm, one with usual interference. An empty wallet starts on three free trial credits, so the fourth question gets `402 Payment Required` with a Creem checkout link. After the test payment the mission carries on by itself. The strip under the title shows each stop and its result. Pressing Run mission (or M) again moves to the next stop at once.
- **Receiver.** Centimetre (RTK) or Ordinary. It is sent with every question.
- **Answer tab.** The last paid answer: yes or no, one sentence, three checks (aircraft, official warning, sun) and the sources. In Replay the sources come from Keenable's Time Machine, so only what was already published at that moment is shown.
- **Wallet tab.** The fleet's credit balance, the buy button, the fleet key, the receipts and the ledger, read from Creem.
- **Space weather tab.** The solar wind measured now, and figures computed from it.
- **Log tab.** Every line is a real HTTP request to the paid endpoint and its real reply.

## The paid endpoint

```
GET /api/v1/trust?lat=59.9&lon=17.6
Authorization: Bearer demo-fleet-key
Idempotency-Key: req_123        (optional; the same key is never charged twice)
```

Add `&at=2026-11-22T13:00:00Z` to ask about a past moment. The answer then uses only what was knowable at that moment.

Add `&receiver=precise` (centimetre positioning, the default) or `&receiver=standard` (ordinary metre-level GPS). Interference gives "no" for both. Solar activity alone gives "no" only for a precise receiver.

| Status | Meaning |
|---|---|
| 200 | Answer. One credit charged. Header `x-idempotent-replay: true` when the same request was sent before. |
| 402 | Out of credits. The body carries a Creem checkout link. Pay, then send the same request again. |
| 503 | The answer could not be made. The credit was reversed in Creem. |

Other routes: `GET /api/v1/receipts`, `GET /api/v1/receipts/{id}`, `POST /api/v1/receipts/{id}/replay` (5 credits: searches the web again as of the receipt's time and as of now).

## The rule

Four inputs, one verdict. The numbers are in [`config/rule.ts`](config/rule.ts) and the logic in [`lib/rule.ts`](lib/rule.ts).

1. **Aircraft.** Cells within 250 km where more than 10% of aircraft reported poor accuracy, compared with the same area's previous 20 days.
2. **Official notices.** Is a notice about GPS interference in force here, and did it start in the last 7 days?
3. **Sun.** Kp index in the last 24 hours. Kp 5 or more counts as active. For answers about now, the sun also counts as active when NOAA's Geospace model (the University of Michigan's magnetohydrodynamic simulation of the magnetosphere) predicts Kp 5 or more within the hour. A point is in the aurora zone when its geomagnetic latitude is at or above NOAA's rule for the aurora's edge, 66 âˆ’ 2 Ã— Kp degrees.
4. **News and posts.** Shown as evidence. They never change the verdict.

| Verdict | When |
|---|---|
| Interference. Natural cause ruled out. | Aircraft or a new notice show interference, and the sun is quiet. |
| Interference. Cause uncertain. | Interference, and the sun is also active. |
| Natural risk. | No interference, sun active, point in the aurora zone, precise receiver. |
| No known issue. | None of the above. |

The product never says who is responsible.

Answers about now also carry the solar wind measured at the L1 point (speed, proton density, magnetic field) and figures computed from it in [`lib/sun.ts`](lib/sun.ts): AlfvÃ©n speed B / âˆš(Î¼â‚€ n m_p), AlfvÃ©n Mach number, transverse field, clock angle, the Newell coupling function v^(4/3) B_T^(2/3) sin^(8/3)(Î¸/2), and the travel time from L1 to Earth. These are shown as evidence. They do not change the verdict.

## Creem features used

| Feature | Where |
|---|---|
| Credits ledger: one debit per answer, with an idempotency key | [`app/api/v1/trust/route.ts`](app/api/v1/trust/route.ts), [`lib/creem.ts`](lib/creem.ts) |
| Same request twice is charged once (`x-idempotent-replay`) | same |
| Balance cannot go below zero, even with six debits sent at once | `POST /api/wallet/race` |
| Out of credits returns 402 with a checkout link | paid endpoint |
| Checkout with `request_id`; signed return address is verified | `app/api/checkout/*` |
| Product that grants 1,000 credits and a license key on payment | [`scripts/creem-setup.ts`](scripts/creem-setup.ts) |
| License key with a 3-seat activation limit | `POST /api/license/activate` |
| Reversal when an answer fails | paid endpoint |
| Ledger read by reference (the wallet list) | `GET /api/wallet` |
| Customer portal link | `GET /api/wallet/portal` |
| Webhook receiver with signature check | `POST /api/webhooks/creem` (off until a secret and a public address are set) |

## Keenable features used

| Feature | Where |
|---|---|
| Search | [`lib/keenable.ts`](lib/keenable.ts) |
| Search as of a past time (`query_time`): 256 searches, one per query per day, none returned a page collected after its time | [`scripts/build-replay.ts`](scripts/build-replay.ts) |
| Collection time (`acquired_at`) used as the proof of when a page was knowable | `lib/keenable.ts` |
| Fetch with a schema: five official notice pages read in one call, returned as rows | [`lib/notices.ts`](lib/notices.ts) |
| Time Machine: for an answer about a past moment, the notice pages as Keenable had stored them then | `lib/notices.ts` |
| Receipt replay: the same searches as of then and as of now | `POST /api/v1/receipts/{id}/replay` |
| Monitors: one standing search per region, every 10 minutes (needs an API key) | `GET /api/monitors` |

## Run it

```
npm install
npm run build
npm start
```

Then open http://localhost:3000. Use the built version for a demo: the map appears in about a second. `npm run dev` also works, but the first load takes several seconds. The port must be 3000, because the Creem checkout returns to `http://localhost:3000/api/checkout/return`.

`.env.local` (not in the repo) needs:

```
CREEM_TEST_KEY=        a Creem test-mode API key
CREEM_STORE_ID=
KEENABLE_API_KEY=      optional; without it the public endpoints are used and monitors are off
CREEM_WEBHOOK_SECRET=  optional
```

First-time setup and data refresh:

```
npx tsx --env-file=.env.local scripts/creem-setup.ts      creates the demo customer, credits account and product
npx tsx --env-file=.env.local scripts/build-aircraft.ts   downloads the daily aircraft files
npx tsx --env-file=.env.local scripts/fetch-sun.ts        downloads the Kp index
npx tsx --env-file=.env.local scripts/fetch-notices.ts    reads the notice pages with Keenable
npx tsx --env-file=.env.local scripts/build-replay.ts     runs the dated searches with Keenable
npx tsx --env-file=.env.local scripts/build-geo.ts        builds the map outline
npx tsx --env-file=.env.local scripts/demo-reset.ts       balance to 0, license seats freed, receipts removed
```

To pay a test checkout use Creem's test card `4111 1111 1111 1111`, any future expiry, any CVC.

## Data and credits

- Aircraft navigation accuracy: [GPSJAM](https://gpsjam.org), daily files, from ADS-B Exchange data.
- Kp index: GFZ Helmholtz Centre for Geosciences, Potsdam.
- Live aurora map, Geospace Kp forecast and real-time solar wind: NOAA Space Weather Prediction Center.
- Satellite base image: NASA Blue Marble Next Generation (NASA GIBS).
- Closer satellite image: Sentinel-2 cloudless by EOX (contains modified Copernicus Sentinel data 2016).
- Helsinki aerial image: City of Helsinki orthophoto (CC BY 4.0).
- Buildings: Â© OpenStreetMap contributors, served by OpenFreeMap (OpenMapTiles schema).
- Official notices: bulletin pages at ais.fi, read with Keenable.
- News and posts: found with Keenable search.
- Map outline: Natural Earth.

## What is real and what is not

- Real: every request in the Log tab, every Creem debit, reversal, checkout and license activation (test mode), every Keenable search and fetch, all map data.
- A demo switch: "Fail next answer" makes one answer fail on purpose, to show the credit being reversed. It is labelled as a demo switch on screen.
- The drone is a scripted client, not a real aircraft.
- After a test payment, Creem returns the buyer to `/paid`, and the first tab continues by itself.

## Limits

- Aircraft data is daily. A day's file is assumed to be available from 12:00 UTC the next day. The publisher gives no publication time.
- The baseline is the area's own previous 20 days, so a place where interference is constant is reported as "usual state", not as a new alarm.
- Past notices: without a Keenable key the replay only sees notices still listed today. With a key it also reads the stored copy of each page from that time, when one exists within 7 days. A notice is treated as knowable from the moment it took effect.
- Where few aircraft fly (for example Lapland) the aircraft evidence is thin, and the answer says so.
- The solar wind and the Geospace forecast exist only for answers about now. Answers about past dates use the Kp record.
- Geomagnetic latitude uses a centred dipole (IGRF-14 pole). It can differ from corrected geomagnetic latitude by one or two degrees.
- Prices are placeholders.
