# E(O)N™ MIL

Exercise backend and console for E(O)N™ MIL, the wearable electronic-warfare and counter-drone layer of ODIN°™ (Infinitum Corporation®).

It runs one simulated team of four wearers through Exercise QUIETFIELD: listen to the spectrum, keep the team link alive, control each wearer's signature, defend against hostile drones and share everything into one picture. A private, Ed25519-signed hash chain records every detection, fix, link switch, EMCON change and engagement.

This is a simulation. It is not for operational use. All emitters, frequencies and signal features are synthetic placeholders, not a threat library. Counter-drone engagements are decisions and recorded outcomes. No signal is modelled or generated.

Live: https://eon.infinitumcorp.workers.dev

## Assurance™ workspace (development branch)

`/assurance` adds isolated assessment report review with ZAP™ and Nuclei™ JSON import,
a ten-tool research catalog, an optional OpenClaw™ plugin and a local-only Ollama™
advisory script. It does not launch scanners or connect to exercise controls.
See [suite design, implementation status and setup](docs/ASSURANCE.md).

Product page: https://infinitum-corporation.vercel.app/products/eon

## What it does

| Capability | In the exercise |
|---|---|
| Electronic support | Each wearer senses synthetic emitters with a log-distance path-loss model, takes a bearing (3° σ) and classifies the signal with an on-device nearest-centroid classifier. |
| Cooperative geolocation | Bearings shared by two or more wearers are fused by range-weighted least squares. Each fix carries a 95% error radius; over 100 seeds (5,100 fixes), 97.3% of true positions fall inside it (`npm run calibrate`, measured 3 Dec 2026). |
| Electronic protection | In-band noise rise is measured on every path of the ÆTHER™ MIL team link. Under jamming a wearer hops to the clearest usable path, then returns to primary once it is clear. |
| Resilient navigation | GNSS is checked against inertial. A spoofed fix is caught and the wearer holds position on inertial. |
| Signature control | Normal, reduced and silent EMCON profiles. Each wearer shows how far away their own emissions can be picked up. Silent wearers hold detections and release them when they speak again. |
| Counter-drone | Tracks are called friendly (against the ODIN° friendly registry), hostile (drone links) or unknown. Hostile drones raise a team-wide warning with a bearing and a fix. An operator may request an engagement; only the team lead orders one. |
| Rules of engagement | An engagement is refused if the track is friendly, not a drone, unlocated, has a stale fix, has not been heard in the last tick, is on an airframe already defeated, or (for link disruption) would reach a friendly or team band. Every refusal is on the ledger. |
| Power management | Battery and endurance per wearer. Below 25% a wearer drops to economy scan (half the revisit, less drain); a battery swap restores wide scan. |
| Wrist display | Each wearer gets a watch-sized page at `/wrist?unit=eon-1`: a north-up arrow and range to the nearest live hostile drone (located, heard in the last tick, airframe not yet defeated) with its error radius, the newest open alert with one-tap acknowledge, and link, nav and battery. It refreshes every 3 s. |
| Device integrity | Each wearer's device checks itself every tick for a rooted or jailbroken OS, a debugger attached to the app, a hooking framework in the app, and an emulated environment. Only the outcome leaves the device: pass or fail per check and one 0–100 health score (root −40, hooking −35, emulator −30, debugger −25; healthy ≥ 90, degraded 60–89, compromised < 60). Each new failure raises an alert to that wearer and the team with a recommendation. The team lead can quarantine a device, which withholds its reports from the shared picture; the after-action report counts every tick a compromised device's reports still flowed. In the exercise the signals are scripted (ASH 1-2 has a debug session at ticks 2–3; ASH 1-4 is hooked and rooted from tick 5); on fielded hardware the same checks would read the OS's own attestation. |
| ODIN°™ feed | `GET /api/eon/feed/odin` publishes every located emitter as an ODIN track (`id, name, source, note, grid, confidence, classification`) and as a Lattice entity, the two shapes ODIN already uses. Read-only: ODIN pulls; E(O)N never writes into ODIN. Only emitter fixes leave the team: wearer positions, device health, EMCON and engagements awaiting a decision stay inside. Grids are in the QUIETFIELD frame (metres); no mapping to ODIN's range grid is assumed. The feed cites the ledger head and tick it reflects. ODIN°™ is not deployed yet, so nothing pulls it today; it would sign in with a Cumulus ID access token for a service client (no such client is issued yet). |
| Checkable ledger | The team lead downloads the signed ledger from the console (Download ledger). The file carries the Ed25519 public key, so anyone can check it without E(O)N: `node --experimental-strip-types scripts/verify-ledger.ts eon-ledger-tick-12.json` checks every entry's sequence, hash chain, SHA-256 hash and signature, and that the stated head is the last hash. Any edited, removed or cut-off entry is reported by number. Without a pin, the check only proves the file agrees with the key inside it. Add `--public-key <hex>` with the key the exercise published to prove which instance signed it. The key belongs to the running instance unless `EON_LEDGER_SEED` is set: a restart replays the log and re-signs it with a new key, and the hash chain stays the same. With `EON_LEDGER_SEED` (a Worker secret, 32 random bytes in base64, `wrangler secret put`) the key is derived from the seed, so the same public key signs across restarts and a pinned key keeps verifying. `GET /api/eon/health` and `/api/eon/ledger` report `signer: stable` or `signer: ephemeral`. |
| Live clock | The team lead starts and stops a clock that sweeps the exercise every 30 s on its own, using a Durable Object alarm, so the picture moves without anyone pressing Sweep. Every viewer's console refreshes within 5 s. Start, stop and each clocked tick are on the ledger, replay to the same state after a restart, and the clock stops itself after 40 ticks (20 minutes) with an alert, so a forgotten exercise cannot run for ever. Reset stops it. |
| After-action report | Exercise control scores the shared picture against ground truth: detection latency, classification, fix accuracy against the stated ellipse, link availability, drone warnings, engagement outcomes, friendly engagements and spoof detection time, plus lessons. |

### Scenario timeline (seed 7)

| Tick | Event |
|---|---|
| 1 | Voice radio, data link, search radar and a friendly DAEMON™ MIL relay drone on the air. ASH 1-4 starts on a tired battery and drops to economy scan. |
| 2 | Hostile drone (control and video links) appears to the east. |
| 2–3 | A debug session is attached to ASH 1-2's device (health 75, degraded). |
| 3–5 | Wideband noise on the L-band team link. ASH 1-2, the most exposed, hops to UHF. |
| 4–6 | GNSS spoofing against ASH 1-3. |
| 5 → | ASH 1-4's device is hooked and rooted (health 25, compromised) until the end. |
| 8 | The hostile drone leaves if it has not been engaged. |

## Roles

Roles are locked to sign-ins. Only the emails in `TEAM_LEADS` (`wrangler.toml`, comma-separated, case-insensitive), or active rows in `eon.team_leads`, are cleared as team lead, and only when the realm has verified the email. Everyone else who signs in is an operator. The Worker passes the clearance to the exercise in an `x-eon-clearance` header it always strips from client requests, and the API refuses any team-lead request (picture, ledger, report, EMCON, orders, reset) from someone not cleared, with a 403. The console hides the Team lead toggle for operators. With `TEAM_LEADS` empty, no one is team lead. Local runs have no realm, so any role goes.

**Sign-in is Cumulus ID only.** Every `/api/eon/*` and `/api/assurance/*` request needs `Authorization: Bearer <Cumulus ID access token>`. The Worker verifies it itself (`src/lib/eon/cumulus-id.ts`): ES256 against the realm's published keys (`CUMULUS_ID_ISSUER`/protocol/openid-connect/certs), with the issuer, the audience (`CUMULUS_ID_AUDIENCE`), expiry and not-before checked and any other algorithm refused. No request without a valid token is served (401). A deployment on Cloudflare with no realm configured refuses to serve data at all (503); Cloudflare Access alone is no longer a sign-in for this product. The pages (`/`, `/wrist`, `/assurance`) are shells with no exercise data and stay public. The Labyrinth relay (`/api/labyrinth`) keeps its own Cumulus ID repository bearer.

The verified email is kept with each action in the log and written as `by` on every ledger entry a person caused, and engagements record who requested and who ordered or rejected them. A person without a verified email is named `cid:<subject>` and is an operator. The Worker strips any `x-eon-person` header a client sends, and the `Authorization` header never reaches the Durable Object, so no one can name themselves. Local runs name no one.

- **Operator**: sweep, acknowledge alerts, set scan mode, swap batteries, request engagements. Sees the ledger status, not its entries.
- **Team lead**: everything above, plus EMCON, ordering or rejecting engagements, quarantining a device, the ledger and the after-action report.

## HTTP

| Method | Path | Body or query |
|---|---|---|
| GET | `/api/eon/health` | — (answers 503 when the ledger fails verification) |
| GET | `/api/eon/picture` | `?role=operator\|teamlead` |
| GET | `/api/eon/wrist` | `?unit=eon-1` (one wearer's wrist view) |
| GET | `/api/eon/feed/odin` | — (read-only feed for ODIN°™) |
| GET | `/api/eon/me` | — (the verified viewer and the clearance the Worker gave) |
| GET | `/api/eon/metrics` | — (operational counts: tick, clock, ledger length, alerts, engagements by status, quarantined units; no positions, detections or ledger text) |
| GET | `/api/eon/version` | — (API version, route lists, body limit and retired paths) |
| GET | `/api/eon/ledger` | `?role=teamlead`. Entries, head and the Ed25519 public key to check them with. Add `since=n&limit=m` (limit 1–500) for one page of entries from entry n; the page carries `nextSince` and `complete`, and the whole chain is still verified |
| GET | `/api/eon/ledger/head` | `?role=teamlead`. Length, head hash, public key and verify status, with no entries. Answers 503 when the chain does not verify |
| GET | `/api/eon/report` | `?role=teamlead`. Add `format=md` for the after-action report as a Markdown download (default `format=json`) |
| POST | `/api/eon/sweep` | `{ role }` |
| POST | `/api/eon/emcon` | `{ role, unitId, profile: normal\|reduced\|silent }` (team lead) |
| POST | `/api/eon/scan` | `{ role, unitId, mode: wide\|economy }` |
| POST | `/api/eon/battery` | `{ role, unitId }` |
| POST | `/api/eon/ack` | `{ role, alertId }` |
| POST | `/api/eon/engagements` | `{ role, track, method: disrupt\|handoff }` |
| POST | `/api/eon/decisions` | `{ role, engagementId, decision: approve\|reject, note? }` (team lead) |
| POST | `/api/eon/quarantine` | `{ role, unitId, on: true\|false }` (team lead) |
| POST | `/api/eon/clock` | `{ role, on: true\|false }` (team lead) |
| POST | `/api/eon/reset` | `{ role }` (team lead) |

A POST may send an `Idempotency-Key` header (8 to 64 letters, digits, `.`, `_`, `-`). A retry with the same key and the same body gets the first answer back with `idempotent-replayed: true` and does not run the action again; the same key with a different body answers 422. Answers are kept for 10 minutes, up to 500 per exercise, and only answers below 500 are kept. The memory is per running exercise instance; the ledger stays the record. POST bodies are JSON objects of at most 8 KB; a larger body answers 413, a body that is not a JSON object answers 400. Past the request limits described under Cloudflare, any API route answers 429 with `Retry-After`. A known path with the other method answers 405 with an `Allow` header naming the method it takes; an unknown path answers 404. `HEAD` on a GET route answers the same status as `GET` with no body, so uptime probes see the real answer.

The console is served at `/` and the wrist display at `/wrist`.

## Run it

## Encryption at rest

The exercise action log can be sealed with inf512-v1 (512-bit key material: AES-256-GCM over
HKDF-SHA-512 subkeys of a 512-bit master). Set `INF512_MASTER_KEY` (`wrangler secret put`, 64
bytes as 128 hex chars or base64); without it the log stays plaintext with one warning and
nothing else changes. See [SECURITY-ENCRYPTION.md](SECURITY-ENCRYPTION.md).

## Run it

Node 22.18 or later. The Worker and its tests have no runtime dependencies; TypeScript and wrangler are dev dependencies, used for the type check and the dry-run bundle.

```bash
npm test
```

```bash
npm run dev
```

Then open http://localhost:8787 (console) or http://localhost:8787/wrist?unit=eon-1 (wrist display).

GitHub Actions runs `npm test` on every push to main and on pull requests (`.github/workflows/test.yml`).

## Geo routing

Off by default. With it off, the picture, the ledger and the rules of engagement are unchanged.

The datasets are pinned v2fly releases only (not Loyalsoldier, not sing-box). Fetch them into `data/geo/`; the binaries are gitignored:

```bash
npm run fetch-geo
```

The script checks each download against the official `.sha256sum` asset and `geo/geo.lock.json`, and stops if they disagree. Attribution is in `THIRD_PARTY_NOTICES.md`.

There is no settings screen. The toggle is a saved config plus a flag, default off:

```bash
npm run geo-routing -- status
npm run geo-routing -- on
npm run geo-routing -- off
npm run dev -- --geo-routing
npm run dev -- --no-geo-routing
```

`on` and `--geo-routing` write `data/settings.json` and keep the choice for the next local run. `INFINITUM_GEO_ENABLED` is the process switch the exercise actually reads (`true`, `on`, `yes` or `1`). Unset follows the saved toggle. An explicit `false` keeps cyber geo routing off for that process. `wrangler.toml` sets it to `false`.

While it is on, an engagement may carry an optional `ip` or `domain`. The rules check can refuse that destination, and the ledger entry records the country and categories. Neither field is read while routing is off.

## Layout

```
src/worker.ts              Cloudflare Worker entry: console at /, wrist at /wrist, API at /api/eon/*
src/console.ts             The console page (BUILD_RULES styling)
src/wrist.ts               The per-wearer wrist display
src/lib/eon/scenario.ts    Exercise QUIETFIELD: units, synthetic emitters, link paths, scripts
src/lib/eon/rf.ts          Path loss, bearings, classifier, weighted bearing fusion
src/lib/eon/service.ts     The exercise: sense, protect, conceal, share, counter-drone, power, report
src/lib/eon/ledger.ts      Private Ed25519-signed SHA-256 hash chain
src/lib/eon/http.ts        HTTP contract: parses requests into actions
src/lib/eon/exercise.ts    Action log, replay and the shared exercise session
src/lib/eon/access.ts      Cloudflare Access token verification, for the Labyrinth relay only (not the exercise API)
src/lib/eon/integrity.ts   On-device integrity checks, weights, recommendations, health score
src/lib/eon/geo.ts         v2fly GeoIPList / GeoSiteList reader and lookups
src/lib/eon/geo-routing.ts Cyber geo routing, gated by INFINITUM_GEO_ENABLED
geo/geo.lock.json          Pinned v2fly URLs, tags and SHA-256
scripts/fetch-geo.ts       Downloads the datasets and fails on a checksum mismatch
scripts/geo-routing.ts     Saved geo-routing toggle (default off)
THIRD_PARTY_NOTICES.md     Attribution for the geo datasets
src/lib/eon/inf512.ts      inf512-v1 sealing of the action log at rest (512-bit key material)
third_party/inf512-v1/     Vendored infinitum-crypto reference (unmodified; see UPSTREAM.md)
src/lib/eon/supabase.ts    Supabase link: team-lead roster and run archive (eon schema)
supabase/migrations/       Schema for the eon schema in the shared Supabase project
scripts/serve.ts           Local preview on Node
scripts/seeds.ts           Fix-ellipse calibration across 100 seeds
scripts/handoff.ts         Writes handoff/eon_work.js and .py from eon_work.ts
scripts/verify-ledger.ts   Checks a downloaded ledger offline against its public key
docs/device-stack.md       Planned open-source stack for the wearable and companion app (licenses, NOTICE duties)
handoff/                   Handoff record (TypeScript, JavaScript, Python) for the next person or model
```

State lives in one Durable Object (`EonExercise`), so every viewer sees the same exercise. The exercise is deterministic from its seed, so its state is just the ordered log of actions (sweeps, EMCON changes, engagements and so on) kept in the object's storage. When the object starts again after an eviction or a deploy, it replays the log and rebuilds the same picture, ledger hashes included. Requests are applied one at a time, so the log order is the order the exercise saw them. Reset clears the log. Local runs (`npm run dev`) keep the log in memory.

## Cloudflare

- Project name: `eon`
- Production URL: https://eon.infinitumcorp.workers.dev (account subdomain `infinitumcorp`)
- Sign-in: Cumulus ID (`CUMULUS_ID_ISSUER` = `https://id.cumuluscloud.app/realms/cumulus`). Set `CUMULUS_ID_AUDIENCE` to this product's client id in that realm (`wrangler.toml` var; it is not a secret). Until it is set, the deployed Worker refuses requests with 503. This is deliberate: the deploy must not fall back to an open or Access-only sign-in.
- Legacy: `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` still turn on Cloudflare Access token checks, but only for the Labyrinth relay. They are not a sign-in for the exercise API. Retire them once the Labyrinth route is on Cumulus ID too.
- `TEAM_LEADS` lists who may act as team lead; edit it and redeploy to change who leads.
- Config: `wrangler.toml`
- Worker entry: `src/worker.ts`
- Durable Object: `EonExercise` (binding `EXERCISE`, SQLite-backed, migration `v1`)
- Deploy (after `npx wrangler login`, or with `CLOUDFLARE_API_TOKEN` set):

```bash
npx wrangler deploy
```

The Worker runs without secrets. `SUPABASE_SERVICE_ROLE_KEY` (below) is optional and goes in as a Worker secret. Do not commit tokens.

**Limits and headers.** `/api/*` answers 429 with `Retry-After` past 600 requests a minute per client address (counted before any token is checked), 240 reads a minute per signed-in person and 60 writes a minute per person. The counts live in each Worker isolate, so production also needs a Cloudflare Rate Limiting rule on `/api/*` (see RELEASE-NOTES.md). Every API answer carries `content-security-policy: default-src 'none'`, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `cross-origin-resource-policy: same-origin` and `referrer-policy: no-referrer`.

## Supabase

The live exercise stays in the Durable Object: it ticks in real time and its picture is MIL exercise data, which does not go into the shared project. The shared Infinitum Corp Supabase project (ref `ivqiskeziohbbtkcvlun`) holds only what outlives a run, in its own `eon` schema:

| Table | Holds |
|---|---|
| `eon.team_leads` | Emails cleared as team lead, on top of `TEAM_LEADS`. Cached for a minute; if Supabase is unreachable the last good list is kept, and access never widens. |
| `eon.exercise_runs` | One row per finished run (on reset, or when the clock hits its limit): start and end time, ticks, ledger length, ledger head hash, whether the ledger verified, and who ended it. No detections, fixes or engagements. |

Row-level security is on for both tables with no policies, and `anon` and `authenticated` have no grants, so only the Worker's service-role key can read or write them. The schema is in `supabase/migrations/`.

To turn it on:

1. Apply the migration to the project (`supabase db push`, or run the SQL in the SQL editor).
2. Add `eon` to the exposed schemas under Project Settings → API (the Worker calls PostgREST with `Accept-Profile: eon`).
3. `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY`, then deploy.

Until the secret is set, the Worker uses `TEAM_LEADS` alone and archives nothing. An archive failure is logged and never blocks a reset or a tick.

## Rules

See [BUILD_RULES.md](BUILD_RULES.md).

## Labyrinth client repositories

Explicit Cumulus ID-authenticated artifact save/load SDK and `/api/labyrinth` relay.
Existing product auth remains unchanged. [Integration and rollout contract](LABYRINTH.md).
