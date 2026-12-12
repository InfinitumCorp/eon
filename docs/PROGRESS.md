# E(O)N™ MIL backend: build progress

Branch `feat/eon-mil-backend-12h`. Backends only: the Worker in `src/`, the
`supabase/` schema and the signed hash-chain exercise ledger. This is a
simulation with synthetic placeholders. No real threat library, no real signal
modelling or generation. No merge and no deploy has been made; William approves both.

## Ship checklist

Status of the 48-hour ship push (3 Dec 2026). Backend only. Nothing is merged or deployed; William does both.

**Done and verified**

- [x] `npm run typecheck`, `npm run lint`, `npm run build` and `npm test` (225 pass) pass on this branch (4 Dec 2026, commit 4fa3947).
- [x] Fresh clone of `feat/eon-mil-backend-12h` at 14ac663 with `npm ci`: typecheck, typecheck:labyrinth, lint, build and test all pass (197 pass, 0 fail); `npm audit --omit=dev` reports 0 vulnerabilities.
- [x] A fresh clone of `feat/eon-mil-backend-12h` with `npm ci` passes all four gates (re-run on commit 6047245, 187 pass, in a scratch directory, not the worktree).
- [x] CI on pull request #7 (`test.yml`): every step green (typecheck, lint, build, test).
- [x] `npm audit`: 0 vulnerabilities. Three high advisories in the dev-only wrangler and miniflare chain (`ws`) are cleared by the `overrides` entry in `package.json`.
- [x] Secret scan and MIL rule checks in `scripts/lint.ts` pass over 82 tracked files: no `.env` or keys, and no analytics, ads, tag managers or other identity providers.
- [x] Every `/api/*` route needs a Cumulus ID access token (the Labyrinth relay keeps its legacy Access check, see below). Unknown paths answer 404 and known paths with the wrong method answer 405.
- [x] Request limits and headers (see "Done in the ship-readiness pass").
- [x] Release notes in `RELEASE-NOTES.md`.
- [x] Fresh clone re-check on 3 Dec 2026, commit 81f14dc: a clean `git clone` of `feat/eon-mil-backend-12h` into a scratch directory, then `npm ci`, `npm run typecheck`, `typecheck:labyrinth`, `lint`, `build` and `npm test` (188 pass, 0 fail). Audit still 0 vulnerabilities.

**Still needs William (none of these is done by code alone)**

- [x] **Browser check of the page CSP.** Verified 12 Dec 2026: `/`, `/wrist?unit=eon-1` and `/assurance` were loaded in headless Chrome (`--headless=new`, Chrome 14x, DevTools protocol) against `npm run dev`. Each page ran its inline script with zero console messages — no `Refused to execute inline script`, no `SecurityError` — under the hash-based CSP. The probe itself was sanity-checked on a 404 page (one `[network] error` captured as expected).
- [ ] **Merge pull request #7.** Not merged. Requires his OK.
- [ ] **Deploy.** `npx wrangler deploy` (or the manual `Auto deploy` workflow with the Cloudflare secrets). Not deployed.
- [ ] **`CUMULUS_ID_AUDIENCE`.** This product's client id in the Cumulus ID realm, set as a `wrangler.toml` var. Until it is set, the deployed Worker answers 503.
- [ ] **Cloudflare Rate Limiting rule on `/api/*`.** The Worker's limits are per isolate. Add a rule in the Cloudflare dashboard, for example 600 requests per minute per IP, to cover all isolates. Dashboard change, not code.
- [ ] **`EON_LEDGER_SEED`.** Generate 32 random bytes yourself, base64 them, and run `wrangler secret put EON_LEDGER_SEED`. Without it, each instance has its own ledger key.
- [ ] **Supabase (optional archive and roster).** Apply `supabase/migrations/`, expose the `eon` schema under Project Settings → API, then `wrangler secret put SUPABASE_SERVICE_ROLE_KEY`. Unset, the Worker uses `TEAM_LEADS` only.
- [ ] **Auto-deploy secrets** (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`) if you want the manual deploy job to run.
- [ ] **Decisions in the queue** (`C:\Users\1\Documents\GitHub\_WILLIAM-6H-QUEUE.md`): Labyrinth sign-in (a, b or c); run archive idempotency key; ledger verification cost; team-lead grant routes; whether the auto-deploy cron comes back (it is off).

**Known and accepted for this release**

- The page shells keep `style-src 'unsafe-inline'`: the console sets bar-meter widths with `style=` attributes at run time, which a hash cannot cover. Scripts on the pages are allowed by hash only (see the 12-hour ship build below).
- Rate limits are per isolate. A determined client can spread requests across isolates; the Cloudflare rule above is the real control.
- The front-end Cumulus ID sign-in screen is not part of this backend brief (see Open items).

## Gates (run before every commit)

| Command | What it checks |
|---|---|
| `npm run typecheck` | `tsc` over `src/`, `scripts/`, `handoff/`, `integrations/` (strict) |
| `npm run lint` | Secret scan of tracked files, no `.env` or key files tracked, MIL rule (no analytics, ads, tag managers or other identity providers), no tabs or trailing spaces in TypeScript, no secret-like names in `wrangler.toml` |
| `npm run build` | Typecheck, then a Worker bundle with `wrangler deploy --dry-run` (nothing uploaded) |
| `npm test` | 197 tests (request limits, response headers and clock re-arm included): exercise, HTTP contract (route-level 400/403/404/409, body limits), ledger, Cumulus ID sign-in, Access verifier, clock, geo, Supabase, Labyrinth relay, Assurance API and OpenClaw plugin, handoff record |

CI (`.github/workflows/test.yml`) runs `npm ci`, then typecheck, lint, build and test. Superseded runs are cancelled. The runner stays `${{ vars.CI_RUNNER || 'ubuntu-latest' }}` (free for public repos).

## Done in this branch

1. **Build gates.** Fixed six baseline type errors (geo parser narrowing, Buffer bodies in tests, a fake storage missing alarm methods, a `Headers` iterable typing gap). Added `tsconfig.json`, `typecheck`, `lint`, `build`. Added `wrangler` as a dev dependency for the dry-run bundle.
2. **Cumulus ID sign-in (`src/lib/eon/cumulus-id.ts`).** Every `/api/eon/*` and `/api/assurance/*` request needs a Cumulus ID access token. The Worker verifies it: ES256 only, against the realm's keys at `https://id.cumuluscloud.app/realms/cumulus` (fetched and cached, one refetch for an unknown key id), with issuer, audience, expiry, not-before and issued-at checked, and a one-minute clock skew. `alg: none`, HS256 and RS256 are refused. A deployment on Cloudflare with no realm configured returns 503 and never falls back to an open or Access-only sign-in.
3. **Team lead by verified email only.** A team lead needs a verified email that is in `TEAM_LEADS` (or the Supabase roster). An unverified email is named `cid:<subject>` and is an operator.
4. **Client cannot name itself.** `x-eon-person`, `x-eon-clearance` and `Authorization` are stripped before the Durable Object sees the request.
5. **Pages and Labyrinth.** Page shells (`/`, `/wrist`, `/assurance`) hold no exercise data and stay public. The Labyrinth relay keeps its own Cumulus ID repository bearer and the legacy Access check.
6. **Ledger hardening (`src/lib/eon/ledger.ts`).**
   - Signatures cover `E(O)N-LEDGER-V1` + newline + the SHA-256 hash (domain separation). Signatures made for the bare hash are refused.
   - Entries must have exactly the known fields with the right types. An extra field breaks the chain at that entry.
   - Canonical JSON refuses NaN, Infinity, bigints, functions and undefined array slots.
   - `append()` refuses at write time anything verification would later refuse.
   - `verifyExport` returns a failed result, not a throw, for an unusable key.
7. **`GET /api/eon/me`.** Returns the verified viewer, clearance and `teamLead` flag, so the console can show who is signed in. Added to the handoff record.
8. **Tests.** Cumulus ID verifier (9), Worker sign-in (7 incl. `/me`), ledger hardening (7), shared Cumulus ID test realm (`src/lib/eon/cid-test-realm.ts`). Access-based Worker tests were replaced by Cumulus ID ones; the Access verifier unit tests are kept.
9. **Docs.** README sign-in section and Cloudflare section rewritten for Cumulus ID. Ledger algorithm string in `/api/eon/ledger` updated.

## Done in the MIL build session (3 Dec 2026, 06:20 MSK onward)

- **405 for a known path with the wrong method.** E(O)N™ MIL and Assurance™ answer a known route with the other method as 405 with an `Allow` header (`GET` or `POST`). An unknown path stays 404 whatever the method. Before, a `PUT /sweep` or `GET /sweep` was a 404. Tests in `src/lib/eon/http.test.ts` and `src/assurance/assurance.test.ts`.

- **HEAD on the page shells.** `HEAD /`, `/wrist` and `/assurance` answer the page headers with no body, not a 401 sign-in answer. Test in `worker-auth.test.ts`.
- **Labyrinth relay forwards only the client's commands.** The relay refuses an action that is not one of the nine the thin client sends (`LABYRINTH_ACTIONS`) with a 400 before the central service sees it. Test in `labyrinth.test.ts`.

- **Lint fails on a test file that npm test does not run.** `scripts/lint.ts` checks every tracked `*.test.ts` against the `test` script in `package.json`. The Assurance tests had been left out of it once without any signal.

- **One roster call and one key fetch per burst.** Requests that arrive while the team-lead roster is refreshing wait for that one Supabase call (`TeamLeadCache`), and sign-ins that arrive while the realm keys are being fetched share that fetch (`cumulus-id.ts`). Before, a burst after expiry made one call per request. Tests in `supabase.test.ts` and `cumulus-id.test.ts`.

- **Calibration claim matched to the run.** `npm run calibrate` (100 seeds, 5,100 fixes) measures 97.3% inside the 95% ellipse, not the 96% the README stated. The README now says 97.3% and the date of the run.

- **Local advisory guards are tested.** The input checks of `scripts/assurance-ai.ts` (local model ids only, no cloud route, severity and count checks, the 100-finding batch limit, the 1 MiB cap) moved to `src/assurance/advisory.ts` with tests in `advisory.test.ts`. The script still sends only title, source and severity to loopback Ollama.

- **Catalog cannot drift from the documented list.** `src/assurance/registry.ts` is tested against `docs/assurance-repositories.json` (both must match exactly), and every entry pins a 40-character SHA and an https URL. Test in `registry.test.ts`.

- **Handoff record matches the code.** `handoff/eon_work.ts` still described Cloudflare Access as the sign-in and the calibration as 96%. It now says Cumulus ID and 97.3%, names the current HEAD (`3d3f8b0`), and lists the commits since. `npm run handoff` regenerated the JavaScript and Python copies.

- **Ledger verification runs in parallel batches, same answer.** `verifyEntries` checks each entry's hash and signature in batches of 128 concurrently, then reads the chain in order, so the first broken entry is still the one reported. Measured with `Eon` (seed 7, 40 sweeps): `picture` took 271 ms at 801 entries before and 67 ms after. Test: a 300-entry chain with tampering before and after a batch boundary (`ledger-hardening.test.ts`).
- **Open for William (not changed):** every picture still re-verifies the whole chain. At 801 entries that is 67 ms inside the single Durable Object lock. Making it incremental would change the "verified on every picture" claim, so it waits for a decision (queued with the ODIN question).

## Open items (need a person)

- **Console and wrist sign-in screens.** Done in code (12 Dec 2026, commits 2397c77 console, 68f9ffd wrist): each page offers "Sign in with Cumulus ID" when the API refuses it, runs the realm's authorization-code + PKCE flow itself (verifier, S256 challenge and state kept per tab; state is checked when the realm returns), POSTs the code to `/api/eon/signin`, keeps the access token in `sessionStorage` until 30 s before its stated expiry, and carries `Authorization: Bearer` on its calls after that. The shared rules are tested in `src/lib/eon/signin-plan.test.ts`; the pages' own inline copies are covered by the CSP hash test.

- **`CUMULUS_ID_AUDIENCE` is not set.** It is this product's client id in the Cumulus ID realm and is not in the repo. Until it is set, the deployed Worker answers 503. Set it as a `wrangler.toml` var (not a secret) once issued.
- **Retire the Access check.** `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` now guard only the Labyrinth relay. Retire them after Labyrinth moves to Cumulus ID.
- **Front-end sign-in.** Done in code for the two data pages: the console (commit 2397c77) and the wrist display (commit 68f9ffd) both offer Cumulus ID sign-in when the API refuses them, run the realm's authorization-code + PKCE flow themselves, exchange the code through `POST /api/eon/signin` and carry `Authorization: Bearer` on their calls afterwards. The Assurance™ page's own review flow is documented separately in docs/ASSURANCE.md. A deployment with a realm configured should exercise both flows end to end in a browser before merge (needs `CUMULUS_ID_AUDIENCE`, still William's).
- **Supabase.** The `eon` schema migrations are not applied to the project yet, and the service-role key is not set as a Worker secret. A new migration (`20261203000000_eon_team_lead_grants.sql`) adds `eon.team_lead_grants`, an audit record of which Cumulus ID subject granted each team lead. The Worker does not write to it yet.
- **Merge and deploy.** The branch is pushed to `origin/feat/eon-mil-backend-12h`. Pull request review, merge and deploy wait for William.

## Done in the 12-hour session (3 Dec 2026)

- **Migration for team-lead grants.** `eon.team_lead_grants` (audit, RLS on, service role only). `src/lib/eon/migrations.test.ts` checks statically that every eon table has RLS and that no migration grants anon or authenticated anything.
- **Route-level HTTP tests (`src/lib/eon/http.test.ts`).** 14 tests cover the 400, 403, 404 and 409 statuses in `http.ts`, team-lead-only routes refused to operator sign-ins, and the person header.

- **Labyrinth relay fails closed.** On a Cloudflare deployment with no Access check configured (`ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` unset), `/api/labyrinth` answers 503 instead of passing the request through. Test in `worker-auth.test.ts`.
- **Team-lead grant audit writes (`src/lib/eon/supabase.ts`).** `EonDb.recordGrant` writes an `eon.team_lead_grants` row with the granting Cumulus ID subject; `EonDb.recordRevoke` marks the open grant for an email as revoked. Inputs are validated before any request. No route calls them yet (see the queue for the decision on how grants are made).

- **Body handling on POST.** A JSON `null`, array, number or string body now answers 400 instead of 500. Bodies over 8 KB (`MAX_BODY_BYTES`, checked on the declared length and on the bytes read) answer 413 before parsing. Malformed JSON reads as empty and answers 400.
- **Route tests for the rest of the contract.** `health`, `feed/odin`, `me`, `quarantine` and `clock` now have route-level tests (`src/lib/eon/http.test.ts`), including the operator 403 on quarantine.

- **Forced key refetch is rate-limited (`src/lib/eon/cumulus-id.ts`).** A token naming an unknown key id refetches the realm keys at most once in 30 seconds, so made-up kids cannot make the Worker call Keycloak on every request. Test in `cumulus-id.test.ts`.
- **Health reflects the ledger.** `GET /api/eon/health` answers 503 when the signed ledger fails verification (still 200 when it verifies). Test in `http.test.ts`.

## Done in the live MIL build session (3 Dec 2026, after 05:30 MSK)

- **Body cap is shared (`src/lib/eon/body.ts`).** `readCappedText(request, limit)` now serves the E(O)N™ MIL POST routes (8 KB), the Labyrinth relay (2 MiB) and the Assurance normalizer (1 MiB). Each had its own reader before. A chunked body with no declared length is cut off at the limit.
- **Labyrinth relay: bad JSON is a 400.** A malformed, empty, or non-object body used to answer 502 "service unavailable", because the parse error fell into the upstream catch. It now answers 400; a body over 2 MiB answers 413; an upstream failure still answers 502. Tests in `src/labyrinth/labyrinth.test.ts`.
- **Assurance tests run.** `src/assurance/assurance.test.ts` (and so the OpenClaw™ plugin test) was not in `npm test`, and its Access-gate test was stale. The test now checks the Cumulus ID gate: a Cloudflare deployment with no realm answers 503, a request with no token answers 401, and the `/assurance` page shell stays public.
- **Unexpected errors do not leak.** An error that is not a 400 or 403 now answers a fixed `The exercise backend failed.` (500). The detail goes to the Worker log only.
- **Body-limit tests.** Chunked cut-off, the inclusive 8 KB boundary, multi-byte text, and empty bodies.
- **Outbound calls time out.** The Cumulus ID and Access key fetches (5 s) and the Supabase REST calls (8 s) now carry a timeout and refuse redirects, so a stalled identity or database host cannot hold sign-in open. Tests in `src/lib/eon/outbound.test.ts`.
- **End-to-end checks run by hand (3 Dec).** `npm run dev` serves `/`, `/wrist`, `/assurance` and the API. A live ledger downloaded from `/api/eon/ledger` verifies offline with `scripts/verify-ledger.ts` (120 entries). An edited copy is reported as broken at the edited entry, with exit code 1. `npm run handoff` leaves `handoff/` unchanged.

- **Pinned ledger key.** `verifyExport(exp, { expectedPublicKey })` and `scripts/verify-ledger.ts <file> --public-key <hex>` refuse a file that a different key signed (`reason: "key-mismatch"`). Without a pin the verifier says it only checked the key inside the file. Tests in `ledger-hardening.test.ts`.
- **A refused action resyncs memory.** If an action throws before it is logged (for example the ledger refuses its text), the exercise drops its in-memory state and rebuilds from the log on the next request. Test in `src/lib/eon/exercise.test.ts`.

- **Team-lead roster is not trusted forever through an outage.** The last good Supabase roster is kept for `MAX_STALE_MS` (10 minutes) when a refresh fails, then no one is team lead from the roster until Supabase answers again. `TEAM_LEADS` in `wrangler.toml` is unaffected. Test in `supabase.test.ts`.

## Done in the 6-hour MIL backend build (3 Dec 2026, from 04:00 MSK)

- **Cumulus ID tokens must be access tokens.** A token whose `typ` claim is not `Bearer` (an ID or refresh token) is refused as an API credential (`cumulus-id.ts`). Test in `cumulus-id.test.ts`.
- **Ledger canonical form is strict.** Array holes and non-plain objects (Date, Map, class instances) are refused, because they hashed differently from the JSON copy that verification reads later. Test in `ledger-hardening.test.ts`.
- **Ledger timestamps are the `toISOString` shape only** (`YYYY-MM-DDTHH:mm:ss.sssZ`), checked on append and on verify. A loose date string such as `Dec 3 2026` is refused even with a valid signature over it.
- **Migration/Worker column check.** `migrations.test.ts` confirms that every column the Worker writes to `exercise_runs`, `team_lead_grants` and filters on in `team_leads` exists in the migrations.
- **Access token identity.** A Cloudflare Access token whose email or common name is blank names no one (`access.ts`; Labyrinth path only).
- **Assurance normalize.** A JSON body that is not an object (null, array, number) answers 400 with a fixed message instead of a property-access error. `docs/ASSURANCE.md` now says Cumulus ID, not Cloudflare Access, guards the Assurance routes.

- **Cumulus ID tokens need `typ: "Bearer"`.** A token with no `typ` claim is now refused as an API credential, not only an ID or refresh token (`cumulus-id.ts`). Test in `cumulus-id.test.ts`; the test realm helpers mint `Bearer` access tokens as Keycloak does. Tests: 156 pass.

Checked and left as they are: the Durable Object serialises every action (`exercise.ts` `serial`), so concurrent POSTs cannot fork the chain; the Supabase client encodes its filter values; the team-lead roster stops counting after ten minutes of outage.

## Done after 07:00 MSK (3 Dec 2026)

- **Stable ledger signer (optional).** `EON_LEDGER_SEED` (Worker secret, base64, 32 bytes) derives the Ed25519 key, so the public key survives restarts and a pinned key keeps verifying. Unset keeps the per-instance key. `signer: stable | ephemeral` on health and ledger. Tests in `ledger-hardening.test.ts` (seed reproducibility, wrong length, verify against the seeded key, base64 decode).

## Done in the 12-hour ship window (3 Dec 2026, probe pass)

- **Over-long fields say so.** A wrist `unit` or POST field longer than its limit answered 400 "is required", which hid the real fault. It now says "is too long (at most N characters)". Test in `src/lib/eon/http.test.ts`. Tests: 198 pass.
- **Edge-case probe of the Worker.** About 30 malformed requests (bad roles, bad JSON, arrays, wrong methods, unknown paths, unknown units and tracks, prototype-named fields) answered 400, 403, 404, 405 or 409 with fixed messages, never 500. No further change needed.
- **Still waiting on William (not changed here):** team-lead grant routes (needs the grant decision in the queue), the Labyrinth Access check (decision a/b/c in the queue), and the incremental ledger verify (keep or incremental).

## Done in the 12-hour ship build (3 Dec 2026, from 08:15 MSK)

- **Page scripts allowed by hash, not `'unsafe-inline'` (`src/lib/eon/csp.ts`).** The `/`, `/wrist` and `/assurance` CSP hashes each inline `<script>` block (SHA-256 of the served bytes) and allows only those. A page with a script tag that is not a plain inline block is refused at build of the header, so it cannot silently fail. Tests in `src/lib/eon/csp.test.ts` compare the hashes with the bytes the Worker serves. Styles keep `'unsafe-inline'` (see Known and accepted).

- **One API surface.** The bare `/health` route is gone. The exercise lives only under `/api/eon/*` (and `/api/assurance/*` for Assurance), so `/health` answers 404 like any unknown path. Any path outside `/api/` now answers 404 before the per-address limit or any token check runs, so an unknown path costs no signature work. Test in `worker-auth.test.ts`; the Worker tests that probed `/health` now probe `/api/eon/health`.

- **Rate limiter evicts the least recently used key.** When the per-address or per-person map was full, a key whose window had reopened kept its old place, so an active key could be evicted as "oldest". The map is now kept in recency order. Test in `rate-limit.test.ts` fails on the old code and passes on the fix.
- **Local smoke run.** `npm run dev` answers the console, picture, wrist, ODIN feed, ledger, report, `/me`, sweep, clock and reset routes as expected (200s), an unknown route as 404, and a non-JSON body as 400.
- **Handoff record regenerates with no drift.** `npm run handoff` reproduces the committed `handoff/` files exactly.
- **Reviewed, no change needed.** Cumulus ID verifier (ES256 only, `typ` must be `Bearer`, issuer and audience checked, forced key refetch rate-limited), request body caps (streamed, cut off at the limit), the Labyrinth relay (action allow-list, `redirect: "error"`, 10 s timeout) and the team-lead roster cache (a stale list is not trusted past 10 minutes).

## Done in the 6-hour MIL backend build (3 Dec 2026, after 07:15 MSK)

- **HEAD on the read routes.** `HEAD` on a GET route (`/api/eon/health`, `picture`, `wrist`, and so on) answers the same status as `GET` with no body, instead of a 405. Uptime probes that use HEAD now see the real answer. A POST route still answers 405 naming POST, and an unknown path stays 404. Tests in `src/lib/eon/http.test.ts`.
- **HEAD on the Assurance catalog.** `HEAD /api/assurance/catalog` answers 200 with no body. `HEAD /api/assurance/normalize` is still a 405 naming POST. Test in `src/assurance/assurance.test.ts`.

## Done in the ship-readiness pass (3 Dec 2026)

- **Request limits on `/api/*` (`src/worker.ts`, `src/lib/eon/rate-limit.ts`).** Per client address, 600 requests a minute, counted before any token is checked, so a flood cannot make the Worker run signature checks. Per signed-in person: 240 reads and 60 writes a minute. Past a limit the answer is 429 with `Retry-After`. The Labyrinth relay is also capped per person. Tests in `rate-limit.test.ts` (limiter, bounded map) and `worker-limits.test.ts` (routes).
- **Security headers on every answer.** API answers carry `content-security-policy: default-src 'none'; frame-ancestors 'none'`, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `cross-origin-resource-policy: same-origin` and `referrer-policy: no-referrer`. A route's own header wins; a page keeps the CSP it sets.
- **Dev-tool advisories cleared.** `overrides: { ws: "^8.23.1" }` in `package.json` moves the `ws` copy under wrangler and miniflare to 8.23.1. `npm audit` reports 0 vulnerabilities. Nothing in the Worker bundle changed for this; wrangler is a dev dependency.
- **Handoff record.** `handoff/eon_work.ts` named HEAD `3d3f8b0` and was eight commits behind. It now names `86da520` and lists the commits since, and `npm run handoff` regenerated the JavaScript and Python copies.
- **Release notes.** `RELEASE-NOTES.md` at the repository root.
- **CI on the branch.** Workflows run on pushes to `main` and on pull requests, so the branch had no run until pull request #7 was opened. That run is green (see Ship checklist).

## Done in the final ship pass (3 Dec 2026, after 09:00 MSK)

- **Bare `/health` removed, `/api/eon/health` only** (commit efe2581). Recorded as a breaking change in `RELEASE-NOTES.md`: probes must use `/api/eon/health`.
- **Handoff record caught up** (commit e6ce865): `handoff/eon_work.ts` lists the commits since 86da520 and names HEAD efe2581; the JS and Python copies regenerated.
- **`@types/node` 22.20.7** (commit 6047245), an in-range patch update. `npm audit` still 0 vulnerabilities.
- **Not changed, by design:** `typescript` 7.0.2 and `@types/node` 26 exist, but the next major is a breaking change and is not taken without a decision.

## Done in the 12-hour clean-build pass (3 Dec 2026, from 07:15 MSK)

- **Labyrinth strict typecheck fixed on Windows.** `npm run typecheck:labyrinth` passed a glob, which only expands on POSIX shells, so it failed on the Windows PC with `TS6053`. The script now lists the files explicitly.
- **Labyrinth typecheck runs in CI.** `.github/workflows/test.yml` runs it after the main typecheck.
- **Guard test.** `src/labyrinth/typecheck-coverage.test.ts` fails if a file in `src/labyrinth/` is missing from `typecheck:labyrinth`, so the list cannot drift.
- **Gates:** typecheck, typecheck:labyrinth, lint, build and test (188 pass) on this branch; `npm audit` 0 vulnerabilities.

## Open for William (queued in `_WILLIAM-6H-QUEUE.md`)

- **Labyrinth sign-in.** `/api/labyrinth` still requires the legacy Cloudflare Access check in addition to the repository bearer. The brief says Cumulus ID only. Queued as a, b or c (06:09 MSK).

- **Deploy workflow is manual only.** `.github/workflows/auto-deploy.yml` used to deploy `main` to Cloudflare production every 30 minutes with no sign-off. The cron is removed on this branch (a production deploy needs William's go, and the CI rule is no scheduled workflows). Start it from the Actions tab. `scripts/lint.ts` now fails on any `schedule:` or `cron:` in a workflow. Say whether to keep the manual deploy job as it is.
- **Run archive (resolved in code, migration not applied).** Retries and the `run_key` idempotency key are in the code and migration `20261203120000`. Applying that migration to Supabase is William's call.
- **Team-lead grants.** `eon.team_lead_grants` and `EonDb.recordGrant`/`recordRevoke` exist, but no route calls them. Waiting on the decision about how leads are added.

## Done in the live MIL backend pass (3 Dec 2026, run archive)

- **Run archive is idempotent and retried.** `eon.exercise_runs` gets a `run_key` column (migration `20261203120000_eon_exercise_run_key.sql`, unique, nullable for old rows). The Worker sends a deterministic key (`exercise:ended_at:ledger_head`) and an upsert with `resolution=ignore-duplicates`, so a retry after a lost answer cannot add the same run twice. Timeouts, network errors, 429 and 5xx are retried up to three tries with a short pause; other refusals fail at once. Tests in `src/lib/eon/supabase.test.ts`.
- **Not yet applied to Supabase.** The migration is in the repo only. Apply it with the other `eon` migrations when William approves the database work; until then the archive write fails on the unknown column and is logged, as before.

## Done in the feature pass (4 Dec 2026)

Added in the existing architecture, one tested increment each. Gates before each commit: build, typecheck, typecheck:labyrinth, lint, test (225 pass).

- **Ledger paging.** `GET /api/eon/ledger?since=n&limit=m` (limit 1 to 500) returns one page with `nextSince` and `complete`; the whole chain is still verified on each page.
- **Ledger head.** `GET /api/eon/ledger/head?role=teamlead` returns length, head hash, public key and verify status with no entries. 503 when the chain does not verify.
- **After-action report as Markdown.** `GET /api/eon/report?role=teamlead&format=md` is a download for exercise control (`src/lib/eon/report-markdown.ts`). Cells escape pipes and line breaks; a missing measure reads n/a.
- **Idempotent POSTs.** `Idempotency-Key` (8 to 64 letters, digits, `.`, `_`, `-`). A retry with the same key and body replays the first answer (`idempotent-replayed: true`) and the action runs once; the same key with a different body is a 422. Scoped to the person and the route; answers kept 10 minutes, up to 500, per exercise instance; 5xx answers are never kept. Published in `GET /api/eon/version`.
- **Housekeeping.** `.playwright-mcp/` is ignored; `handoff/` regenerates with no drift.

**Limit of the idempotency memory:** it lives in the running exercise instance. If the Durable Object is evicted, a retry after that point runs again. The ledger is still the record of what ran.

## Next

- Route-level tests for every documented error status (400/403/409/404) in `http.ts`: done for the current routes.
- Supabase: wire `recordGrant` / `recordRevoke` into a team-lead add/revoke route once William decides how grants are made.
- Geo routing: keep it off; no change this session.
