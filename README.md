# The-London-Mafia-project
NS27 Project: **AuroraShield**, a multi-scale 3D GNSS integrity picture of Finland for autonomous operators.
Plan: [`blueprint.md`](blueprint.md).

- **Layer A, observed interference:** Keenable search (live) and Keenable Time Machine (replay of 21–23 Nov 2026).
- **Layer B, MHD space-weather model:** NOAA SWPC solar wind, OVATION aurora and Kp, plus analytical MHD relations (Alfvén speed, Newell coupling) and a σφ risk proxy.
- **Rule:** reported interference + calm space weather → suspected EW jamming (no subtraction).
- **Access:** CREEM prepaid credit packs, metered per query server-side. 1 credit per live query, 5 per historical query.

## Run it

```bash
npm install
npm run dev            # http://localhost:3000
```

It works with **no keys at all**: Keenable's keyless public search, NOAA's public feeds, and a no-key basemap. Tick **"Synthetic demo data"** in the left panel for clearly labelled fake data (UI work, or if venue Wi-Fi fails).

## 3D terrain

The map uses real 3D terrain (height exaggerated 2.5× so Fennoscandia's low relief shows), with satellite imagery, sun lighting, and the alert layers draped onto the ground. No keys are needed: tiles come through the app's own `/api/tiles/...` proxy (cached 30 days) from two sources:
- **Elevation:** AWS Terrain Tiles (Terrarium), Registry of Open Data on AWS (Mapzen). Attribution required.
- **Imagery:** Sentinel-2 cloudless **2016** by EOX (CC BY 4.0, commercial use allowed with attribution). The 2018+ layers are non-commercial, so they're not used.

The **3D TERRAIN** chip in the top bar toggles it. If tiles can't load, the app switches to the flat dark map automatically. Terrain is parsed locally, with no runtime script download from a CDN.

## Views

1. **Orbit:** Earth from space (deck.gl GlobeView) with atmosphere glow, aurora and alert markers, rotating towards Fennoscandia. Press **Descend to theatre**.
2. **Theatre:** 3D terrain of Finland and the Baltic, with callout cards, alert columns and pulsing rings.
3. **Corridor:** one region with its Keenable source pins.
4. **Flight site:** 3D city buildings (OpenFreeMap, no key), a **placeholder** 5-waypoint survey route with a moving drone, and a GO / HOLD / REROUTE flight decision from the rule.

The whole map is colour-graded (desaturated, higher contrast).

## Environment variables (set in your hosting provider's secrets settings, never in code)

| Variable | Needed for |
|---|---|
| `KEENABLE_API_KEY` | Keyed search (higher limits) and **Time Machine** (early access must be enabled for your org) |
| `ENABLE_KEENABLE_EXTRACTION` | Optional `1`: Keenable `/v1/fetch` reads top pages with a JSON schema to re-grade severity |
| `CREEM_API_KEY` | Creating checkouts (test key, from the CREEM dashboard) |
| `CREEM_WEBHOOK_SECRET` | Verifying `creem-signature` on webhooks |
| `CREEM_PRODUCT_OPERATOR` | CREEM product id for the €29 / 2,000-credit pack |
| `CREEM_PRODUCT_STARTER` | CREEM product id for the €10 / 1,000-credit top-up |
| `CREEM_MODE` | `live` to use the production API (default: test mode) |
| `APP_URL` | Public URL for checkout success redirects (default: request origin) |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Optional shared wallet store. Without them wallets live in process memory, which is fine on **one server** (e.g. `next start` on a Verda VM) but not on multi-instance serverless hosting. |

**CREEM setup:** create the two products in the CREEM test dashboard, then add a webhook pointing at `https://<your-app>/api/webhooks/creem`.

## API

| Route | What it does |
|---|---|
| `GET /api/state[?as_of=…][&mode=synthetic]` | Free dashboard feed (cached 2 min) |
| `POST /api/sweep` | Force a fresh live sweep (max 1 per 30 s) |
| `POST /api/v1/wallets` | New wallet: `wallet_id` + secret `api_key` (shown once) + 50 Pilot credits |
| `GET /api/v1/wallets/:id` | Public balance |
| `GET /api/v1/integrity[?region=…][&as_of=…]` | **Metered** agent feed. Header `X-API-Key: ash_…`. Returns 402 when out of credits. |
| `POST /api/checkout` | `{ wallet_id, pack: "operator" \| "starter" }` → CREEM `checkout_url` |
| `POST /api/webhooks/creem` | Verifies the signature, grants credits once per event |

## Demo agent

```bash
npm run agent                                   # creates a wallet, polls Gulf of Finland + Åland
AURORA_URL=https://<app> AURORA_API_KEY=ash_… REGIONS=gulf-of-finland npm run agent
```

It prints the verdict and action per region, spends credits, and asks the operator to top up via CREEM when the balance drops below 100.

## Honest limits (say these if asked)
- Interference severity is graded by keywords from report text (plus optional Keenable schema extraction), not measured.
- σφ is a **risk proxy** from OVATION thresholds (<10 LOW, 10–30 ELEVATED, >30 HIGH; Kp ≥ 7 lifts LOW), not a scintillation measurement.
- The MHD model uses analytical MHD relations, not a numerical solver (NOAA's SWMF does that).
- Lapland has low aircraft-data coverage, so no reports there is not proof of no interference.
- Keenable **SELECT** has no keyed REST endpoint (MCP or x402 only), so the backend uses search plus `/v1/fetch` with a schema for structuring.
- The app never names who is behind interference. Cite public reporting only.

Data: NOAA SWPC · Keenable · Terrain Tiles (AWS Open Data / Mapzen) · Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017) · Buildings: OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · Flat map © OpenStreetMap contributors © CARTO
