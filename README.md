# Interferon
### Magnetohydrodynamic & Open-Source Intelligence (OSINT) GNSS Integrity Engine for Contested Nordic & Baltic Airspace

> **Amid escalating Russian electronic warfare and GNSS jamming across Northern and Eastern Europe, can autonomous systems trust their GPS anywhere, anytime?
> **  
> Built at the **NS27 Arctic Express Hackathon** (3 December 2026). Powered by **Keenable** temporal intelligence, **CREEM** autonomous machine-to-machine billing, and **NOAA/University of Michigan Geospace MHD** space-weather telemetry.

---

## 1. The Strategic Problem: Contested Skies Over Northern & Eastern Europe
Across Finland, the Baltic States, and Scandinavia, navigation resilience has become an urgent dual-use defense and infrastructure challenge. Persistent **Russian electronic warfare (EW) jamming and spoofing** originating from Kaliningrad, the Kola Peninsula, and Russia's western border—highlighted by the November 2026 mass GNSS disruptions across Helsinki, Stockholm, Tallinn, and Gotland—regularly degrades satellite navigation across NATO's newest Arctic frontline.

However, in the High North, **Russian EW is not the only adversary blinding GNSS receivers**. Geomagnetic substorms driven by solar-wind magnetospheric coupling expand the auroral oval southward, generating intense ionospheric plasma scintillation that breaks centimetre-level RTK drone navigation and mimics RF interference.

When an autonomous border drone, maritime patrol vessel, or critical logistics UAV loses GPS lock over Northern or Eastern Europe, its flight controller faces a mission-critical split-second decision:
* **Is this natural auroral scintillation** (where downgrading from RTK to standard positioning or waiting out the storm is safe)?
* **Or is this active, non-natural jamming** (requiring immediate switchover to inertial/visual navigation and contested-airspace rerouting)?

Existing interference trackers map *where* aircraft lose signal, but fail to cross-examine real-time solar-wind magnetohydrodynamics or provide a cryptographically auditable, point-in-time verdict for autonomous systems.

**Interferon** is a paid machine-to-machine (M2M) integrity API (`GET /api/v1/trust`) that an autonomous platform's flight computer calls prior to relying on GNSS. It delivers a deterministic `YES / NO` trust verdict, a physics-backed attribution reason separating natural solar activity from unattributed EW interference, and temporally verified official notices—metered per query via **CREEM** and grounded in live and historical web intelligence via **Keenable**.

---

## 2. Magnetohydrodynamic (MHD) & Space-Weather Engine (`lib/sun.ts`)
To prevent false-positive EW alarms during geomagnetic storms—and to protect precision RTK drones from solar-induced ionospheric turbulence—Interferon ingests real-time **L1 Lagrange point solar wind telemetry** (bulk plasma velocity $v_{sw}$, proton number density $n_p$, and Interplanetary Magnetic Field vector $\mathbf{B} = (B_x, B_y, B_z)$) alongside **NOAA's Geospace Model** (the University of Michigan's 3D global magnetohydrodynamic simulation of Earth's magnetosphere):

* **Alfvén Wave Speed ($v_A$):**
  $$v_A = \frac{|\mathbf{B}|}{\sqrt{\mu_0 n_p m_p}}$$
  Quantifies the characteristic propagation speed of magnetohydrodynamic waves through the solar wind plasma.
* **Alfvén Mach Number ($M_A$):**
  $$M_A = \frac{v_{sw}}{v_A}$$
  Measures the super-Alfvénic shock regime of the solar wind impacting Earth's bow shock.
* **Newell Magnetospheric Coupling Function ($\frac{d\Phi_{MP}}{dt}$):**
  $$\frac{d\Phi_{MP}}{dt} = v_{sw}^{4/3} B_T^{2/3} \sin^{8/3}\!\left(\frac{\theta_c}{2}\right)$$
  where $B_T = \sqrt{B_y^2 + B_z^2}$ is the transverse IMF magnitude and $\theta_c = \operatorname{atan2}(B_y, B_z)$ is the IMF clock angle. Models the exact rate of magnetic reconnection opening flux at Earth's magnetopause when $B_z$ flips southward.
* **L1-to-Earth Transit Delay & Auroral Oval Boundary:**
  Computes ballistic plasma transit time from L1 ($\approx 1.5 \times 10^6\text{ km}$) to Earth's magnetopause and determines whether the platform's coordinates lie poleward of the dynamic auroral oval boundary ($\Lambda_{\text{aurora}} \approx 66^\circ - 2 K_p$).

---

## 3. Contested-Airspace Attribution Matrix (`config/rule.ts`, `lib/rule.ts`)
Every API query fuses four intelligence streams—**20-day rolling aircraft navigation anomaly density**, **active official aviation/maritime interference notices (NOTAMs)**, **MHD/Geospace geomagnetic state ($K_p \ge 5$)**, and **receiver grade (`precise` RTK vs. `standard` metre-level)**—into one of four operational verdicts:

| Observed RF Anomaly (Aircraft / NOTAM) | Magnetospheric State (MHD / $K_p$) | Verdict | Tactical / Autonomous Flight Action |
| :--- | :--- | :--- | :--- |
| **Detected** (>10% aircraft degradation or active notice) | **Quiet** ($K_p < 5$) | **Interference. Natural cause ruled out.** | High probability of non-natural RF jamming; abort GNSS reliance and engage inertial/visual fallback. |
| **Detected** | **Stormy** ($K_p \ge 5$) | **Interference. Cause uncertain.** | Contested electromagnetic + storm environment; enforce defensive navigation protocols. |
| **None** | **Stormy** + inside auroral oval (`precise` RTK) | **Natural risk.** | Ionospheric scintillation risk for cm-level RTK; hold mission or downgrade to standard GNSS. |
| **None** | **Quiet** (or outside auroral zone) | **No known issue.** | Airspace clear of known GNSS anomalies; cleared for autonomous flight. |

*(Operational Discipline: While regional security assessments by Finnish and Nordic authorities identify Russian EW operations as the primary driver of persistent Baltic/border GNSS interference, Interferon's automated engine strictly outputs physical attribution and sourced official notices rather than unverified geopolitical claims.)*

---

## 4. Deep Sponsor Integrations (Keenable × CREEM)

### Keenable — OSINT Extraction & Temporal Audit (`lib/keenable.ts`, `lib/notices.ts`)
* **Multi-Source NOTAM & Warning Ingestion:** Reads fragmented Nordic/Baltic aviation and maritime warning portals in a single schema-enforced call, extracting active interference advisories (e.g., `A1362/26`) into structured threat polygons.
* **Point-in-Time Forensics (`query_time` & `acquired_at`):** Powers historical replay across 256 dated searches (1 Nov 2026 – present). Every historical query filters out documents collected after `&at=`, proving *what intelligence was knowable at that exact timestamp*.
* **Post-Mission Audit Replay (`POST /api/v1/receipts/{id}/replay`):** Re-executes a past mission's query both *as of flight time* and *as of today* (5 credits) for defense compliance, incident investigation, or insurance verification.
* **Standing Threat Monitors (`GET /api/monitors`):** Automated regional intelligence sweeps every 10 minutes.

### CREEM — Autonomous HTTP 402 Machine-to-Machine Billing (`lib/creem.ts`, `app/api/v1/trust/route.ts`)
* **Self-Funding Drone Mission Loop (`402 Payment Required`):** In **Run Mission**, an autonomous UAV starts with 3 trial credits across contested and clear waypoints. On its 4th query, the API returns HTTP `402` with a **CREEM** checkout link, executes payment in test mode, and autonomously resumes flight operations.
* **Mission-Critical Ledger Integrity:** Enforces `Idempotency-Key` headers (`x-idempotent-replay: true`), atomic concurrency protection (`POST /api/wallet/race` preventing negative balances under burst requests), automatic credit reversals on `503` upstream failures, 3-seat fleet license activation, and HMAC-verified webhooks.

---

## 5. Multi-Scale Defence & Simulation Theatre UI
* **3D Northern European Threat Map:** 45 km hexagonal columns encoding daily aircraft GNSS degradation, dynamic auroral oval overlays ($K_p \ge 5$), active NOTAM exclusion zones, and zoom-to-building (zoom 13+) satellite/orthophoto terrain inspection.
* **November–December 2026 Conflict & Storm Replay:** Scrub through the November 2026 Baltic jamming wave and solar storms with automated camera focus on anomaly onset.
* **Live Telemetry & Audit Console:** Real-time **Space Weather HUD** (L1 solar wind, $v_A$, $M_A$, Newell coupling, L1 transit delay), **Verdict Inspector**, **CREEM Fleet Wallet**, and **HTTP Request/Response Audit Log**.

---

## 6. Quickstart & Local Setup
*(Runs in CREEM test mode; no real funds move. Must run on port `3000` for CREEM checkout return redirects.)*

```bash
npm install
npm run build
npm start
# Open http://localhost:3000
```

Configure `.env.local`:
```env
CREEM_TEST_KEY=        # Creem test-mode API key
CREEM_STORE_ID=        # Creem store ID
KEENABLE_API_KEY=      # Optional (enables standing monitors; falls back to public endpoints)
CREEM_WEBHOOK_SECRET=  # Optional
```

Initialize demo fleet wallet, datasets, and historical replay cache:
```bash
npx tsx --env-file=.env.local scripts/creem-setup.ts      # Creates demo customer, credits & product
npx tsx --env-file=.env.local scripts/build-aircraft.ts   # Builds daily GPSJAM hex aggregates
npx tsx --env-file=.env.local scripts/fetch-sun.ts        # Fetches GFZ Kp & NOAA space weather
npx tsx --env-file=.env.local scripts/fetch-notices.ts    # Extracts official notices via Keenable
npx tsx --env-file=.env.local scripts/build-replay.ts     # Builds 256 dated Keenable replay frames
npx tsx --env-file=.env.local scripts/build-geo.ts        # Generates map geometries
npx tsx --env-file=.env.local scripts/demo-reset.ts       # Resets wallet to 0 & clears receipts
```
*Test checkout card: `4111 1111 1111 1111` (any future expiry, any CVC).*

---

## 7. Data Sources & Attribution
* **Aircraft Navigation Accuracy:** GPSJAM (derived from ADS-B Exchange telemetry).
* **Solar Wind, OVATION Aurora & Geospace MHD Model:** NOAA Space Weather Prediction Center (SWPC) / University of Michigan.
* **Geomagnetic $K_p$ Index:** GFZ Helmholtz Centre for Geosciences, Potsdam.
* **Satellite & Aerial Imagery:** NASA Blue Marble (GIBS), Sentinel-2 Cloudless (EOX), City of Helsinki Orthophoto.

