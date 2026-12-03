# AuroraShield: Blueprint v4 (Team Verdict, Final)
### Arctic Express Hackathon 2026: Main Track Keenable × CREEM (+ Verda bonus)

**How to read this doc**
- ✅ **Verified**: checked against a source on 3 Dec 2026 (§13).
- ⚠️ **Check**: not yet confirmed. Confirm at a sponsor workshop or in the docs.
- Placeholder values are written as `<placeholder>` and are never real data.

---

## 1. Team verdict on each change (locked)

| # | Topic | Chosen | What it means in this plan |
|---|---|---|---|
| 1 | Attribution method | **v3** | Two separate layers plus a simple categorical rule. No subtraction formula. |
| 2 | Model label | **v2** | The space-weather layer is called the **"MHD space-weather model"**. |
| 3 | Scintillation metric | **v3** | **Phase-scintillation (σφ) risk proxy**, labelled as a proxy |
| 4 | Solar-wind data | **v3** | **NOAA SWPC JSON directly.** Keenable is used only for interference evidence. |
| 5 | Keenable sweep | **v3, modified** | Background sweep **every 2 minutes**, cached, with a "Live sweep" button and fallback |
| 6 | Pricing | **v3** | **€29 prepaid packs**, metered server-side, flat price |
| 7 | Agent payments | **v3** | Wallet funded by a human. The agent spends credits. Low balance triggers a top-up. |
| 8 | Stack | **v3** | **Next.js (TypeScript)** with CREEM's official SDK |
| 9 | Visuals | **New** | **3D map of Finland** presented as **multi-scale modelling / M&S (Military & Defence Simulations)**, with cinematic multi-level zoom inspired by the reference seat-view app (§7) |
| 10 | Regions and framing | **v2** | **Lapland/Rovaniemi kept as a region**. Interference labelled as **suspected EW jamming**. |

### Build assumptions (locked)
1. Deliverable: a **Next.js component** plus a preview link.
2. Layout: **laptop/projector first**, still works on mobile.
3. Map key: **works with no key**. Any optional map key goes only in the hosting provider's secrets settings, never in code, commits, the frontend or chat.
4. Flight-site zoom targets: **three placeholder sites near Helsinki, Turku and Åland**, easy to swap.
5. Data shape: **the JSON contract in §6**, with every placeholder clearly marked as fake.
6. Zoom style: **smooth, cinematic fly-to transitions**, tilting from top-down to a low angle.
7. Rules: **AI-assisted coding is allowed** (confirmed by the team).

---

## 2. One-sentence pitch
**AuroraShield is a multi-scale 3D GNSS integrity picture of Finland for autonomous operators. It combines Keenable-extracted interference reports with an MHD space-weather model driven by live NOAA data into a sourced "Can I trust GPS here, right now?" answer, paid for with CREEM prepaid credits.**

---

## 3. Hackathon rules that drive the design
- **Top 40 is decided only by the Main Track (Keenable × CREEM).** Both tools must be central.
- **Rubric (100):** Technical 20 · Keenable+CREEM integration 20 · Business logic 20 · Creativity 20 · Demo 20.
- ⚠️ **Check:** "Top 40 people ≈ 10–13 teams, so we need top 2 of a room of 8." This is the council's reading. Confirm with the organisers.
- **Side tracks we are also entering:** Verda and Boat (see §3a). The main track always comes first, because it decides the train.
- **AI-assisted coding:** allowed.

---

## 3a. Side tracks (Verda + Boat)

**Priority order:** main-track loops first (CREEM credits + Keenable → cache), then side-track hosting, then polish. Side tracks never delay the main track.

### Verda: "very technical application"
- **Promo code:** `ARCTIC-EXPRESS-2026` (€500 credits). Prize: €10,000 pool shared by the top 3 builds using Verda.
- **Fit:** natural. The product as it stands is a strong technical build.
- **What runs on Verda:** the backend sweep and model job (Keenable SELECT → MHD model → rule engine → cache), or the whole backend if hosting there doesn't slow us down.
- **Submission:** post a short build summary in Verda's Discord (architecture, what runs on Verda, demo link).

### Boat: Challenge 01 "Anti-SaaS"
- **Brief (from the opening slides):** build something absurdly technical, **the opposite of a B2B SaaS**, with **Boat sandboxes as your compute**. Judged on **technical depth (50%)** and **explanation & live demo (50%)**. Prizes: $10K / $5K / $2.5K in Boat credits, plus a year of the Boat plan. **Does not count toward the top 40.**
- **⚠️ Fit risk:** AuroraShield is a B2B SaaS. Pitching credits, pricing or customers to the Boat panel contradicts the brief.
- **Fix: pitch the engine, not the business.** Same codebase, different story:
  - **Show:** the multi-scale 3D M&S picture, the MHD space-weather maths (Alfvén speed, Newell coupling), the Keenable SELECT + Time Machine evidence pipeline, the rule engine and the timeline replay.
  - **Leave out:** CREEM, pricing and customers.
- **Required:** compute must run in **Boat sandboxes**. Plan: each sweep runs in its own Boat sandbox, one per region (fan-out), with results written back to the cache. Without this we don't qualify for the track.
- **Separate 2-minute "engine" pitch** for Boat (Aarav to draft once the main 90s script is done).

### Hosting decision (avoid three compute platforms at once)
1. Main track working end-to-end on the default host (Vercel).
2. Move the sweep job to **one** of Verda or Boat as the primary compute.
3. Add the other only if it takes **under an hour**. If not, drop that side track rather than risk the main demo.

---

## 4. The product

### Layer A: Observed interference ("Where is GPS failing?")
| Source | What it gives | How we get it | Status |
|---|---|---|---|
| **Keenable Search + SELECT** | NOTAMs, Traficom/Fintraffic/Swedish Transport Agency notices, maritime warnings, news. Each becomes a row: region, time, severity (LOW/MODERATE/SEVERE), source URL. | Fixed SELECT queries in a background job **every 2 min** | ✅ SELECT exists |
| **Keenable Time Machine** | The same reports **as the web looked on 21–23 Nov 2026**, using `query_time` (timeline replay, §8) | Run in advance for several timestamps, cached | ✅ Exists, ⚠️ early access: ask Keenable |
| **GPSJAM** (context layer) | Daily hex map of the share of aircraft reporting low navigation accuracy | Download the daily data file | ✅ Daily, 24 h aggregate. ⚠️ Check format and licence (§11). |

**Why Keenable is load-bearing:** interference reports are scattered across agencies, NOTAM portals and news in several languages. Without Keenable there is no live, sourced Layer A.

### Layer B: The MHD space-weather model ("Could the aurora be degrading GPS?")
- **Inputs (NOAA SWPC JSON, fetched directly):** solar wind speed, density, IMF B_y/B_z/|B| ✅, `ovation_aurora_latest.json` ✅, `planetary_k_index_1m.json` ✅.
- **Analytical MHD relations, computed live and shown on the HUD:**
  - Alfvén speed: v_A = |B| / √(μ₀ ρ), with ρ = n_p · m_p *(uses total field |B|)*
  - Newell coupling: dΦ/dt = v_sw^(4/3) · B_T^(2/3) · sin^(8/3)(θ_c/2), with B_T = √(B_y² + B_z²), θ_c = atan2(B_y, B_z)
- **Output per map cell:** a **phase-scintillation (σφ) risk proxy**: LOW / ELEVATED / HIGH, from OVATION aurora intensity thresholds, with Newell coupling as the driver indicator.
- **Label on screen:** "MHD space-weather model · σφ risk proxy (estimated from aurora strength), not a scintillation measurement."
- **Honest scope line for judges** (in the physics brief): "Our MHD model uses analytical MHD relations driven by live NOAA data. It is not a full numerical MHD solver like NOAA's SWMF."

### The rule (no subtraction)
| Layer A (reported) | Layer B (space weather) | Verdict shown |
|---|---|---|
| MODERATE/SEVERE | LOW | 🔴 **Suspected EW jamming. Not explained by space weather.** Plan a reroute or manual operation. |
| MODERATE/SEVERE | ELEVATED/HIGH | 🟡 **Mixed: space weather may contribute. Cause uncertain.** |
| none | ELEVATED/HIGH | 🟠 **Natural GNSS risk.** RTK may degrade. Consider waiting. |
| none | LOW | 🟢 **No known issues** (with a data-coverage caveat) |

- This is a **categorical rule**. We never compute "% explained".
- **Honest expectation:** most Baltic reports will come out 🔴, because aircraft interference barely reacts to storms.

### Regions covered
- **Gulf of Finland / Helsinki FIR, Åland, Gotland & Stockholm approaches, Eastern Baltic, Lapland (Rovaniemi).**
- **Lapland/Rovaniemi:** shown on the map and the demo route. Its verdict **always comes from live data**, never hard-coded. Aircraft data there is sparse, so the UI shows a **"low data coverage"** badge for Lapland cells.

### EW framing (locked: v2)
- 🔴 cells are labelled **"Suspected EW jamming"**.
- When attribution comes up, use only **sourced public reporting**. For example: "Finnish authorities believe Russia is disturbing GNSS signals in eastern Finland and the Baltic region (Reuters)." Always attribute the claim to its source. The app never states its own attribution.

### Who pays
- **First customer:** Arctic **BVLOS drone and RTK survey operators** running pre-flight and mid-flight go/no-go checks.
- Later: logistics and insurers needing a sourced, timestamped record (premium Time Machine queries, §8).

---

## 5. CREEM: credits and metering

### Pricing (flat, no surge)
| Pack | Price | Credits | CREEM fee (3.9% + $0.40) ✅ | Net |
|---|---|---|---|---|
| Starter top-up | €10 | 1,000 | ≈ €0.79 | ≈ €9.21 |
| **Operator pack** | **€29** | **2,000** | ≈ €1.53 | ≈ €27.47 |
| Historical (Time Machine) query | — | 5 credits each | — | — |

*(Fee is in USD on the pricing page; € figures are approximate.)*

- **1 credit = 1 live API query** against the cached picture.
- **Storms raise usage, not price.**
- CREEM's fee is paid once per pack, never per query.

### Flow
1. A human (the drone operator) buys a pack through **CREEM checkout (test mode)**.
2. A **CREEM webhook** (signature verified ✅ HMAC-SHA256) grants credits.
3. The operator's **agent** calls `GET /api/v1/integrity?region=…`. Each call deducts one credit server-side.
4. **Low balance (< 100 credits):** the response includes `"top_up_required": true`, and the agent alerts the operator with a CREEM top-up link.
5. ⚠️ **Check at the CREEM workshop:** native CREEM credits with **auto-recharge** (events `credits.granted`, `credits.consumed`, `credits.auto_recharged`, `customer_credits.exhausted`, per a third-party guide). If it works in test mode, use it so the agent's balance refills with no human click.

### Unit economics (2-minute cache; ⚠️ replace estimates with real costs on Day 1)
| Item | Value | Status |
|---|---|---|
| One sweep (Keenable searches + SELECT + Claude) | ≈ $0.15 | ⚠️ Council estimate. Measure it. |
| Sweeps per day at 2-min cache | 720 → **≈ $108/day** | Arithmetic from the estimate |
| Query cost to us (from cache) | ≈ $0 | Cache read |
| Break-even | **≈ 4 Operator packs/day**, regardless of how many agents poll | ≈ $108 ÷ ≈ €27.47 (mixed currencies, approximate) |

**Judge line:** sweep cost is fixed per region, and revenue scales with queries. If real costs come in high, we can widen the cache interval at night or in quiet periods.

---

## 6. Architecture

**Stack:** Next.js (App Router, TypeScript) · CREEM `creem` TypeScript SDK + Next.js adapter ✅ · Keenable REST/MCP · NOAA SWPC JSON ✅ · **MapLibre GL + deck.gl** for the 3D map (no custom GLSL) · cache in Redis or in-memory · Claude for text extraction and short summaries · deploy on Vercel (or Verda, if it doesn't add risk).

```
[cron every 2 min] ──► Keenable SELECT ─┐
                     NOAA solar wind,    ├─► MHD model + rule engine ─► cached integrity JSON
                     OVATION + Kp ───────┘                                   │
[pre-run] Time Machine (21–23 Nov timestamps) ──► cached replay frames       │
                                                                             ▼
            agent / 3D dashboard ──► /api/v1/integrity (deduct 1 credit) ──► JSON
            CREEM checkout ──► /api/webhooks/creem (verify) ──► credit wallet
```

### JSON contract (shapes only, all values are placeholders)
```json
{
  "generated_at": "<ISO time>",
  "cache_age_s": "<int>",
  "space_weather": {
    "source": "NOAA SWPC (solar wind, OVATION, Kp)",
    "model": "MHD space-weather model (analytical MHD relations)",
    "solar_wind_kms": "<number>",
    "bz_nt": "<number>",
    "bt_nt": "<number>",
    "alfven_speed_kms": "<number>",
    "newell_coupling": "<number>",
    "kp": "<number>",
    "risk_proxy_label": "σφ risk proxy (not a measurement)"
  },
  "regions": [
    {
      "region": "<e.g. Gulf of Finland | Lapland (Rovaniemi)>",
      "center": { "lat": "<number>", "lon": "<number>" },
      "reported_interference": "NONE | LOW | MODERATE | SEVERE",
      "space_weather_risk": "LOW | ELEVATED | HIGH",
      "verdict": "SUSPECTED_EW_JAMMING | MIXED | NATURAL_RISK | NO_KNOWN_ISSUES",
      "data_coverage": "OK | LOW",
      "sources": [{ "type": "NOTAM | agency | news", "url": "<url>", "retrieved_at": "<ISO>" }]
    }
  ],
  "flight_sites": [
    { "id": "<placeholder-helsinki>", "name": "<PLACEHOLDER site near Helsinki>", "lat": "<number>", "lon": "<number>", "verdict": "<from region rule>" }
  ],
  "replay": { "mode": "LIVE | TIME_MACHINE", "query_time": "<ISO or null>" },
  "billing": { "credits_remaining": "<int>", "top_up_required": "<bool>" }
}
```

---

## 7. The 3D multi-scale map (Change 9)

**Positioning:** multi-scale modelling / M&S (Military & Defence Simulations) picture of Finland's GNSS environment, from national scale down to a single flight site.
**Inspiration:** the reference seat-view app, where you pick a seat and preview the view in 3D before buying. Here, operators **preview GNSS conditions at their flight site in 3D before flying**, then unlock the live feed with CREEM.

### Zoom levels (smooth fly-to, top-down → low angle)
| Level | Scale | Camera | What's shown |
|---|---|---|---|
| **L1 Theatre** | Fennoscandia + Baltic | High, tilted ~45° | Aurora risk (Layer B) as a glowing overlay; interference (Layer A) as **raised hexagon columns** (taller = more severe); MHD HUD (solar wind, B_z, Alfvén speed, Newell coupling, Kp) |
| **L2 Corridor** | Gulf of Finland / Åland / Gotland / Lapland | Swoops in, ~55° tilt | Keenable **source pins** (tap → source card with URL and time); verdict colours per region; "low data coverage" badge where it applies |
| **L3 Flight site** | One launch point | Low, ~70° tilt, slow orbit | Big verdict card (🔴/🟠/🟡/🟢), local σφ risk, nearest reports, **"Unlock live feed with CREEM"** button |

- **Placeholder flight sites:** near Helsinki, Turku and Åland, clearly marked as placeholders.
- **Time Machine slider** (bottom bar): scrub 21 → 23 Nov to watch reports appear in the order the web learned about them (§8).
- **Tech rules:** MapLibre GL + deck.gl layers (`H3HexagonLayer`/`ColumnLayer`, `ScatterplotLayer`, `HeatmapLayer`), `flyTo` transitions; **no custom GLSL**. Works with **no map key**. An optional terrain/style key only goes in hosting secrets.
- **Performance guard:** cap columns per view, simplify at L1, test on the demo laptop. If FPS drops, turn off terrain first.
- **Fallback:** the same layers in a flat 2D view (pitch 0), toggled by a hidden flag.
- **Build only after** the CREEM credit loop and the Keenable → cache loop work end-to-end.

---

## 8. Time Machine uses
1. **Timeline replay (demo core):** pre-run the same SELECT queries at several `query_time` values (e.g. 21 Nov midday, 21 Nov evening, 22 Nov morning, 22 Nov evening, 23 Nov) and show them on the slider.
2. **Early-warning proof:** show the earliest timestamp the system would have flagged 🔴, compared with official confirmation (Swedish notice A1362/26 on 22 Nov). Only claim a lead time if the data shows one.
3. **Backtest:** run the rule on the Nov jamming weekend, a strong geomagnetic storm and a quiet day. Expect 🔴 / 🟠 / 🟢.
4. **Premium audit query:** "What did the web say about GNSS here at time T?" at 5 credits.
- ⚠️ Early access (ask Keenable), coverage depends on what was crawled at the time, and the cost per query needs checking. Pre-run and cache everything; at most one live query on stage.

---

## 9. Team plan (times are the event's local schedule)

| Time | Yaniv | Abid | Sampanna | Aarav |
|---|---|---|---|---|
| 09:30 | Next.js repo, map shell | Data models, cache | GPSJAM + NOAA feeds | Pitch + wireframes |
| 10:30 | CREEM workshop | CREEM credit wallet logic | MHD relations + thresholds | 90s script |
| 11:00 | CREEM workshop (cont.) | Lunch | Unit economics (real numbers) | Demo storyboard |
| 11:30 | Lunch | Keenable workshop (Time Machine access) | Keenable SELECT queries | **Verify Nov 21–23 sources** |
| 12:30 | API routes + checkout | Sweep (2 min) + cache job | Lunch | Lunch |
| 14:00 | 3D map L1 → L2 → L3 on JSON | Keenable fallback + Time Machine pre-run | Wording, limits, physics brief | Polish script |
| 15:00 | End-to-end scan flow | Claude summary | Test data validity | Rehearse with map |
| 16:30 | Freeze UI | Bug fixes | Check sources | Edit video |
| 17:30 | Smoke test + deploy | **Key + secrets audit** | Write description | Upload video by 17:50 |

**Build order rule:** CREEM payment → credits loop and Keenable → cache loop work before 3D polish.
**Minimum demo that always works:** the 3D map at L1/L2 (or the 2D fallback) + cached Layers A and B + a CREEM checkout that funds a wallet and unlocks the JSON endpoint.
**Cut order if behind:** L3 orbit animation → Time Machine slider → live sweep button → Claude summary. **Never cut:** CREEM credit loop, sources on every red zone.

---

## 10. 90-second demo
| Time | Show | Say |
|---|---|---|
| 0:00–0:15 | L1 Theatre view, slider on 22 Nov | "On 21–22 November, GPS interference hit Stockholm, Helsinki and Tallinn. Up to 43% of flights near Arlanda were affected at once. In the Arctic, drones also face natural auroral risk. Today they just see 'GPS lost'." |
| 0:15–0:35 | Scrub the Time Machine slider; columns rise; fly to L2 Gulf of Finland; tap a pin | "Keenable pulls NOTAMs, agency notices and news into one sourced table. With Time Machine we replay exactly what the web knew, hour by hour." |
| 0:35–0:55 | MHD HUD + aurora layer; fly over Lapland (Rovaniemi), showing its live verdict | "Our MHD space-weather model, driven by live NOAA solar wind, gives the natural risk. Where GPS fails and space weather is calm, we flag suspected EW jamming. Where the aurora is the risk, we say so." |
| 0:55–1:15 | Fly to L3 placeholder flight site → "Unlock live feed with CREEM"; terminal shows agent credits dropping → top-up | "Operators preview their flight site, then buy a €29 pack through CREEM. Their agents spend credits per query against our 2-minute cache. Storms raise usage, never the price." |
| 1:15–1:30 | Pull back to L1 | "Multi-scale GNSS picture, sourced Keenable evidence, CREEM-metered access. We tell autonomous agents whether GNSS is trustworthy right now." |

⚠️ The 43% figure is Hexbird modelling reported by Avi-Go. Put the source on the slide. Lapland's verdict is whatever the live data says on the day.

---

## 11. Five hardest judge questions
1. **"Is this a real MHD simulation?"** "It's an MHD space-weather model built on analytical MHD relations (Alfvén speed, Newell coupling) driven by live NOAA data. It's not a full numerical MHD solver; NOAA's SWMF does that."
2. **"Storms don't show in aircraft data. Why combine them?"** "We don't subtract them. Two independent layers and a simple rule. Most Baltic events come out as suspected EW jamming, and we say that openly."
3. **"How do you survive CREEM's $0.40 fee with a 2-minute sweep?"** "One fee per €29 pack, never per query. Sweep cost is fixed (≈ $108/day estimate), so about four packs a day break even, whatever the query volume."
4. **"What about Lapland?"** "It's on the map with a live verdict, but aircraft data is sparse there, so we show a low-coverage badge rather than overclaim."
5. **"How do you know it's EW, and who did it?"** "We label it suspected EW jamming because it's reported interference that space weather doesn't explain. On who's behind it, we only cite public reporting, such as Finnish authorities' statements. The app doesn't make its own attribution."

---

## 12. Rule and data risks
- **Credit everywhere** (README + UI footer): NOAA SWPC, GPSJAM, airplanes.live / ADS-B Exchange, Keenable.
- ⚠️ **GPSJAM licence: check.** ADS-B Exchange requires a licence for commercial use. Cite clearly for the demo.
- ⚠️ **GPSJAM low-traffic threshold: check** the exact rule before quoting it.
- Never display aircraft identifiers.
- CREEM **test mode only**.
- Respect Keenable rate limits. A 2-minute sweep is 720 sweeps a day, so ⚠️ confirm with Keenable that this fits our tier.
- **API keys:** only in hosting secrets settings. Never in code, commits, the frontend or chat. Key audit before submission.

### Before 11:30, verify (owner: Aarav / Sampanna)
- [ ] Time Machine access for our key
- [ ] CREEM credits + auto-recharge in test mode
- [ ] Real Keenable cost per search / SELECT, and rate limits at a 2-min sweep
- [ ] GPSJAM data download format and licence
- [ ] Kp for 21–23 Nov from NOAA, to confirm the replay shows 🔴
- [ ] Top-40 / room rules with the organisers

---

## 13. Sources (checked 3 Dec 2026)
- CREEM pricing, 3.9% + 40¢: creem.io/pricing
- CREEM TypeScript SDK, Next.js adapter and webhooks: docs.creem.io/code/sdks/typescript · docs.creem.io/api-reference/introduction
- CREEM Python SDK is unofficial: pypi.org/project/creem
- CREEM credit webhook events (third-party, ⚠️ confirm): hookdeck.com/webhooks/platforms/guide-to-creem-webhooks-features-and-best-practices
- Keenable Time Machine (`query_time`, early access) and SELECT: keenable.ai · venturepost.co
- NOAA OVATION and Kp JSON: services.swpc.noaa.gov/json/ · swpc.noaa.gov/products/aurora-30-minute-forecast
- GPSJAM method: gpsjam.org/faq
- Finland's view on the source of interference: swissinfo.ch (Reuters, "Three Finnish airports mitigate Russian GPS interference")
- 21–23 Nov 2026 event: avi-go.com (Hexbird, up to 43% at Arlanda) · channel16.dryadglobal.com (Swedish notice A1362/26) · eurointegration.com.ua (Swedish Transport Agency: "exceptional")
- Design inspiration: recent.design/i/ct6rser-football-ticket-seat-view-app
