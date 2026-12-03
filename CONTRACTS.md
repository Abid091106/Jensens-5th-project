# Contracts between workstreams

Six sessions build this app at the same time. Each owns its files and touches no others.
Shared shapes are in `lib/types.ts`. Settings are in `config/`. The client store is `lib/store.ts`.
Only the main session edits those. If you need a change there, say so in your final report.

The full spec is `..\11 MVP plan and build prompt.md`, Part B. Read B1 (hard rules) and your own section.

## Rules for every session

- Touch only the files listed as yours.
- Do not edit `package.json` and do not install packages. Installed already: next 16.5, react 19, @deck.gl/{core,layers,geo-layers,aggregation-layers,extensions} 9.4, @luma.gl/*, h3-js 4, zustand 5, ulid, @turf/bbox-clip, @turf/simplify, tsx.
- Do not start `next dev` or any server. The main session runs the only dev server, on port 3000.
- Run scripts from the project folder with `npx tsx --env-file=.env.local scripts/<name>.ts`.
- Never print, log or commit a secret. Keys are read from `process.env` only, on the server only.
- Next.js 16 has breaking changes. Before writing a route handler or a client component, read the matching guide in `node_modules/next/dist/docs/`.
- Typecheck with `npx tsc --noEmit`. Fix errors in your files. Ignore errors in files you do not own; others are mid-write.
- No placeholder data, no mocked calls, no country named as responsible, no slogans. See B1.
- Final report, brief: what works with the numbers you saw, what failed, what the main session must know.

## Data files (all in `public/data/`, read by client and server)

| File | Type | Written by |
|---|---|---|
| `aircraft.json` | `AircraftData` | Data |
| `sun.json` | `SunData` | Data |
| `notices.json` | `NoticesData` | Keenable |
| `sources.json` | `SourcesData` | Keenable |
| `../geo/land.json` (`public/geo/`) | GeoJSON | Map |

Server code reads them with `fs` from `path.join(process.cwd(), "public", "data", ...)` and caches in memory.
Server-only runtime files (receipts, Creem ids, monitor ids, raw downloads) go under `data/` at the project root.

## Server library functions the paid endpoint calls

The main session writes `app/api/v1/trust/route.ts` against exactly these signatures.

```ts
// lib/aircraft-core.ts  (Data)  pure, no fs, safe to import in the browser
export function isObserved(good: number, bad: number): boolean;            // good+bad >= RULE.MIN_AIRCRAFT
export function isHot(good: number, bad: number): boolean;                 // observed and bad/(good+bad) > RULE.HOT_SHARE
export function areaStatsFrom(a: AircraftData, lat: number, lon: number, dayIndex: number): AircraftEvidence;
export function boxBaseline(a: AircraftData, dayIndex: number): { mean: number; sd: number }; // whole box, previous BASELINE_DAYS

// lib/aircraft.ts  (Data)  server only
export function loadAircraft(): AircraftData;
/** index of the newest day whose file was published at or before `at`; null if none */
export function latestKnowableDay(at: Date): number | null;
export function areaStats(lat: number, lon: number, at: Date): AircraftEvidence;

// lib/sun.ts  (Data)  server only
/** live=true reads NOAA now (cached); live=false reads the Kp history at `at` */
export function sunAt(at: Date, lat: number, lon: number, live: boolean): Promise<SunEvidence>;

// lib/notices.ts  (Keenable)  server only
/** live=true refreshes the notice cache through Keenable if it is stale */
export function noticesAt(lat: number, lon: number, at: Date, live: boolean): Promise<NoticeEvidence>;

// lib/keenable.ts  (Keenable)  server only
export function search(query: string, opts?: { queryTime?: string; maxResults?: number }): Promise<Source[]>; // raw results mapped to Source
/** live=true searches now (cached per region); live=false filters public/data/sources.json to acquired_at <= at */
export function sourcesFor(lat: number, lon: number, at: Date, live: boolean): Promise<Source[]>;
/** receipt replay: the same searches with query_time = at, and again with no query_time */
export function replaySources(lat: number, lon: number, at: Date): Promise<{ then: Source[]; now: Source[] }>;

// lib/creem.ts  (Creem)  server only. All act on the demo fleet's credits account unless accountId is given.
export function balance(accountId?: string): Promise<number>;
export function debit(amount: number, reference: string, idempotencyKey: string, accountId?: string): Promise<DebitResult>;
export function credit(amount: number, reference: string, idempotencyKey: string, accountId?: string): Promise<{ transactionId: string; replay: boolean }>;
export function reverse(transactionId: string, accountId?: string): Promise<{ reversalId: string }>;
export function wallet(limit?: number): Promise<WalletView>;
export function createCheckout(requestId: string): Promise<{ checkoutId: string; url: string }>;
```

`debit` never throws on a refusal: it returns `{ ok: false, code, status, message }`. It throws only on network failure.

## HTTP routes

| Route | Owner | Returns |
|---|---|---|
| `GET /api/v1/trust?lat&lon&at` | Main | `TrustAnswer`, or 402 `PaymentRequired`, or 503 `AnswerFailed` |
| `GET /api/v1/receipts/[id]` | Main | `TrustAnswer` |
| `POST /api/v1/receipts/[id]/replay` | Main | `ReceiptReplay` |
| `POST /api/demo/fail-next` | Main | `{ armed: true }` |
| `GET /api/wallet` | Creem | `WalletView` |
| `POST /api/wallet/trial` | Creem | `WalletView` after granting `APP.TRIAL_CREDITS` once |
| `POST /api/wallet/race` | Creem | `{ balance_before, results: {i, ok, status, code}[], balance_after }` |
| `POST /api/checkout` | Creem | `{ checkout_id, url }` |
| `GET /api/checkout/return` | Creem | confirms with Creem, grants if needed, redirects to `/?paid=1` |
| `GET /api/checkout/status?checkout_id` | Creem | `{ status, granted_by: "creem" \| "server" \| null, balance }` |
| `POST /api/webhooks/creem` | Creem | 200, or 501 when no secret is set |
| `GET /api/creem/events` | Creem | `{ enabled, events: [...] }` |
| `POST /api/license/activate` | Creem | Creem's reply, passed through |
| `GET /api/monitors` | Keenable | `{ enabled, monitors: [...], results: [...] }` |
| `GET /api/sun/live` | Data | `{ kp, kp_time, ovation: {lat, lon, v}[] }` for the box, cached 5 minutes |

## Client components

| Component | Owner | Notes |
|---|---|---|
| `components/MapView.tsx` (default export, no props) | Map | reads the store; loaded by the page with `dynamic(..., { ssr: false })` |
| `components/Timeline.tsx`, `VerdictCard.tsx`, `Wallet.tsx`, `TopBar.tsx`, `HowItWorks.tsx`, `SourceCard.tsx` | Panels | read the store |
| `components/DroneConsole.tsx` (default export, no props) | Main | reads the store; client actions in `lib/drone.ts` |
| `app/page.tsx`, `app/layout.tsx`, `app/globals.css`, `lib/clientData.ts` | Panels | page loads the four data files into the store with `setData` |

`lib/drone.ts` (Main) exports the client actions the panels call:

```ts
export function ask(point: PointSel, atIso: string | null, opts?: { idempotencyKey?: string }): Promise<void>;
export function repeatLast(): Promise<void>;       // same Idempotency-Key as the last request
export function runMission(): Promise<void>;
export function refreshWallet(): Promise<void>;
export function grantTrial(): Promise<void>;
export function buyCredits(): Promise<void>;       // creates a checkout and stores it in `payment`
export function fireRace(): Promise<void>;
export function failNext(): Promise<void>;
export function replayReceipt(id: string): Promise<void>;
```
